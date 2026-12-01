"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const BUSY_ERROR_CODES = new Set(["55P03", "57014", "40P01"]);

const columnsOf = (strapi) => {
  const { tableName, attributes } = strapi.db.metadata.get(PRODUCT_UID);
  return {
    tableName,
    documentId: attributes.documentId.columnName,
    numberOf: attributes.numberOf.columnName,
    stockBase: attributes.stockBase.columnName,
  };
};

const asInteger = (value) => {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(number) ? number : undefined;
};

/** Locks every row of the document in id order, the order the order code locks them in. */
const lockDocumentRows = async (strapi, trx, documentId) => {
  const table = columnsOf(strapi);
  const rows = await strapi.db
    .connection(table.tableName)
    .transacting(trx)
    .where(table.documentId, documentId)
    .orderBy("id")
    .forUpdate()
    .select("id", table.numberOf, table.stockBase);
  return rows.map((row) => ({
    id: row.id,
    numberOf: Number(row[table.numberOf]) || 0,
    stockBase: asInteger(row[table.stockBase]),
  }));
};

const currentStock = (rows) => Math.min(...rows.map((row) => row.numberOf));

const stockChanged = (stock) =>
  new errors.ApplicationError(
    `The stock of this product changed while the form was open and is now ${stock}. Nothing was saved: reload the page and set the stock again.`,
    { code: "STOCK_CHANGED", stock }
  );

const stockBaseMissing = (stock) =>
  new errors.ApplicationError(
    `numberOf differs from the current stock (${stock}). To keep the stock, send numberOf ${stock} or leave it out; to change it, also send stockBase ${stock}.`,
    { code: "STOCK_BASE_REQUIRED", stock }
  );

/**
 * `stockBase` is the stock the client loaded: `numberOf` changes only when the client changed
 * it and nothing moved the stock since it was loaded.
 */
const decideStock = (rows, data) => {
  const stock = currentStock(rows);
  const requested = asInteger(data?.numberOf);
  if (requested === undefined || requested === stock) return stock;
  const base = asInteger(data.stockBase);
  if (base === undefined) throw stockBaseMissing(stock);
  if (requested === base) return stock;
  if (rows.some((row) => row.stockBase === base)) return requested;
  throw stockChanged(stock);
};

const setStockData = (data, stock) => {
  if (data.numberOf === undefined || data.numberOf === null || asInteger(data.numberOf) !== undefined) {
    data.numberOf = stock;
  }
  data.stockBase = stock;
};

const applyStock = (strapi, trx, documentId, stock) => {
  const table = columnsOf(strapi);
  return strapi.db
    .connection(table.tableName)
    .transacting(trx)
    .where(table.documentId, documentId)
    .where((query) =>
      query
        .whereNull(table.numberOf)
        .orWhereNot(table.numberOf, stock)
        .orWhereNull(table.stockBase)
        .orWhereNot(table.stockBase, stock)
    )
    .update({ [table.numberOf]: stock, [table.stockBase]: stock });
};

const patchStock = (entry, stock) => {
  for (const key of ["numberOf", "stockBase"]) {
    if (entry && key in entry) {
      entry[key] = stock;
    }
  }
};

const fillStockBase = (strapi) => {
  const table = columnsOf(strapi);
  return strapi.db
    .connection(table.tableName)
    .whereNotNull(table.numberOf)
    .where((query) =>
      query.whereNull(table.stockBase).orWhereRaw("?? <> ??", [table.stockBase, table.numberOf])
    )
    .update({ [table.stockBase]: strapi.db.connection.ref(table.numberOf) });
};

const busyError = () =>
  new errors.ApplicationError(
    "This product is being changed by an order or another save right now. Try again in a moment.",
    { code: "STOCK_BUSY" }
  );

const isBusyError = (error) => BUSY_ERROR_CODES.has(error?.code);

module.exports = {
  asInteger,
  lockDocumentRows,
  currentStock,
  decideStock,
  setStockData,
  applyStock,
  patchStock,
  fillStockBase,
  busyError,
  isBusyError,
};
