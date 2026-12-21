"use strict";

const { adapterHasDealerCosts, adapterHasOptions } = require("./adapters");
const { PRODUCT_UID, SUPPLIER_LINK_UID, SUPPLIER_OWN_STOCK_UID } = require("./content-types");
const { loadPriceRules } = require("./price-rule-store");

const ID_CHUNK = 500;
const PRODUCT_FIELDS = ["id", "documentId", "locale", "publishedAt", "price", "discount", "purchasePrice", "numberOf", "restockHeldUntil"];
const ITEM_FIELDS = [
  "id",
  "documentId",
  "externalId",
  "url",
  "name",
  "brand",
  "price",
  "costPrice",
  "costChangedAt",
  "inStock",
  "options",
  "state",
  "ignoredBy",
  "stateBeforeGone",
  "lastSeenAt",
  "lastPageAt",
  "lastPageError",
  "lastChange",
];
const SUPPLIER_FIELDS = [
  "id",
  "documentId",
  "name",
  "priority",
  "enabled",
  "mode",
  "adapter",
  "intervalDays",
  "lastFullRunAt",
  "lastFullRunStatus",
];

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const linkKeyOf = (productDocumentId, itemDocumentId) => `${productDocumentId}:${itemDocumentId}`;

const cleanOption = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

const optionRefusal = (supplierName) =>
  `${supplierName || "This supplier"} lists every colour as a separate item, so its links take no supplierOption; link the item of that colour without one`;

const itemFields = (row) => ({
  id: row.id,
  documentId: row.documentId,
  externalId: row.externalId ?? null,
  url: row.url ?? null,
  name: row.name ?? null,
  brand: row.brand ?? null,
  price: Number(row.price) > 0 ? Number(row.price) : null,
  costPrice: Number(row.costPrice) > 0 ? Number(row.costPrice) : null,
  costChangedAt: row.costChangedAt ?? null,
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: Array.isArray(row.options) ? row.options : [],
  state: row.state ?? null,
  ignoredBy: row.ignoredBy ?? null,
  stateBeforeGone: row.stateBeforeGone ?? null,
  watchDocumentId: row.watch?.documentId ?? null,
  lastSeenAt: row.lastSeenAt ?? null,
  lastPageAt: row.lastPageAt ?? null,
  lastPageError: row.lastPageError ?? null,
  lastChangeAt: row.lastChange?.at ?? null,
});

const supplierFields = (row) => ({
  id: row.id,
  documentId: row.documentId,
  name: row.name ?? null,
  priority: row.priority ?? null,
  enabled: row.enabled === true,
  mode: row.mode ?? null,
  hasOptions: adapterHasOptions(row.adapter),
  hasDealerCosts: adapterHasDealerCosts(row.adapter),
  intervalDays: row.intervalDays ?? null,
  lastFullRunAt: row.lastFullRunAt ?? null,
  lastFullRunStatus: row.lastFullRunStatus ?? null,
});

// The colour of a link to a supplier whose items are whole models is ignored.
const toLink = (row) => {
  const supplier = row.supplierItem?.supplier ? supplierFields(row.supplierItem.supplier) : null;
  return {
    documentId: row.documentId,
    productDocumentId: row.product,
    supplierOption: row.supplierOption ?? null,
    option: supplier?.hasOptions === false ? null : cleanOption(row.supplierOption),
    item: row.supplierItem ? itemFields(row.supplierItem) : null,
    supplier,
  };
};

const LINK_POPULATE = {
  supplierItem: {
    select: ITEM_FIELDS,
    populate: { supplier: { select: SUPPLIER_FIELDS }, watch: { select: ["documentId"] } },
  },
};

/** Every link of the given products, with its supplier item and supplier, by product documentId. */
const loadLinks = async (strapi, productDocumentIds) => {
  const links = new Map();
  for (const ids of chunks([...new Set(productDocumentIds)])) {
    const rows = await strapi.db.query(SUPPLIER_LINK_UID).findMany({
      select: ["id", "documentId", "product", "supplierOption"],
      where: { product: { $in: ids } },
      populate: LINK_POPULATE,
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      const list = links.get(row.product) ?? [];
      list.push(toLink(row));
      links.set(row.product, list);
    }
  }
  return links;
};

/** Product documentIds that have a link to one of the supplier's items. */
const productsLinkedToSupplier = async (strapi, supplierDocumentId) => {
  const rows = await strapi.db.query(SUPPLIER_LINK_UID).findMany({
    select: ["product"],
    where: { supplierItem: { supplier: { documentId: supplierDocumentId } } },
  });
  return [...new Set(rows.map((row) => row.product))];
};

/** Item id to the documentIds of the products linked to it. */
const productsByItem = async (strapi, itemIds) => {
  const result = new Map();
  for (const ids of chunks(itemIds)) {
    const rows = await strapi.db.query(SUPPLIER_LINK_UID).findMany({
      select: ["product"],
      where: { supplierItem: { id: { $in: ids } } },
      populate: { supplierItem: { select: ["id"] } },
    });
    for (const row of rows) {
      const itemId = row.supplierItem?.id;
      if (itemId === undefined || itemId === null) continue;
      if (!result.has(itemId)) result.set(itemId, new Set());
      result.get(itemId).add(row.product);
    }
  }
  return result;
};

const loadDocumentRows = async (strapi, documentIds) => {
  const documents = new Map();
  for (const ids of chunks([...new Set(documentIds)])) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: PRODUCT_FIELDS,
      where: { documentId: { $in: ids } },
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      if (!documents.has(row.documentId)) documents.set(row.documentId, []);
      documents.get(row.documentId).push(row);
    }
  }
  return documents;
};

/** The documentIds among the given products that are marked as our own stock. */
const ownStockProducts = async (strapi, productDocumentIds) => {
  const marked = new Set();
  for (const ids of chunks([...new Set(productDocumentIds)])) {
    const rows = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findMany({ select: ["product"], where: { product: { $in: ids } } });
    for (const row of rows) marked.add(row.product);
  }
  return marked;
};

/**
 * One entry per existing product: its rows (every locale, draft and published), all its links, whether
 * it is our own stock and its winning price rule (null for none or for our own stock), in the order the
 * products were created. A link left behind by a deleted product is skipped.
 */
const loadProductEntries = async (strapi, documentIds) => {
  const documents = await loadDocumentRows(strapi, documentIds);
  const links = await loadLinks(strapi, [...documents.keys()]);
  const ownStock = await ownStockProducts(strapi, [...documents.keys()]);
  const rules = await loadPriceRules(strapi, [...documents.keys()].filter((documentId) => !ownStock.has(documentId)));
  return [...documents.entries()]
    .map(([documentId, rows]) => ({
      documentId,
      rows,
      links: links.get(documentId) ?? [],
      ownStock: ownStock.has(documentId),
      priceRule: rules.get(documentId) ?? null,
    }))
    .sort((a, b) => a.rows[0].id - b.rows[0].id);
};

/** The name of each product, Ukrainian and published first, and whether any of its rows is published. */
const productNames = async (strapi, documentIds) => {
  const names = new Map();
  for (const ids of chunks([...new Set(documentIds)].filter(Boolean))) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["documentId", "locale", "name", "publishedAt"],
      where: { documentId: { $in: ids } },
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      const rank = (row.locale === "uk" ? 2 : 0) + (row.publishedAt ? 1 : 0);
      const known = names.get(row.documentId);
      const published = Boolean(row.publishedAt) || Boolean(known?.published);
      if (!known || rank > known.rank) names.set(row.documentId, { rank, name: row.name, published });
      else known.published = published;
    }
  }
  return names;
};

const productLinksSummary = async (strapi, productDocumentId) =>
  ((await loadLinks(strapi, [productDocumentId])).get(productDocumentId) ?? []).map((link) => ({
    supplierItem: link.item?.documentId ?? null,
    itemName: link.item?.name ?? null,
    supplier: link.supplier ? { documentId: link.supplier.documentId, name: link.supplier.name } : null,
    supplierOption: link.option,
  }));

module.exports = {
  cleanOption,
  linkKeyOf,
  optionRefusal,
  loadDocumentRows,
  loadLinks,
  loadProductEntries,
  ownStockProducts,
  productLinksSummary,
  productNames,
  productsByItem,
  productsLinkedToSupplier,
};
