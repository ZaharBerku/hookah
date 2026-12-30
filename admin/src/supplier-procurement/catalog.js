"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-stock");
const { adapterHasDealerCosts, adapterHasOptions } = require("../supplier-watch/adapters");
const {
  PRODUCT_UID,
  SUPPLIER_UID,
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
} = require("../supplier-watch/content-types");
const { cleanOption } = require("../supplier-watch/links");

const PRODUCT_FIELDS = [
  "documentId",
  "locale",
  "publishedAt",
  "name",
  "odId",
  "compositeId",
  "numberOf",
  "restockHeldUntil",
  "purchasePrice",
];
const LINK_FIELDS = ["documentId", "product", "supplierOption"];
const ITEM_FIELDS = [
  "documentId",
  "externalId",
  "url",
  "name",
  "brand",
  "model",
  "costPrice",
  "inStock",
  "options",
  "state",
  "ignoredBy",
  "stateBeforeGone",
  "lastSeenAt",
  "lastPageAt",
  "lastPageError",
  "dealerEvidence",
];
const SUPPLIER_FIELDS = [
  "documentId",
  "name",
  "adapter",
  "priority",
  "enabled",
  "mode",
  "intervalDays",
  "lastFullRunAt",
  "lastFullRunStatus",
  "lastRunAt",
  "lastRunStatus",
  "dealerFullRunId",
];

const OWN_STOCK_FIELDS = ["product"];
const SETTINGS_FIELDS = ["keepCostBrands"];

// Every stored field the catalogue reads, for the access check of the caller.
const READ_FIELDS = Object.freeze({
  [PRODUCT_UID]: PRODUCT_FIELDS,
  [SUPPLIER_OWN_STOCK_UID]: OWN_STOCK_FIELDS,
  [SUPPLIER_LINK_UID]: [...LINK_FIELDS, "supplierItem"],
  [SUPPLIER_ITEM_UID]: [...ITEM_FIELDS, "supplier"],
  [SUPPLIER_UID]: SUPPLIER_FIELDS,
  [SUPPLIER_WATCH_SETTINGS_UID]: SETTINGS_FIELDS,
});

const columnsOf = (table, fields) => ["id", ...fields.map((field) => table.columns[field])];

const read = (row, table, fields) =>
  Object.fromEntries([["id", row.id], ...fields.map((field) => [field, row[table.columns[field]] ?? null])]);

const joinOf = (strapi, uid, attribute) => {
  const join = strapi.db.metadata.get(uid).attributes[attribute].joinTable;
  return {
    name: join.name,
    schema: strapi.db.getSchemaName?.(),
    from: join.joinColumn.name,
    to: join.inverseJoinColumn.name,
  };
};

const stored = (value) => {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const positive = (value) => (Number(value) > 0 ? Number(value) : null);

const productRows = async (strapi, trx, odIds, compositeIds) => {
  const products = getTable(strapi, PRODUCT_UID, PRODUCT_FIELDS);
  const { documentId, odId, compositeId } = products.columns;
  const matched = tableOf(trx, products)
    .select(documentId)
    .where((keys) => {
      if (odIds.length) keys.orWhereIn(odId, odIds);
      if (compositeIds.length) keys.orWhereIn(compositeId, compositeIds);
    });
  const rows = await tableOf(trx, products)
    .whereIn(documentId, matched)
    .orderBy("id")
    .select(columnsOf(products, PRODUCT_FIELDS));
  return rows.map((row) => read(row, products, PRODUCT_FIELDS));
};

const ownStockMarks = async (strapi, trx, documentIds) => {
  const marks = getTable(strapi, SUPPLIER_OWN_STOCK_UID, OWN_STOCK_FIELDS);
  const rows = await tableOf(trx, marks).whereIn(marks.columns.product, documentIds).select(marks.columns.product);
  return new Set(rows.map((row) => row[marks.columns.product]));
};

const relatedRows = async (trx, join, table, fields, fromIds) => {
  const pairs = fromIds.length
    ? await tableOf(trx, join).whereIn(join.from, fromIds).select(join.from, join.to)
    : [];
  const ids = [...new Set(pairs.map((pair) => pair[join.to]))];
  const rows = ids.length ? await tableOf(trx, table).whereIn("id", ids).select(columnsOf(table, fields)) : [];
  const byId = new Map(rows.map((row) => [row.id, read(row, table, fields)]));
  return new Map(
    pairs.flatMap((pair) => (byId.has(pair[join.to]) ? [[pair[join.from], byId.get(pair[join.to])]] : []))
  );
};

const itemOf = (row) => ({
  ...row,
  costPrice: positive(row.costPrice),
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: Array.isArray(stored(row.options)) ? stored(row.options) : [],
  lastPageError: stored(row.lastPageError),
  dealerEvidence: stored(row.dealerEvidence),
});

const supplierOf = (row) => ({
  ...row,
  enabled: row.enabled === true,
  hasOptions: adapterHasOptions(row.adapter),
  hasDealerCosts: adapterHasDealerCosts(row.adapter),
});

// The colour of a link to a supplier whose items are whole models is ignored.
const linkOf = (row, item, supplier) => ({
  documentId: row.documentId,
  productDocumentId: row.product,
  supplierOption: row.supplierOption,
  option: supplier?.hasOptions === false ? null : cleanOption(row.supplierOption),
  item,
  supplier,
});

const supplierLinks = async (strapi, trx, documentIds) => {
  const links = getTable(strapi, SUPPLIER_LINK_UID, LINK_FIELDS);
  const found = await tableOf(trx, links)
    .whereIn(links.columns.product, documentIds)
    .orderBy("id")
    .select(columnsOf(links, LINK_FIELDS));
  const rows = found.map((row) => read(row, links, LINK_FIELDS));
  const items = await relatedRows(
    trx,
    joinOf(strapi, SUPPLIER_LINK_UID, "supplierItem"),
    getTable(strapi, SUPPLIER_ITEM_UID, ITEM_FIELDS),
    ITEM_FIELDS,
    rows.map((row) => row.id)
  );
  const suppliers = await relatedRows(
    trx,
    joinOf(strapi, SUPPLIER_ITEM_UID, "supplier"),
    getTable(strapi, SUPPLIER_UID, SUPPLIER_FIELDS),
    SUPPLIER_FIELDS,
    [...new Set([...items.values()].map((item) => item.id))]
  );
  const byProduct = new Map();
  for (const row of rows) {
    const item = items.has(row.id) ? itemOf(items.get(row.id)) : null;
    const supplier = item && suppliers.has(item.id) ? supplierOf(suppliers.get(item.id)) : null;
    byProduct.set(row.product, [...(byProduct.get(row.product) ?? []), linkOf(row, item, supplier)]);
  }
  return byProduct;
};

const keptCostBrands = async (strapi, trx) => {
  const settings = getTable(strapi, SUPPLIER_WATCH_SETTINGS_UID, SETTINGS_FIELDS);
  const row = await tableOf(trx, settings).orderBy("id").first(settings.columns.keepCostBrands);
  return row ? stored(row[settings.columns.keepCostBrands]) : null;
};

const indexBy = (rows, field) => {
  const index = new Map();
  for (const row of rows) {
    if (row[field] === null || row[field] === "") continue;
    const documentIds = index.get(row[field]) ?? [];
    if (!documentIds.includes(row.documentId)) documentIds.push(row.documentId);
    index.set(row[field], documentIds);
  }
  return index;
};

const emptyCatalog = () => ({
  byOdId: new Map(),
  byCompositeId: new Map(),
  rows: new Map(),
  ownStock: new Set(),
  links: new Map(),
  keepCostBrands: null,
});

// Reads through `trx` only. `rows` keeps every locale, draft and published row of a matched product.
const loadCatalog = async (strapi, trx, lines) => {
  const odIds = [...new Set(lines.map((line) => line.odId).filter((odId) => Number.isInteger(odId)))];
  const isText = (compositeId) => typeof compositeId === "string" && compositeId !== "";
  const compositeIds = [...new Set(lines.map((line) => line.compositeId).filter(isText))];
  if (odIds.length === 0 && compositeIds.length === 0) return emptyCatalog();
  const products = await productRows(strapi, trx, odIds, compositeIds);
  const rows = new Map();
  for (const row of products) rows.set(row.documentId, [...(rows.get(row.documentId) ?? []), row]);
  const documentIds = [...rows.keys()];
  if (documentIds.length === 0) return emptyCatalog();
  return {
    byOdId: indexBy(products, "odId"),
    byCompositeId: indexBy(products, "compositeId"),
    rows,
    ownStock: await ownStockMarks(strapi, trx, documentIds),
    links: await supplierLinks(strapi, trx, documentIds),
    keepCostBrands: await keptCostBrands(strapi, trx),
  };
};

module.exports = { READ_FIELDS, loadCatalog };
