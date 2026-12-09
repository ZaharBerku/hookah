"use strict";

const { SUPPLIER_ITEM_UID } = require("./content-types");

const PRODUCT_UID = "api::product.product";
const WORK_STATES = ["linked", "drafted", "gone"];
const ID_CHUNK = 500;
const PRODUCT_FIELDS = ["id", "documentId", "locale", "publishedAt", "price", "numberOf", "supplierOption"];

const PARTIALLY_LINKED_MESSAGE =
  "not every row of the product (locale, draft or published) is linked to the same supplier item and option; relink it with supplier_watch_link";

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const linkedDocumentIds = async (strapi, itemIds) => {
  const documentIds = new Set();
  for (const ids of chunks(itemIds)) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["documentId"],
      where: { supplierItem: { id: { $in: ids } } },
    });
    for (const row of rows) documentIds.add(row.documentId);
  }
  return [...documentIds];
};

const loadDocumentRows = async (strapi, documentIds) => {
  const documents = new Map();
  for (const ids of chunks([...new Set(documentIds)])) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: PRODUCT_FIELDS,
      where: { documentId: { $in: ids } },
      populate: { supplierItem: { select: ["id", "documentId"] } },
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      if (!documents.has(row.documentId)) documents.set(row.documentId, []);
      documents.get(row.documentId).push(row);
    }
  }
  return documents;
};

const optionOf = (row) => (typeof row.supplierOption === "string" && row.supplierOption.trim() !== "" ? row.supplierOption.trim() : null);

// Null when the rows of the product disagree on the item or option, or one of them is unlinked.
const documentLink = (rows) => {
  const [first] = rows;
  if (!first?.supplierItem) return null;
  const option = optionOf(first);
  const consistent = rows.every((row) => row.supplierItem?.id === first.supplierItem.id && optionOf(row) === option);
  return consistent ? { itemId: first.supplierItem.id, itemDocumentId: first.supplierItem.documentId, option } : null;
};

const stripLink = ({ supplierItem, ...row }) => row;

const partiallyLinkedWarning = (documentId, rows) => ({
  productDocumentId: documentId,
  supplierItemDocumentId: rows.find((row) => row.supplierItem)?.supplierItem.documentId ?? null,
  code: "partially-linked",
  option: null,
  message: PARTIALLY_LINKED_MESSAGE,
});

const itemFields = (row) => ({
  documentId: row.documentId,
  externalId: row.externalId,
  url: row.url ?? null,
  name: row.name ?? null,
  price: Number(row.price) > 0 ? Number(row.price) : null,
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: Array.isArray(row.options) ? row.options : [],
  state: row.state,
  watchDocumentId: row.watch?.documentId ?? null,
  lastSeenAt: row.lastSeenAt ?? null,
});

const toTime = (value) => {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

const exclusionOf = (row, runTime) => {
  if (row.state === "gone") return null;
  const seenAt = toTime(row.lastSeenAt);
  if (seenAt === null || seenAt < runTime) return { reason: "not-seen-this-run" };
  if (row.lastPageError) return { reason: "page-error", lastPageError: row.lastPageError };
  const pageAt = toTime(row.lastPageAt);
  if (pageAt === null || pageAt < runTime) return { reason: "page-not-read-this-run" };
  return null;
};

// A linked or drafted item counts only when the crawl that started at `runAt` saw it and read its page;
// a gone item always counts, since its diff does not read the item's data.
const loadSupplierWorkList = async ({ strapi, supplier, runAt }) => {
  const documentId = typeof supplier === "string" ? supplier : supplier?.documentId;
  if (!documentId) throw new Error("loadSupplierWorkList needs a supplier documentId");
  const runTime = toTime(runAt);
  if (runTime === null) throw new Error("loadSupplierWorkList needs the start time of the crawl");
  const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
    where: { supplier: { documentId }, state: { $in: WORK_STATES } },
    populate: { watch: { select: ["documentId"] } },
    orderBy: { id: "asc" },
  });
  const itemIds = new Set(rows.map((row) => row.id));
  const documents = await loadDocumentRows(strapi, await linkedDocumentIds(strapi, [...itemIds]));
  const products = new Map();
  const warnings = [];
  for (const [productDocumentId, productRows] of documents) {
    const link = documentLink(productRows);
    if (!link) {
      warnings.push(partiallyLinkedWarning(productDocumentId, productRows));
      continue;
    }
    if (!itemIds.has(link.itemId)) continue;
    if (!products.has(link.itemId)) products.set(link.itemId, []);
    products.get(link.itemId).push(...productRows.map(stripLink));
  }
  const items = [];
  const excluded = [];
  for (const row of rows) {
    const linked = products.get(row.id) ?? [];
    if (linked.length === 0) continue;
    const exclusion = exclusionOf(row, runTime);
    if (exclusion) {
      excluded.push({ ...itemFields(row), ...exclusion });
      continue;
    }
    items.push({ item: itemFields(row), products: linked });
  }
  return { supplier: { documentId }, items, excluded, warnings };
};

module.exports = { WORK_STATES, documentLink, loadDocumentRows, loadSupplierWorkList, stripLink };
