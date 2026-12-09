"use strict";

const { SUPPLIER_ITEM_UID } = require("./content-types");

const PRODUCT_UID = "api::product.product";
const WORK_STATES = ["linked", "drafted", "gone"];
const ID_CHUNK = 500;
const PRODUCT_FIELDS = ["id", "documentId", "locale", "publishedAt", "price", "numberOf", "supplierOption"];

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const productRowsByItem = async (strapi, itemIds) => {
  const rows = new Map();
  for (const ids of chunks(itemIds)) {
    const products = await strapi.db.query(PRODUCT_UID).findMany({
      select: PRODUCT_FIELDS,
      where: { supplierItem: { id: { $in: ids } } },
      populate: { supplierItem: { select: ["id"] } },
      orderBy: { id: "asc" },
    });
    for (const { supplierItem, ...product } of products) {
      if (!supplierItem) continue;
      if (!rows.has(supplierItem.id)) rows.set(supplierItem.id, []);
      rows.get(supplierItem.id).push(product);
    }
  }
  return rows;
};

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
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

const exclusionOf = (row, runTime) => {
  if (row.state === "gone") return null;
  const seenAt = toTime(row.lastSeenAt);
  if (seenAt === null || seenAt < runTime) return { reason: "not-seen-this-run" };
  if (row.lastPageError) return { reason: "page-error", lastPageError: row.lastPageError };
  return null;
};

/**
 * Items whose data the apply step may act on: linked, drafted or gone items with at least one linked
 * product row. A linked or drafted item counts only when the crawl that started at `runAt` saw it and
 * read its page; a gone item always counts, since its diff does not read the item's data.
 */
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
  const products = await productRowsByItem(strapi, rows.map((row) => row.id));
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
  return { supplier: { documentId }, items, excluded };
};

module.exports = { WORK_STATES, loadSupplierWorkList };
