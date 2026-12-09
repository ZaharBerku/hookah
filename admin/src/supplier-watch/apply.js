"use strict";

const { diffSupplierItemWithWarnings } = require("./diff");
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

/**
 * Diffs the work list items owned by `watchDocumentIds`. Items of other watches are held back, and a
 * second change of the same field of one product (two items linked to it) is dropped with a warning.
 */
const planChanges = ({ workList, watchDocumentIds }) => {
  const changes = [];
  const warnings = [];
  const heldBack = [];
  const snapshots = new Map();
  const planned = new Set();
  for (const { item, products } of workList.items) {
    if (!watchDocumentIds.has(item.watchDocumentId)) {
      heldBack.push({ supplierItemDocumentId: item.documentId, name: item.name, watchDocumentId: item.watchDocumentId });
      continue;
    }
    const diff = diffSupplierItemWithWarnings(item, products);
    for (const warning of diff.warnings) warnings.push({ ...warning, itemName: item.name, itemUrl: item.url });
    for (const change of diff.changes) {
      const key = `${change.productDocumentId}:${change.field}`;
      if (planned.has(key)) {
        warnings.push({
          productDocumentId: change.productDocumentId,
          supplierItemDocumentId: item.documentId,
          code: "several-items",
          option: change.option,
          message: "the product is linked to several supplier items; only the first change of this field was kept",
          itemName: item.name,
          itemUrl: item.url,
        });
        continue;
      }
      planned.add(key);
      changes.push({ ...change, itemName: item.name, itemUrl: item.url });
    }
    for (const row of products) {
      const rows = snapshots.get(row.documentId) ?? [];
      if (!rows.some((known) => known.id === row.id)) rows.push(row);
      snapshots.set(row.documentId, rows);
    }
  }
  return { changes, warnings, heldBack, snapshots };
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

/**
 * Writes price and stock to every row of one product document (locales, draft and published) under
 * the row locks the order code takes. Skips the product when its rows moved since the work list.
 */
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

/** Applies planned changes product by product; returns how many products were written and the skips. */
const applyChanges = async (strapi, { changes, snapshots }) => {
  let written = 0;
  const warnings = [];
  for (const [documentId, productChanges] of groupByProduct(changes)) {
    const outcome = await applyProductChanges(strapi, {
      documentId,
      expected: snapshots.get(documentId) ?? [],
      changes: productChanges,
    });
    for (const change of productChanges) {
      change.status = outcome.status;
      if (outcome.code) change.skipCode = outcome.code;
    }
    if (outcome.status === "applied") {
      written += 1;
    } else {
      const [first] = productChanges;
      warnings.push({
        productDocumentId: documentId,
        supplierItemDocumentId: first.supplierItemDocumentId,
        code: outcome.code,
        option: first.option,
        message: SKIP_MESSAGES[outcome.code],
        itemName: first.itemName,
        itemUrl: first.itemUrl,
      });
    }
  }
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
