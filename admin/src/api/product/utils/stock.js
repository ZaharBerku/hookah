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
    restockHeldUntil: attributes.restockHeldUntil.columnName,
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
    .forNoKeyUpdate()
    .select("id", table.numberOf, table.stockBase, table.restockHeldUntil)
    .catch((error) => {
      throw isBusyError(error) ? busyError() : error;
    });
  return rows.map((row) => ({
    id: row.id,
    numberOf: Number(row[table.numberOf]) || 0,
    stockBase: asInteger(row[table.stockBase]),
    restockHeldUntil: row[table.restockHeldUntil] ?? null,
  }));
};

const currentStock = (rows) => Math.min(...rows.map((row) => row.numberOf));

/** Answers like Strapi's own validation, so the Content Manager marks the stock field. */
const stockFieldError = (message, details) =>
  new errors.ValidationError(message, {
    ...details,
    errors: [{ path: ["numberOf"], message, name: "ValidationError" }],
  });

const stockChanged = (stock) =>
  stockFieldError(
    `The stock of this product changed while the form was open and is now ${stock}. Nothing was saved. Reload the page and set the stock again: until you reload, the stock field keeps showing the number you typed, not the real stock.`,
    { code: "STOCK_CHANGED", stock }
  );

const stockBaseMissing = (stock) =>
  stockFieldError(
    `The stock of this product is now ${stock} and this save does not say which stock it started from, so nothing was saved. Reload the page and set the stock again. API clients: send numberOf ${stock} or leave it out to keep the stock; to change it, also send stockBase ${stock}.`,
    { code: "STOCK_BASE_REQUIRED", stock }
  );

const NEGATIVE_STOCK_MESSAGE = "numberOf must be greater than or equal to 0";

const negativeStock = () => stockFieldError(NEGATIVE_STOCK_MESSAGE, {});

const assertStockAllowed = (requested, current) => {
  if (requested !== undefined && requested < 0 && requested !== current) {
    throw negativeStock();
  }
};

/**
 * `stockBase` is the stock the client loaded: `numberOf` changes only when the client changed
 * it and nothing moved the stock since it was loaded.
 */
const decideStock = (rows, data) => {
  const stock = currentStock(rows);
  const requested = asInteger(data?.numberOf);
  if (requested === undefined || requested === stock) return stock;
  const base = asInteger(data.stockBase);
  if (requested === base) return stock;
  assertStockAllowed(requested, stock);
  if (base === undefined) throw stockBaseMissing(stock);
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

/** A hand-made stock change ends the hold; supplier watching and orders write stock without calling this. */
const clearRestockHold = (strapi, trx, documentId) => {
  const table = columnsOf(strapi);
  const held = table.restockHeldUntil;
  return strapi.db
    .connection(table.tableName)
    .transacting(trx)
    .where(table.documentId, documentId)
    .whereNotNull(held)
    .update({ [held]: null });
};

const fillMissingStockBase = (strapi) => {
  const table = columnsOf(strapi);
  return strapi.db
    .connection(table.tableName)
    .whereNull(table.stockBase)
    .update({ [table.stockBase]: strapi.db.connection.ref(table.numberOf) });
};

const patchStock = (entry, stock) => {
  for (const key of ["numberOf", "stockBase"]) {
    if (entry && key in entry) {
      entry[key] = stock;
    }
  }
};

const busyError = () =>
  new errors.ApplicationError(
    "This product is being changed by an order or another save right now. Try again in a moment.",
    { code: "STOCK_BUSY" }
  );

const isBusyError = (error) => BUSY_ERROR_CODES.has(error?.code);

module.exports = {
  asInteger,
  assertStockAllowed,
  fillMissingStockBase,
  lockDocumentRows,
  currentStock,
  decideStock,
  setStockData,
  applyStock,
  clearRestockHold,
  patchStock,
  busyError,
  isBusyError,
};
