"use strict";

const { SUPPLIER_UID } = require("./content-types");
const { crawlSupplier, withSupplierLock } = require("./crawl");
const { loadSupplierWorkList } = require("./work-list");
const { applyChanges, maxChangeShareOf, minChangeFloorOf, planChanges, safetyBlock, valveExemptProducts, visibleProducts } = require("./apply");
const { productNames } = require("./links");
const { clearLinkProblems, pendingLinkProblems } = require("./migrate-links");
const { RunLostError } = require("./run-ownership");
const { priceChangeOfDocuments } = require("../storefront/catalog-state");
const { notifyStorefront } = require("../storefront/refresh");
const { sendRunReport } = require("./telegram");

const MODES = new Set(["report", "apply"]);
const SKIP_MESSAGES = {
  "supplier-not-found": "the supplier does not exist",
  "supplier-disabled": "the supplier is disabled",
  "already-running": "another run of this supplier is in progress",
  "dealer-sample-running": "a sample of the dealer prices is still being read",
  "run-cancelled": "the server is stopping",
};

const errorMessage = (error) => String(error?.message ?? error);

// A new price or stock moves no product to another listing, so only pages that can show it refresh.
const refreshChangedProducts = async (strapi, { documentIds, stockDocumentIds, reason }) => {
  const change = await priceChangeOfDocuments(strapi, documentIds, { stockDocumentIds }).catch(() => ({ all: true }));
  return change ? notifyStorefront(strapi, { ...change, reason }) : null;
};

const supplierSummary = (supplier, documentId) => ({
  documentId: supplier?.documentId ?? documentId,
  name: supplier?.name ?? null,
  adapter: supplier?.adapter ?? null,
});

const emptyApply = (maxChangeShare = null, minChangeFloor = null) => ({
  linkedProducts: 0,
  ownStockProducts: 0,
  ruleProducts: 0,
  multiSupplierProducts: 0,
  changedProducts: 0,
  valveExemptProducts: 0,
  maxChangeShare,
  minChangeFloor,
  blocked: null,
  written: 0,
  changes: [],
  warnings: [],
  heldBack: [],
  excluded: [],
  unusedSuppliers: [],
});

const skippedRun = ({ supplier, documentId, mode, requestedMode, startedAt, now, code }) => ({
  supplier: supplierSummary(supplier, documentId),
  mode,
  requestedMode,
  status: "skipped",
  reason: { code, message: SKIP_MESSAGES[code] },
  startedAt: startedAt.toISOString(),
  finishedAt: now().toISOString(),
  crawl: null,
  apply: emptyApply(),
  refresh: null,
});

// A failed write is shown in the words the crawl made for it, never in the database's own.
const reported = ({ safeMessage, ...entry }) => (safeMessage === undefined ? entry : { ...entry, message: safeMessage });

const crawlPart = ({ startedAt, status, reason, partialRun, missesCounted, bannedListings, warnings = [], watches }) => ({
  startedAt,
  status,
  reason: reason && reported(reason),
  partialRun,
  missesCounted,
  bannedListings,
  warnings,
  watches: watches.map((watch) => ({ ...watch, errors: watch.errors.map(reported) })),
});

const describeChange = (change, names) => {
  const product = names.get(change.productDocumentId);
  return {
    productDocumentId: change.productDocumentId,
    productName: product?.name ?? null,
    productPublished: product?.published ?? false,
    supplierItemDocumentId: change.supplierItemDocumentId,
    itemName: change.itemName ?? null,
    itemUrl: change.itemUrl ?? null,
    field: change.field,
    from: change.from,
    to: change.to,
    reason: change.reason,
    ...(change.priceRule ? { supplierPrice: change.supplierPrice ?? null, priceRule: change.priceRule } : {}),
    ...(change.reason === "min-margin"
      ? {
          supplierPrice: change.supplierPrice ?? null,
          priceRule: change.priceRule ?? null,
          targetPrice: change.targetPrice ?? null,
          cost: change.cost,
          minMarginPercent: change.minMarginPercent,
          marginPercent: change.marginPercent,
        }
      : {}),
    option: change.option ?? null,
    linkCount: change.linkCount ?? 1,
    sources: change.sources ?? [],
    status: change.status,
    ...(change.skipCode ? { skipCode: change.skipCode } : {}),
  };
};

const withProductName = (warning, names) => ({
  ...warning,
  productName: warning.productDocumentId ? names.get(warning.productDocumentId)?.name ?? null : null,
});

const evaluate = async ({ strapi, supplier, ownership, mode, crawl, refresh, now }) => {
  const apply = emptyApply(maxChangeShareOf(supplier), minChangeFloorOf(supplier));
  if (crawl.status !== "ok" && crawl.status !== "partial") return { apply, refreshResult: null };

  const workList = await loadSupplierWorkList({
    strapi,
    supplier: supplier.documentId,
    runAt: crawl.startedAt,
    confirmedCosts: crawl.confirmedCosts,
    itemIdentities: crawl.itemIdentities,
    now: now(),
  });
  const okWatches = new Set(crawl.watches.filter((watch) => watch.status === "ok").map((watch) => watch.watch.documentId));
  const plan = planChanges({ workList, watchDocumentIds: okWatches });
  apply.heldBack = plan.heldBack;
  apply.unusedSuppliers = plan.unusedSuppliers;
  apply.excluded = workList.excluded;
  apply.linkedProducts = workList.linkedProducts;
  apply.ownStockProducts = workList.ownStockProducts;
  apply.multiSupplierProducts = workList.products.filter(
    (entry) => new Set(entry.links.map((link) => link.supplier?.documentId ?? null)).size > 1
  ).length;
  const valveContext = { supplier, minMarginChangedAt: workList.context.minMarginChangedAt };
  const changeCounts = (changes) => ({
    changedProducts: visibleProducts(changes).size,
    valveExemptProducts: valveExemptProducts(changes, valveContext).size,
  });
  const checkChanges = (changes) => {
    const { changedProducts, valveExemptProducts } = changeCounts(changes);
    return safetyBlock({
      crawl,
      changedProducts: changedProducts - valveExemptProducts,
      valveExemptProducts,
      linkedProducts: apply.linkedProducts,
      maxChangeShare: apply.maxChangeShare,
      minChangeFloor: apply.minChangeFloor,
    });
  };
  apply.blocked = checkChanges(plan.changes);

  const skipWarnings = [];
  let refreshResult = null;
  let applyError = null;
  if (mode === "apply" && !apply.blocked && plan.changes.length > 0) {
    try {
      const outcome = await applyChanges(strapi, plan, skipWarnings, checkChanges, ownership);
      apply.blocked = outcome.blocked;
    } catch (error) {
      applyError = { code: error instanceof RunLostError ? error.code : "apply-error", message: errorMessage(error) };
      for (const change of plan.changes) if (change.status === "planned") change.status = "not-applied";
    }
    apply.written = new Set(plan.changes.filter((change) => change.status === "applied").map((change) => change.productDocumentId)).size;
    const applied = plan.changes.filter((change) => change.status === "applied");
    const shown = visibleProducts(applied);
    if (shown.size > 0) {
      const stockDocumentIds = [
        ...new Set(applied.filter((change) => change.field === "numberOf").map((change) => change.productDocumentId)),
      ].filter((documentId) => shown.has(documentId));
      refreshResult = await refresh(strapi, { documentIds: [...shown], stockDocumentIds, reason: "a supplier watch run" });
    }
  }

  const names = await productNames(strapi, [
    ...plan.changes.map((change) => change.productDocumentId),
    ...plan.warnings.map((warning) => warning.productDocumentId),
    ...skipWarnings.map((warning) => warning.productDocumentId),
  ]);
  Object.assign(apply, changeCounts(plan.changes));
  apply.ruleProducts = [...plan.rules.values()].filter((rule) => rule !== null).length;
  const costOnly = (change) => change.field === "purchasePrice";
  apply.changes = [...plan.changes.filter((change) => !costOnly(change)), ...plan.changes.filter(costOnly)].map((change) => describeChange(change, names));
  apply.warnings = [...plan.warnings, ...skipWarnings].map((warning) => withProductName(warning, names));
  return { apply, refreshResult, applyError };
};

const compactSummary = (result) => ({
  startedAt: result.startedAt,
  finishedAt: result.finishedAt,
  mode: result.mode,
  status: result.status,
  reason: result.reason?.code ?? null,
  crawlStatus: result.crawl?.status ?? null,
  missesCounted: result.crawl?.missesCounted ?? false,
  watches: (result.crawl?.watches ?? []).map((watch) => ({
    documentId: watch.watch.documentId,
    title: watch.watch.title,
    status: watch.status,
    reason: watch.reason?.code ?? null,
    listed: watch.counts.listed,
    costPricesRead: watch.counts.costPricesRead,
    new: watch.newItems.length,
    gone: watch.goneItems.length,
    errors: watch.errors.length,
  })),
  linkedProducts: result.apply.linkedProducts,
  ownStockProducts: result.apply.ownStockProducts ?? 0,
  ruleProducts: result.apply.ruleProducts ?? 0,
  multiSupplierProducts: result.apply.multiSupplierProducts ?? 0,
  changedProducts: result.apply.changedProducts,
  written: result.apply.written,
  priceChanges: result.apply.changes.filter((change) => change.field === "price").length,
  rulePriceChanges: result.apply.changes.filter((change) => change.field === "price" && change.reason === "price-rule").length,
  minMarginPriceChanges: result.apply.changes.filter((change) => change.field === "price" && change.reason === "min-margin").length,
  purchasePriceChanges: result.apply.changes.filter((change) => change.field === "purchasePrice").length,
  valveExemptProducts: result.apply.valveExemptProducts ?? 0,
  stockChanges: result.apply.changes.filter((change) => change.field === "numberOf").length,
  skippedChanges: result.apply.changes.filter((change) => change.status === "skipped").length,
  notAppliedChanges: result.apply.changes.filter((change) => change.status === "not-applied").length,
  warnings: result.apply.warnings.length,
  otherSupplierStale: result.apply.warnings.filter((warning) => warning.code === "other-supplier-stale").length,
  decidedByOtherSupplier: result.apply.changes.filter((change) =>
    change.sources?.length === 1 && change.sources[0].supplierDocumentId !== result.supplier.documentId
  ).length,
  notSeenItems: result.apply.excluded.filter((item) => item.reason === "not-seen-this-run").length,
  pageErrorItems: result.apply.excluded.filter((item) => item.reason === "page-error").length,
  pageNotReadItems: result.apply.excluded.filter((item) => item.reason === "page-not-read-this-run").length,
  blocked: result.apply.blocked?.code ?? null,
  refreshed: result.refresh ? result.refresh.ok === true : null,
});

const saveSummary = async (strapi, supplier, ownership, result) => {
  try {
    return await ownership.update({ lastRunSummary: compactSummary(result) });
  } catch (error) {
    strapi.log.error(`Supplier watch: the run summary of ${supplier.documentId} was not saved: ${errorMessage(error)}`);
  }
};

// `mode` can only lower the supplier's own mode to `report`.
const runSupplier = async ({
  strapi,
  supplier: supplierRef,
  mode: requestedMode = null,
  watchDocumentIds = null,
  scheduled = false,
  lockWith = null,
  now = () => new Date(),
  deps = {},
}) => {
  if (requestedMode !== null && !MODES.has(requestedMode)) throw new Error(`Unknown supplier watch mode "${requestedMode}"`);
  const documentId = typeof supplierRef === "string" ? supplierRef : supplierRef?.documentId;
  if (!documentId) throw new Error("runSupplier needs a supplier documentId");
  const refresh = deps.refresh ?? refreshChangedProducts;
  const startedAt = now();

  const supplier = await strapi.documents(SUPPLIER_UID).findOne({ documentId });
  const mode = supplier?.mode === "apply" && requestedMode !== "report" ? "apply" : "report";
  const skip = (code) => skippedRun({ supplier, documentId, mode, requestedMode, startedAt, now, code });
  if (!supplier) return skip("supplier-not-found");
  if (supplier.enabled !== true) return skip("supplier-disabled");

  const full = watchDocumentIds === null && mode === (supplier.mode === "apply" ? "apply" : "report");
  const outcome = await withSupplierLock({ strapi, supplier, startedAt, full, scheduled, lockWith }, async (ownership) => {
    const result = {
      supplier: supplierSummary(supplier, documentId),
      mode,
      requestedMode,
      status: "failed",
      reason: null,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      crawl: null,
      apply: emptyApply(maxChangeShareOf(supplier), minChangeFloorOf(supplier)),
      refresh: null,
    };
    try {
      const crawl = await crawlSupplier({
        strapi,
        supplier: documentId,
        watchDocumentIds,
        fetchText: deps.fetchText ?? null,
        sessionFetchText: deps.sessionFetchText ?? null,
        env: deps.env ?? null,
        adapter: deps.adapter ?? null,
        now,
        ownership,
        supplierRunAt: startedAt,
        ...(deps.crawlOptions ?? {}),
      });
      result.crawl = crawlPart(crawl);
      result.status = crawl.status;
      result.reason = result.crawl.reason;
      const { apply, refreshResult, applyError } = await evaluate({ strapi, supplier, ownership, mode, crawl, refresh, now });
      result.apply = apply;
      result.refresh = refreshResult;
      if (applyError) {
        result.status = "failed";
        result.reason = applyError;
      } else if (apply.blocked && (crawl.status === "ok" || crawl.status === "partial")) {
        result.status = "blocked";
        result.reason = { code: apply.blocked.code, message: apply.blocked.message };
      }
    } catch (error) {
      result.status = "failed";
      result.reason = { code: "unexpected-error", message: errorMessage(error) };
      strapi.log.error(`Supplier watch run of ${documentId} failed: ${result.reason.message}`);
    }
    result.finishedAt = now().toISOString();
    if (await saveSummary(strapi, supplier, ownership, result) === false) {
      const { code, message } = new RunLostError();
      result.status = "failed";
      result.reason = { code, message };
    }
    return result;
  });
  return outcome.locked ? outcome.value : skip(outcome.refusal);
};

const linkProblems = async (strapi) => {
  try {
    const problems = await pendingLinkProblems(strapi);
    if (problems.length === 0) return [];
    const names = await productNames(strapi, problems.map((problem) => problem.product));
    return problems.map((problem) => ({ ...problem, productName: names.get(problem.product)?.name ?? null }));
  } catch (error) {
    strapi.log.warn(`Supplier watch: the supplier link migration problems were not read: ${errorMessage(error)}`);
    return [];
  }
};

// The products the links migration could not link are named in the next report that reaches Telegram.
const runAndReport = async ({ strapi, supplier, mode = null, watchDocumentIds = null, scheduled = false, lockWith = null, deps = {} }) => {
  const result = await runSupplier({ strapi, supplier, mode, watchDocumentIds, scheduled, lockWith, deps });
  const problems = await linkProblems(strapi);
  if (problems.length > 0) result.linkMigrationProblems = problems;
  const telegram = await (deps.sendReport ?? sendRunReport)({ strapi, result });
  if (problems.length > 0 && telegram?.sent) {
    try {
      await clearLinkProblems(strapi, problems);
    } catch (error) {
      strapi.log.warn(`Supplier watch: the reported link migration problems were not cleared: ${errorMessage(error)}`);
    }
  }
  return { result, telegram };
};

module.exports = { MODES, compactSummary, runAndReport, runSupplier };
