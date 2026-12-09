"use strict";

const { diffSupplierItemWithWarnings } = require("./diff");
const { documentLink, loadDocumentRows, stripLink } = require("./work-list");
const { applyStock, isBusyError, lockDocumentRows } = require("../api/product/utils/stock");

const PRODUCT_UID = "api::product.product";
const DEFAULT_MAX_CHANGE_SHARE = 0.3;
const DEFAULT_MIN_CHANGE_FLOOR = 5;
const LOCK_TIMEOUT = "5s";
const ID_CHUNK = 500;

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const samePrice = (a, b) => {
  const [x, y] = [toNumber(a), toNumber(b)];
  return x === null || y === null ? x === y : Math.abs(x - y) < 0.005;
};

const maxChangeShareOf = (supplier) => {
  const share = toNumber(supplier?.maxChangeShare);
  return share !== null && share >= 0 && share <= 1 ? share : DEFAULT_MAX_CHANGE_SHARE;
};

const minChangeFloorOf = (supplier) => {
  const floor = toNumber(supplier?.minChangeFloor);
  return floor !== null && Number.isInteger(floor) && floor >= 0 ? floor : DEFAULT_MIN_CHANGE_FLOOR;
};

// The share is rounded up with a small tolerance, so 0.3 of 10 allows 3 and not 4.
const allowedChanges = ({ linkedProducts, maxChangeShare, minChangeFloor }) =>
  Math.max(Math.ceil(maxChangeShare * linkedProducts - 1e-9), minChangeFloor);

const withItem = (entry, item) => ({ ...entry, itemName: item.name, itemUrl: item.url });

const planChanges = ({ workList, watchDocumentIds }) => {
  const changes = [];
  const warnings = [...(workList.warnings ?? [])];
  const heldBack = [];
  const snapshots = new Map();
  const items = new Map();
  for (const { item, products } of workList.items) {
    if (!watchDocumentIds.has(item.watchDocumentId)) {
      heldBack.push({ supplierItemDocumentId: item.documentId, name: item.name, watchDocumentId: item.watchDocumentId });
      continue;
    }
    const diff = diffSupplierItemWithWarnings(item, products);
    for (const warning of diff.warnings) warnings.push(withItem(warning, item));
    for (const change of diff.changes) changes.push({ ...withItem(change, item), status: "planned" });
    for (const row of products) {
      const rows = snapshots.get(row.documentId) ?? [];
      rows.push(row);
      snapshots.set(row.documentId, rows);
      items.set(row.documentId, item);
    }
  }
  return { changes, warnings, heldBack, snapshots, items };
};

const countLinkedProducts = async (strapi, supplierDocumentId) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["documentId"],
    where: { supplierItem: { supplier: { documentId: supplierDocumentId } } },
  });
  return new Set(rows.map((row) => row.documentId)).size;
};

const productNames = async (strapi, documentIds) => {
  const names = new Map();
  const ids = [...new Set(documentIds)];
  for (let index = 0; index < ids.length; index += ID_CHUNK) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["documentId", "locale", "name", "publishedAt"],
      where: { documentId: { $in: ids.slice(index, index + ID_CHUNK) } },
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

const safetyBlock = ({ crawl, changedProducts, linkedProducts, maxChangeShare, minChangeFloor = DEFAULT_MIN_CHANGE_FLOOR }) => {
  const watches = crawl.watches.length;
  const failedWatches = crawl.watches.filter((watch) => watch.status === "failed").length;
  const allowed = allowedChanges({ linkedProducts, maxChangeShare, minChangeFloor });
  const details = { failedWatches, watches, changedProducts, linkedProducts, maxChangeShare, minChangeFloor, allowedChanges: allowed };
  if (watches > 0 && failedWatches * 2 > watches) {
    return { code: "too-many-failed-watches", message: `${failedWatches} of ${watches} watches failed`, ...details };
  }
  if (changedProducts > allowed) {
    return {
      code: "max-change-share",
      message: `${changedProducts} of ${linkedProducts} linked products would change, the limit is ${allowed} (${Math.round(maxChangeShare * 100)}%, at least ${minChangeFloor})`,
      ...details,
    };
  }
  return null;
};

const unchangedSince = (expected, locked, prices) => {
  if (locked.length !== expected.length) return false;
  const known = new Map(expected.map((row) => [row.id, row]));
  for (const row of locked) {
    const before = known.get(row.id);
    if (!before) return false;
    if ((toNumber(before.numberOf) ?? 0) !== row.numberOf) return false;
    if (!samePrice(before.price, prices.get(row.id))) return false;
  }
  return true;
};

// Locks every row of the document like the order code does, and writes only if no row moved since `expected`.
const applyProductChanges = async (strapi, { documentId, expected, changes }) => {
  try {
    return await strapi.db.transaction(async ({ trx }) => {
      if (strapi.db.dialect.client === "postgres") {
        await strapi.db.connection.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`).transacting(trx);
      }
      const locked = await lockDocumentRows(strapi, trx, documentId);
      if (locked.length === 0) return { status: "skipped", code: "product-missing" };
      const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["id", "price"], where: { documentId } });
      const prices = new Map(rows.map((row) => [row.id, row.price]));
      if (!unchangedSince(expected, locked, prices)) return { status: "skipped", code: "product-changed" };
      for (const change of changes) {
        if (change.field === "price") {
          await strapi.db.query(PRODUCT_UID).updateMany({ where: { documentId }, data: { price: change.to } });
        } else if (change.field === "numberOf") {
          await applyStock(strapi, trx, documentId, change.to);
        }
      }
      return { status: "applied", code: null };
    });
  } catch (error) {
    if (isBusyError(error) || error?.details?.code === "STOCK_BUSY") return { status: "skipped", code: "product-busy" };
    throw error;
  }
};

const groupByProduct = (changes) => {
  const products = new Map();
  for (const change of changes) {
    const list = products.get(change.productDocumentId) ?? [];
    list.push(change);
    products.set(change.productDocumentId, list);
  }
  return products;
};

const SKIP_MESSAGES = {
  "product-missing": "the product no longer exists",
  "product-changed": "the product price or stock changed while the supplier was read; it is checked again next run",
  "product-busy": "the product was locked by an order or another save; it is checked again next run",
};

const RETRIED_CODES = new Set(["product-busy", "product-changed"]);

const markOutcome = (changes, outcome) => {
  for (const change of changes) {
    change.status = outcome.status;
    if (outcome.code) change.skipCode = outcome.code;
    else delete change.skipCode;
  }
};

const skipWarning = (documentId, [first], code) => ({
  productDocumentId: documentId,
  supplierItemDocumentId: first.supplierItemDocumentId,
  code,
  option: first.option,
  message: SKIP_MESSAGES[code],
  itemName: first.itemName,
  itemUrl: first.itemUrl,
});

// Re-diffs one product from its current rows; null when it is no longer wholly linked to `item`.
const freshPlan = async (strapi, documentId, item) => {
  const rows = (await loadDocumentRows(strapi, [documentId])).get(documentId) ?? [];
  const link = documentLink(rows);
  if (!link || link.itemDocumentId !== item.documentId) return null;
  const products = rows.map(stripLink);
  const diff = diffSupplierItemWithWarnings(item, products);
  return {
    rows: products,
    changes: diff.changes.map((change) => ({ ...withItem(change, item), status: "planned" })),
    warnings: diff.warnings.map((warning) => withItem(warning, item)),
  };
};

const replaceChanges = (changes, documentId, fresh) => {
  const at = changes.findIndex((change) => change.productDocumentId === documentId);
  const kept = changes.filter((change) => change.productDocumentId !== documentId);
  changes.splice(0, changes.length, ...kept.slice(0, at), ...fresh, ...kept.slice(at));
};

// A product skipped as busy or changed is re-read and retried once after the others. Skip warnings go
// to `warnings` as they happen, so they survive a later throw.
const applyChanges = async (strapi, plan, warnings = []) => {
  const { changes, snapshots, items = new Map() } = plan;
  const retry = [];
  for (const [documentId, productChanges] of groupByProduct(changes)) {
    const outcome = await applyProductChanges(strapi, { documentId, expected: snapshots.get(documentId) ?? [], changes: productChanges });
    if (outcome.status !== "applied" && RETRIED_CODES.has(outcome.code) && items.has(documentId)) {
      retry.push({ documentId, code: outcome.code });
      continue;
    }
    markOutcome(productChanges, outcome);
    if (outcome.status !== "applied") warnings.push(skipWarning(documentId, productChanges, outcome.code));
  }
  for (const { documentId, code } of retry) {
    const fresh = await freshPlan(strapi, documentId, items.get(documentId));
    if (!fresh) {
      const productChanges = changes.filter((change) => change.productDocumentId === documentId);
      markOutcome(productChanges, { status: "skipped", code });
      warnings.push(skipWarning(documentId, productChanges, code));
      continue;
    }
    replaceChanges(changes, documentId, fresh.changes);
    const known = new Set((plan.warnings ?? []).map((warning) => `${warning.productDocumentId}:${warning.code}`));
    warnings.push(...fresh.warnings.filter((warning) => !known.has(`${warning.productDocumentId}:${warning.code}`)));
    if (fresh.changes.length === 0) continue;
    const outcome = await applyProductChanges(strapi, { documentId, expected: fresh.rows, changes: fresh.changes });
    markOutcome(fresh.changes, outcome);
    if (outcome.status !== "applied") warnings.push(skipWarning(documentId, fresh.changes, outcome.code));
  }
  const written = new Set(changes.filter((change) => change.status === "applied").map((change) => change.productDocumentId)).size;
  return { written, warnings };
};

module.exports = {
  DEFAULT_MAX_CHANGE_SHARE,
  DEFAULT_MIN_CHANGE_FLOOR,
  allowedChanges,
  applyChanges,
  applyProductChanges,
  countLinkedProducts,
  maxChangeShareOf,
  minChangeFloorOf,
  planChanges,
  productNames,
  safetyBlock,
};
