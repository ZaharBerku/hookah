"use strict";

const { STATUS } = require("../order-telegram/texts");
const { allocate } = require("./allocate");
const { loadCatalog } = require("./catalog");
const { buildDealerBlocks, codeLine } = require("./format");
const { packingFees } = require("./money");
const { SOURCE, WARNING, resolveOffers } = require("./offers");
const { DISPOSITION, ORDER_REASON, SelectionError, loadOrders } = require("./orders");
const { changedOrders, markChanged, readSnapshot } = require("./snapshot");

const MAX_ID = 2147483647;
const MAX_UNITS = BigInt(Number.MAX_SAFE_INTEGER);
const REQUEST_KEYS = ["orderId", "confirmedToday", "confirmedUndated", "cursor", "packingUah"];
const SELECTORS = ["orderId", "confirmedToday", "confirmedUndated"];
const FEE_SOURCES = [SOURCE.own, SOURCE.storm, SOURCE.kalyanchik];
const SKU_STATUSES = ["verified", "missing", "review"];
const IDENTITY_KEYS = ["odId", "compositeId"];
const GOODS_SUMS = ["revenueKop", "purchaseKop", "costKop", "marginKop", "marginPercent"];
const PLAN_SUMS = [...GOODS_SUMS, "packingKop", "afterPackingKop"];

const NOTICE = { manualUntracked: "manual-purchases-untracked", undated: "undated-confirmations" };
const ORDER_NOTICE = { compositionMayChange: "composition-may-change", compositionPending: "composition-pending" };
const OFFER_NOTICE = {
  colorSkuMissing: "color-sku-missing",
  colorSkuReview: "color-sku-review",
  sitePrice: "site-price-reference",
};
const REFERENCE_KIND = { sitePrice: "site-price", previousPrice: "previous-price" };
const REVIEW_LINE = "order-review";
// Said of one offer, so they are shown at the offer they belong to and not at the row.
const OFFER_WARNINGS = new Set([WARNING.link, WARNING.stormSku]);

class RequestError extends Error {
  constructor(code) {
    super(`Invalid procurement request: ${code}`);
    this.name = "RequestError";
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isId = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_ID;

const readRequest = (args) => {
  if (!isRecord(args) || Object.keys(args).some((key) => !REQUEST_KEYS.includes(key))) throw new RequestError("request");
  const chosen = SELECTORS.filter((key) => args[key] !== undefined);
  if (chosen.length !== 1) throw new RequestError("selection");
  const [mode] = chosen;
  if (mode === "orderId" ? !isId(args.orderId) : args[mode] !== true) throw new RequestError("selection");
  if (args.cursor !== undefined && (mode === "orderId" || !isRecord(args.cursor))) throw new RequestError("cursor");
  const packingUah = args.packingUah;
  if (packingUah !== undefined) {
    if (mode === "confirmedUndated" || !isRecord(packingUah)) throw new RequestError("packing");
    for (const [source, amount] of Object.entries(packingUah)) {
      const valid = FEE_SOURCES.includes(source) && typeof amount === "number" && Number.isFinite(amount) && amount >= 0;
      if (!valid) throw new RequestError("packing");
    }
  }
  const selection = { [mode]: args[mode], ...(args.cursor === undefined ? {} : { cursor: args.cursor }) };
  return { mode, selection, packingUah: packingUah ?? {} };
};

const feesOf = (strapi, packingUah) => {
  try {
    return packingFees(strapi, packingUah);
  } catch (error) {
    if (error instanceof RangeError) throw new RequestError("packing");
    throw error;
  }
};

const isDraft = (order) => order.disposition === DISPOSITION.draft;

// One snapshot for the page: its orders and the catalogue of every line a draft is made for.
const readPage = async (strapi, selection, now) => {
  try {
    return await readSnapshot(strapi, async (trx) => {
      const page = await loadOrders(strapi, trx, selection, now);
      const lines = page.orders.filter(isDraft).flatMap((order) => order.lines);
      return { page, catalog: await loadCatalog(strapi, trx, lines) };
    });
  } catch (error) {
    if (error instanceof SelectionError) throw new RequestError(error.code);
    throw error;
  }
};

// Units are summed exactly from the lines: a sum the numbers cannot carry is never shown rounded.
const unitsFit = (lines) => lines.reduce((units, line) => units + BigInt(line.quantity), 0n) <= MAX_UNITS;

const unreadable = (order) => ({
  order: { ...order, disposition: DISPOSITION.review, reason: ORDER_REASON.linesInvalid, lines: [] },
});

const draftOf = (order, catalog, fees, now) => {
  const resolved = resolveOffers(order, catalog, now);
  if (!resolved.groups.every((group) => unitsFit(group.lines))) return unreadable(order);
  const plans = allocate({ ...resolved, buyerPackingKop: order.buyerPackingKop }, fees);
  const lines = new Map(order.lines.map((line) => [line.position, line]));
  const demandFits = (plan) =>
    !plan || plan.lists.every((list) => list.demand.every((entry) => unitsFit(entry.positions.map((position) => lines.get(position)))));
  if (!demandFits(plans.primary) || !demandFits(plans.alternative)) return unreadable(order);
  return { order, resolved, plans };
};

// Everything below copies named fields only: an identifier, a stored check or a field added later never passes.
const CODE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const BREAKS = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

const codeOf = (value) => (typeof value === "string" && CODE.test(value) ? value : null);
const codesOf = (values) => (Array.isArray(values) ? values.map(codeOf).filter((code) => code !== null) : []);
const textOf = (value) => (typeof value === "string" ? value.replace(BREAKS, " ").trim() || null : null);
const kopOf = (value) => (Number.isSafeInteger(value) ? value : null);
const countOf = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const percentOf = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const timeOf = (value) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const idOf = (value) => (isId(value) ? value : null);
const positionsOf = (values) => (Array.isArray(values) ? values.filter((position) => Number.isSafeInteger(position)) : []);
const statusOf = (value) => (Object.values(STATUS).includes(value) ? value : null);
const skuStatusOf = (value) => (SKU_STATUSES.includes(value) ? value : null);

const productOf = (catalog, documentId) => {
  const rows = catalog.rows.get(documentId);
  if (!rows) return null;
  let best = null;
  for (const row of rows) {
    const rank = (row.locale === "uk" ? 2 : 0) + (row.publishedAt ? 1 : 0);
    if (!best || rank > best.rank) best = { rank, name: row.name };
  }
  return { name: textOf(best.name), internalSku: idOf(rows.map((row) => row.odId).find(isId)) };
};

const cardView = (offer) => ({
  source: codeOf(offer.source),
  model: codeLine(offer.model),
  option: textOf(offer.option),
  colorSku: skuStatusOf(offer.skuStatus) === "verified" ? codeLine(offer.colorSku) : null,
  skuStatus: skuStatusOf(offer.skuStatus),
  url: textOf(offer.url),
  checkedAt: timeOf(offer.checkedAt),
  priceCheckedAt: timeOf(offer.priceCheckedAt),
  tableCheckedAt: timeOf(offer.tableCheckedAt),
  priceScope: codeOf(offer.priceScope),
});

const cardNotices = (card, dealer) => [
  ...(dealer && card.url === null ? [WARNING.link] : []),
  ...(card.source === SOURCE.storm && card.model === null ? [WARNING.stormSku] : []),
  ...(card.source === SOURCE.kalyanchik && card.option !== null && card.skuStatus === "missing" ? [OFFER_NOTICE.colorSkuMissing] : []),
  ...(card.source === SOURCE.kalyanchik && card.option !== null && card.skuStatus === "review" ? [OFFER_NOTICE.colorSkuReview] : []),
];

// A price that is not ours to pay is only shown beside the offer: the site price of a kept-cost brand,
// or the price stored before a check that confirmed none.
const referencePrice = (offer) => {
  if (offer.keepCost === true && kopOf(offer.currentCostKop) !== null) {
    return { referencePriceKop: offer.currentCostKop, referenceKind: REFERENCE_KIND.sitePrice };
  }
  if (kopOf(offer.previousCostKop) !== null) {
    return { referencePriceKop: offer.previousCostKop, referenceKind: REFERENCE_KIND.previousPrice };
  }
  return { referencePriceKop: null, referenceKind: null };
};

const offerView = (offer) => {
  if (!offer) return null;
  const card = cardView(offer);
  const reference = referencePrice(offer);
  return {
    ...card,
    unitCostKop: kopOf(offer.unitCostKop),
    costKop: kopOf(offer.costKop),
    purchaseKop: kopOf(offer.purchaseKop),
    quality: codeOf(offer.quality),
    reason: codeOf(offer.reason),
    keepCost: offer.keepCost === true,
    ...reference,
    warnings: [
      ...cardNotices(card, card.source !== SOURCE.own),
      ...(reference.referenceKind === REFERENCE_KIND.sitePrice ? [OFFER_NOTICE.sitePrice] : []),
    ],
  };
};

const namedBy = (entry, catalog) => ({
  product: typeof entry.productKey === "string" ? productOf(catalog, entry.productKey) : null,
  matchedBy: Array.isArray(entry.matchedBy) ? entry.matchedBy.filter((key) => IDENTITY_KEYS.includes(key)) : null,
});

const referenceView = (offer, catalog) => {
  const card = cardView(offer);
  return {
    ...card,
    priceKop: kopOf(offer.currentCostKop),
    previousPriceKop: kopOf(offer.previousCostKop),
    keepCost: offer.keepCost === true,
    reason: codeOf(offer.reason),
    warnings: [...new Set([...codesOf(offer.warnings), ...cardNotices(card, true)])],
    ...namedBy(offer, catalog),
  };
};

const candidateView = (candidate) => ({
  source: codeOf(candidate.source),
  option: textOf(candidate.option),
  url: textOf(candidate.url),
  reason: codeOf(candidate.reason),
  detail: codeOf(candidate.detail),
  warnings: codesOf(candidate.warnings),
});

const detailView = (detail) => ({
  quality: codeOf(detail?.quality),
  knownKop: kopOf(detail?.knownKop),
  missing: (Array.isArray(detail?.missing) ? detail.missing : []).map((entry) => ({
    source: codeOf(entry.source),
    positions: positionsOf(entry.positions),
    reason: codeOf(entry.reason),
  })),
});

const sumsView = (totals, names) => ({
  revenueKop: kopOf(totals.revenueKop),
  purchaseKop: kopOf(totals.purchaseKop),
  costKop: kopOf(totals.costKop),
  marginKop: kopOf(totals.marginKop),
  marginPercent: percentOf(totals.marginPercent),
  details: Object.fromEntries(names.map((name) => [name, detailView(totals.details?.[name])])),
});

const lineIdentity = (context, position, key) =>
  idOf(context.lines.get(position)?.odId) ?? productOf(context.catalog, key)?.internalSku ?? null;

const rowView = (row, context) => {
  const group = context.groups.get(row.key);
  return {
    name: textOf(row.name),
    quantity: row.quantity,
    revenueKop: kopOf(row.revenueKop),
    marginKop: kopOf(row.marginKop),
    marginPercent: percentOf(row.marginPercent),
    lines: row.lines.map((line) => ({
      position: line.position,
      internalSku: lineIdentity(context, line.position, row.key),
      quantity: line.quantity,
      revenueKop: kopOf(line.revenueKop),
      costKop: kopOf(line.costKop),
      marginKop: kopOf(line.marginKop),
      marginPercent: percentOf(line.marginPercent),
    })),
    offer: offerView(row.offer),
    backupOffer: offerView(row.backupOffer),
    referenceOffers: (row.referenceOffers ?? []).map((offer) => referenceView(offer, context.catalog)),
    rejected: (group?.rejected ?? []).map((candidate) => ({ positions: positionsOf(candidate.positions), ...candidateView(candidate) })),
    warnings: codesOf(group?.warnings).filter((code) => !OFFER_WARNINGS.has(code)),
    stock: group?.stock ? { reserved: group.stock.reserved === true, available: countOf(group.stock.available) } : null,
  };
};

const listView = (list, context) => ({
  source: codeOf(list.source),
  packing: { amountKop: kopOf(list.packing.amountKop), origin: codeOf(list.packing.origin) },
  totals: sumsView(list.totals, GOODS_SUMS),
  rows: list.rows.map((row) => rowView(row, context)),
  demand: list.demand.map((entry) => ({
    model: codeLine(entry.model),
    option: textOf(entry.option),
    colorSku: codeLine(entry.colorSku),
    quantity: entry.quantity,
    positions: positionsOf(entry.positions),
    warnings: codesOf(entry.warnings),
  })),
});

const planView = (plan, context) => {
  if (!plan) return null;
  const view = {
    dispatches: plan.dispatches,
    partial: plan.partial === true,
    warnings: codesOf(plan.warnings),
    totals: {
      ...sumsView(plan.totals, PLAN_SUMS),
      packingKop: kopOf(plan.totals.packingKop),
      afterPackingKop: kopOf(plan.totals.afterPackingKop),
      uncoveredRevenueKop: kopOf(plan.totals.uncoveredRevenueKop),
    },
    lists: plan.lists.map((list) => listView(list, context)),
  };
  return { ...view, dealerBlocks: buildDealerBlocks(view) };
};

const comparisonView = (comparison) =>
  comparison && {
    basis: codeOf(comparison.basis),
    goodsDeltaKop: kopOf(comparison.goodsDeltaKop),
    packingDeltaKop: kopOf(comparison.packingDeltaKop),
    savingsKop: kopOf(comparison.savingsKop),
    extraDispatches: comparison.extraDispatches,
    quality: codeOf(comparison.quality),
    reasons: codesOf(comparison.reasons),
  };

const manualView = (line, context) => ({
  position: line.position,
  internalSku: lineIdentity(context, line.position, line.key),
  name: textOf(line.name),
  quantity: line.quantity,
  revenueKop: kopOf(line.revenueKop),
  reason: codeOf(line.reason),
  until: timeOf(line.until),
  candidates: line.candidates.map((candidate) => ({ ...candidateView(candidate), ...namedBy(candidate, context.catalog) })),
  referenceOffers: line.referenceOffers.map((offer) => referenceView(offer, context.catalog)),
});

// An order under review shows what it holds for a manual check: no price, source or sum.
const reviewLine = (line) => ({
  position: line.position,
  internalSku: idOf(line.odId),
  name: textOf(line.name),
  quantity: line.quantity,
  revenueKop: null,
  reason: REVIEW_LINE,
  until: null,
  candidates: [],
  referenceOffers: [],
});

const orderView = ({ order, resolved, plans }, catalog) => {
  const view = {
    orderId: order.orderId,
    status: statusOf(order.status),
    statusChangedAt: timeOf(order.statusChangedAt),
    disposition: codeOf(order.disposition),
    reason: codeOf(order.reason),
  };
  if (!isDraft(order) || !resolved) {
    const manual = order.disposition === DISPOSITION.review ? order.lines.map(reviewLine) : [];
    return { ...view, buyerPackingKop: null, manual, primary: null, alternative: null, comparison: null, warnings: [] };
  }
  const context = {
    catalog,
    lines: new Map(order.lines.map((line) => [line.position, line])),
    groups: new Map(resolved.groups.map((group) => [group.key, group])),
  };
  return {
    ...view,
    buyerPackingKop: countOf(order.buyerPackingKop),
    manual: resolved.manual.map((line) => manualView(line, context)),
    primary: planView(plans.primary, context),
    alternative: planView(plans.alternative, context),
    comparison: comparisonView(plans.comparison),
    warnings: order.compositionPending
      ? [ORDER_NOTICE.compositionPending]
      : order.reason === ORDER_REASON.processing ? [ORDER_NOTICE.compositionMayChange] : [],
  };
};

const cursorView = (cursor) => {
  if (!cursor) return null;
  return cursor.kind === "today"
    ? { kind: "today", day: cursor.day, afterConfirmedAt: cursor.afterConfirmedAt, afterId: cursor.afterId }
    : { kind: "undated", afterId: cursor.afterId };
};

// The day list always says that purchases made by hand are not tracked, with or without a draft on the page.
const noticesOf = (mode, orders, undatedCount) => [
  ...(mode === "confirmedToday" || orders.some((order) => order.disposition === DISPOSITION.draft) ? [NOTICE.manualUntracked] : []),
  ...(mode === "confirmedToday" && undatedCount > 0 ? [NOTICE.undated] : []),
];

// `args` is the request as it came: one that is not understood throws `RequestError` before any order is read.
const prepareSupplierOrder = async (strapi, args, now) => {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("A valid calculation time is required");
  const { mode, selection, packingUah } = readRequest(args);
  const fees = mode === "confirmedUndated" ? null : feesOf(strapi, packingUah);
  const { page, catalog } = await readPage(strapi, selection, now);
  const drafts = new Map(page.orders.filter(isDraft).map((order) => [order, draftOf(order, catalog, fees, now)]));
  // An order that changed while the snapshot was open keeps nothing that was prepared from it.
  const changed = await changedOrders(strapi, page.orders);
  const orders = page.orders.map((order) =>
    orderView(changed.has(order.orderId) ? { order: markChanged(order) } : drafts.get(order) ?? { order }, catalog)
  );
  return {
    ok: true,
    calculatedAt: now.toISOString(),
    orders,
    undatedCount: page.undatedCount,
    undated: page.undated.map((entry) => ({ orderId: entry.orderId, status: statusOf(entry.status), reason: codeOf(entry.reason) })),
    nextCursor: cursorView(page.nextCursor),
    warnings: noticesOf(mode, orders, page.undatedCount),
  };
};

module.exports = { RequestError, prepareSupplierOrder };
