"use strict";

const { diffProduct } = require("./diff");
const { PRODUCT_UID, SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID } = require("./content-types");
const { classifyLink, toTime } = require("./freshness");
const { loadProductEntries, ownStockProducts } = require("./links");
const { loadPriceRules, ruleFingerprint } = require("./price-rule-store");
const { runTransaction } = require("../database/transaction");
const { applyStock, isBusyError, lockDocumentRows } = require("../api/product/utils/stock");

const DEFAULT_MAX_CHANGE_SHARE = 0.3;
const DEFAULT_MIN_CHANGE_FLOOR = 5;
const LOCK_TIMEOUT = "5s";
const SOURCE_CHANGED = "supplier-item-changed";
const SOURCE_CHANGED_MESSAGE = "a supplier link or item identity changed during the run; the product is left unchanged";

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

const sameIdentity = (left, right) =>
  left?.documentId === right.documentId && left?.externalId === right.externalId;

const sourceIdentitiesOf = (links) => new Map(links.map(({ documentId, item, supplierOption }) => [
  documentId, { documentId: item?.documentId ?? null, externalId: item?.externalId ?? null, supplierOption },
]));

const sameSources = (current, expected) => current.size === expected.size && [...expected].every(([id, source]) => {
  const link = current.get(id);
  return link && sameIdentity(link, source) && link.supplierOption === source.supplierOption;
});

const changedSinceCrawl = ({ own, item }, context) => {
  if (!own || !item) return false;
  const previous = context?.itemIdentities?.get(item.id);
  if (previous && !sameIdentity(item, previous)) return true;
  const cost = context?.confirmedCosts?.get(item.documentId);
  return Boolean(cost && cost.externalId !== item.externalId);
};

// A link of another supplier that is disabled or only reports, and a link to an item a person ignored, are
// left out of the decision, as if absent.
const planEntry = (entry, context, okWatches) => {
  const classified = entry.links.map((link) => classifyLink(link, context, okWatches));
  const links = classified.filter((link) => !link.unused);
  const unused = classified.filter((link) => link.unused);
  const stale = links.find((link) => changedSinceCrawl(link, context));
  if (stale) {
    const { documentId, name, url } = stale.item;
    return {
      links,
      unused,
      changes: [],
      warnings: [{
        productDocumentId: entry.documentId, supplierItemDocumentId: documentId, itemName: name, itemUrl: url,
        option: stale.option, linkCount: links.length, code: SOURCE_CHANGED, message: SOURCE_CHANGED_MESSAGE,
      }],
    };
  }
  const diff = diffProduct(entry, links, {
    ...(context?.now == null ? {} : { now: new Date(context.now) }),
    minMargin: context?.minMargin ?? null,
    confirmedCosts: context?.confirmedCosts ?? null,
    keepCostBrands: context?.keepCostBrands ?? null,
  });
  return {
    links,
    unused,
    changes: diff.changes.map((change) => ({ ...change, status: "planned" })),
    warnings: diff.warnings,
  };
};

const noteUnused = (unused, documentId, links) => {
  for (const link of links) {
    const supplierDocumentId = link.supplier?.documentId ?? null;
    const key = `${supplierDocumentId}:${link.unused}`;
    const known = unused.get(key) ?? { supplierDocumentId, supplierName: link.supplier?.name ?? null, reason: link.unused, products: new Set() };
    known.products.add(documentId);
    unused.set(key, known);
  }
};

// An own link outside the watches that succeeded is held back: stale for the diff and listed in the report.
const planChanges = ({ workList, watchDocumentIds }) => {
  const changes = [];
  const warnings = [...(workList.warnings ?? [])];
  const diffWarningsByProduct = new Map();
  const heldBack = new Map();
  const unused = new Map();
  const snapshots = new Map();
  const sources = new Map();
  const rules = new Map();
  for (const entry of workList.products) {
    const planned = planEntry(entry, workList.context, watchDocumentIds);
    noteUnused(unused, entry.documentId, planned.unused);
    for (const link of planned.links) {
      if (link.staleReason !== "held-back" || heldBack.has(link.item.documentId)) continue;
      heldBack.set(link.item.documentId, { supplierItemDocumentId: link.item.documentId, name: link.item.name, watchDocumentId: link.item.watchDocumentId });
    }
    warnings.push(...planned.warnings);
    if (planned.warnings.length > 0) diffWarningsByProduct.set(entry.documentId, new Set(planned.warnings));
    changes.push(...planned.changes);
    snapshots.set(entry.documentId, entry.rows);
    if (planned.changes.length > 0) sources.set(entry.documentId, sourceIdentitiesOf(entry.links));
    rules.set(entry.documentId, ruleFingerprint(entry.priceRule));
  }
  const unusedSuppliers = [...unused.values()].map(({ products, ...supplier }) => ({ ...supplier, products: products.size }));
  return { changes, warnings, diffWarningsByProduct, heldBack: [...heldBack.values()], unusedSuppliers, snapshots, sources, rules, context: workList.context, watchDocumentIds };
};

const safetyBlock = ({ crawl, changedProducts, linkedProducts, maxChangeShare, minChangeFloor = DEFAULT_MIN_CHANGE_FLOOR, valveExemptProducts = 0 }) => {
  const watches = crawl.watches.length;
  const failedWatches = crawl.watches.filter((watch) => watch.status === "failed").length;
  const allowed = allowedChanges({ linkedProducts, maxChangeShare, minChangeFloor });
  const details = { failedWatches, watches, changedProducts, linkedProducts, maxChangeShare, minChangeFloor, allowedChanges: allowed, valveExemptProducts };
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

const timeOf = (value) => (value === null || value === undefined ? null : new Date(value).getTime());

const sameValue = (a, b) => samePrice(a ?? null, b ?? null);

const unchangedSince = (expected, locked, current) => {
  if (locked.length !== expected.length) return false;
  const known = new Map(expected.map((row) => [row.id, row]));
  for (const row of locked) {
    const before = known.get(row.id);
    if (!before) return false;
    if ((toNumber(before.numberOf) ?? 0) !== row.numberOf) return false;
    if (timeOf(before.restockHeldUntil) !== timeOf(row.restockHeldUntil)) return false;
    const now = current.get(row.id) ?? {};
    if (!sameValue(before.price, now.price) || !sameValue(before.discount, now.discount) || !sameValue(before.purchasePrice, now.purchasePrice)) return false;
  }
  return true;
};

const sourcesStillMatch = async (strapi, trx, productDocumentId, expected) => {
  if (!expected) return true;
  const link = strapi.db.metadata.get(SUPPLIER_LINK_UID);
  const item = strapi.db.metadata.get(SUPPLIER_ITEM_UID);
  const relation = link.attributes.supplierItem.joinTable;
  const postgres = strapi.db.dialect.client === "postgres";
  const links = strapi.db.getConnection(`${link.tableName} as link`).transacting(trx)
    .where(`link.${link.attributes.product.columnName}`, productDocumentId);
  const itemQuery = links.clone()
    .join(`${relation.name} as relation`, `relation.${relation.joinColumn.name}`, "link.id")
    .join(`${item.tableName} as item`, "item.id", `relation.${relation.inverseJoinColumn.name}`)
    .orderBy("link.id").select({
      linkId: "link.id",
      documentId: `item.${item.attributes.documentId.columnName}`,
      externalId: `item.${item.attributes.externalId.columnName}`,
    });
  if (postgres) itemQuery.forShare();

  const query = links.leftJoin(itemQuery.as("source"), "source.linkId", "link.id")
    .orderBy("link.id").select({
      linkDocumentId: `link.${link.attributes.documentId.columnName}`,
      supplierOption: `link.${link.attributes.supplierOption.columnName}`,
      documentId: "source.documentId",
      externalId: "source.externalId",
    });
  if (postgres) query.forShare("link");
  const rows = await query;
  const current = new Map(rows.map(({ linkDocumentId, ...source }) => [linkDocumentId, source]));
  return rows.length === expected.size && sameSources(current, expected);
};

// Keep the run's hold on the supplier, the source identities and the product rows stable through the write.
const applyProductChanges = async (strapi, { documentId, expected, expectedRule, expectedSources, changes, ownership = null }) => {
  try {
    return await runTransaction(strapi, async (trx) => {
      if (strapi.db.dialect.client === "postgres") {
        await strapi.db.connection.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`).transacting(trx);
      }
      await ownership?.hold(trx);
      const locked = await lockDocumentRows(strapi, trx, documentId);
      if (locked.length === 0) return { status: "skipped", code: "product-missing" };
      if ((await ownStockProducts(strapi, [documentId])).has(documentId)) return { status: "skipped", code: "own-stock" };
      if (!(await sourcesStillMatch(strapi, trx, documentId, expectedSources))) return { status: "skipped", code: SOURCE_CHANGED };
      const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["id", "price", "discount", "purchasePrice"], where: { documentId } });
      if (!unchangedSince(expected, locked, new Map(rows.map((row) => [row.id, row])))) return { status: "skipped", code: "product-changed" };
      if (expectedRule !== undefined && ruleFingerprint((await loadPriceRules(strapi, [documentId])).get(documentId)) !== expectedRule) {
        return { status: "skipped", code: "product-changed" };
      }
      for (const change of changes) {
        if (change.field === "price") {
          await strapi.db.query(PRODUCT_UID).updateMany({ where: { documentId }, data: { price: change.to } });
        } else if (change.field === "purchasePrice") {
          await strapi.db.query(PRODUCT_UID).updateMany({ where: { documentId }, data: { purchasePrice: change.to } });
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
  [SOURCE_CHANGED]: SOURCE_CHANGED_MESSAGE,
  "product-missing": "the product no longer exists",
  "product-changed": "the product price, stock or price rule changed while the supplier was read; it is checked again next run",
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
  itemName: first.itemName,
  itemUrl: first.itemUrl,
  option: first.option,
  linkCount: first.linkCount,
  code,
  message: SKIP_MESSAGES[code],
});

// Re-diffs one product from its current rows and links; null when it is no longer linked to the supplier,
// no changes when it became our own stock.
const freshPlan = async (strapi, documentId, plan) => {
  const [entry] = await loadProductEntries(strapi, [documentId]);
  if (!entry) return null;
  if (entry.ownStock) return { rows: entry.rows, rule: null, changes: [], warnings: [] };
  const originalSources = plan.sources?.get(documentId);
  const sources = sourceIdentitiesOf(entry.links);
  if (originalSources && !sameSources(sources, originalSources)) return { sourceChanged: true };
  const planned = planEntry(entry, plan.context, plan.watchDocumentIds);
  if (!planned.links.some((link) => link.own)) return null;
  return { rows: entry.rows, sources, rule: ruleFingerprint(entry.priceRule), changes: planned.changes, warnings: planned.warnings };
};

const replaceChanges = (changes, documentId, fresh) => {
  const at = changes.findIndex((change) => change.productDocumentId === documentId);
  const kept = changes.filter((change) => change.productDocumentId !== documentId);
  changes.splice(0, changes.length, ...kept.slice(0, at), ...fresh, ...kept.slice(at));
};

// A product skipped as busy or changed is re-read and retried once after the others; one marked as our own
// stock during the run loses its changes. Skip warnings go to `warnings` as they happen, so they survive a
// later throw.
const applyChanges = async (strapi, plan, warnings = [], checkChanges = null, ownership = null) => {
  const { changes, snapshots } = plan;
  const canRetry = Boolean(plan.context);
  const retry = [];
  for (const [documentId, productChanges] of groupByProduct(changes)) {
    const outcome = await applyProductChanges(strapi, {
      documentId,
      expected: snapshots.get(documentId) ?? [],
      expectedRule: plan.rules?.has(documentId) ? plan.rules.get(documentId) : undefined,
      expectedSources: plan.sources?.get(documentId),
      changes: productChanges,
      ownership,
    });
    if (outcome.code === "own-stock") {
      replaceChanges(changes, documentId, []);
      continue;
    }
    if (outcome.status !== "applied" && RETRIED_CODES.has(outcome.code) && canRetry) {
      retry.push({ documentId, code: outcome.code });
      continue;
    }
    markOutcome(productChanges, outcome);
    if (outcome.status !== "applied") warnings.push(skipWarning(documentId, productChanges, outcome.code));
  }
  const retryPlans = [];
  for (const { documentId, code } of retry) {
    const fresh = await freshPlan(strapi, documentId, plan);
    if (!fresh || fresh.sourceChanged) {
      const skipCode = fresh?.sourceChanged ? SOURCE_CHANGED : code;
      const productChanges = changes.filter((change) => change.productDocumentId === documentId);
      markOutcome(productChanges, { status: "skipped", code: skipCode });
      warnings.push(skipWarning(documentId, productChanges, skipCode));
      continue;
    }
    plan.rules?.set(documentId, fresh.rule);
    replaceChanges(changes, documentId, fresh.changes);
    const staleWarnings = plan.diffWarningsByProduct?.get(documentId);
    if (staleWarnings) plan.warnings = plan.warnings.filter((warning) => !staleWarnings.has(warning));
    warnings.push(...fresh.warnings);
    if (fresh.changes.length > 0) retryPlans.push({ documentId, fresh });
  }
  const blocked = retryPlans.length > 0
    ? checkChanges?.(changes.filter((change) => change.status === "applied" || change.status === "planned")) ?? null
    : null;
  for (const { documentId, fresh } of retryPlans) {
    if (blocked) {
      markOutcome(fresh.changes, { status: "skipped", code: blocked.code });
      continue;
    }
    const outcome = await applyProductChanges(strapi, {
      documentId, expected: fresh.rows, expectedRule: fresh.rule, expectedSources: fresh.sources, changes: fresh.changes, ownership,
    });
    if (outcome.code === "own-stock") {
      replaceChanges(changes, documentId, []);
      continue;
    }
    markOutcome(fresh.changes, outcome);
    if (outcome.status !== "applied") warnings.push(skipWarning(documentId, fresh.changes, outcome.code));
  }
  const written = new Set(changes.filter((change) => change.status === "applied").map((change) => change.productDocumentId)).size;
  return { written, warnings, blocked };
};

const isCostOnly = (change) => change.field === "purchasePrice";

/** Products with a change the storefront shows; a purchase price alone is private and does not count. */
const visibleProducts = (changes) => new Set(changes.filter((change) => !isCostOnly(change)).map((change) => change.productDocumentId));

// Direct fixed-rule changes are exempt. Other rule and margin changes need settled supplier data.
const valveExemptProducts = (changes, { supplier, minMarginChangedAt = null }) => {
  const since = supplier?.lastFullRunStatus === "ok" ? toTime(supplier.lastFullRunAt) : null;
  const newerThanRun = (value) => {
    const time = toTime(value);
    return time !== null && time > since;
  };
  const settled = (change) => {
    if (since === null || change.sources?.[0]?.supplierDocumentId !== supplier.documentId) return false;
    const sourceChangedAt = toTime(change.sourceChangedAt);
    return sourceChangedAt !== null && sourceChangedAt <= since;
  };
  const exempt = (change) => {
    if (change.field !== "price") return false;
    if (change.reason === "min-margin") {
      return settled(change) && (newerThanRun(minMarginChangedAt) || newerThanRun(change.priceRule?.valuesChangedAt));
    }
    if (change.reason !== "price-rule" || !change.priceRule) return false;
    if (change.priceRule.kind === "fixed") return true;
    return settled(change) && newerThanRun(change.priceRule.valuesChangedAt);
  };
  const products = new Set();
  for (const [documentId, productChanges] of groupByProduct(changes.filter((change) => !isCostOnly(change)))) {
    if (productChanges.every(exempt)) products.add(documentId);
  }
  return products;
};

module.exports = {
  DEFAULT_MAX_CHANGE_SHARE,
  DEFAULT_MIN_CHANGE_FLOOR,
  allowedChanges,
  applyChanges,
  applyProductChanges,
  maxChangeShareOf,
  minChangeFloorOf,
  planChanges,
  safetyBlock,
  valveExemptProducts,
  visibleProducts,
};
