"use strict";

const { getAdapter } = require("./adapters");
const { createHttpClient } = require("./http");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { ineligibilityReasons } = require("./rules");

const PRODUCT_UID = "api::product.product";
const GONE_AFTER_MISSES = 2;
const MIN_LISTING_SHARE = 0.5;
const MAX_LISTING_PAGES = 500;
const ID_CHUNK = 500;
const DATA_FIELDS = ["url", "name", "brand", "model", "price", "inStock", "options"];
const REEVALUATED_STATES = new Set(["new", "gone"]);

class WatchFailure extends Error {
  constructor(code, message, { url = null, status = null } = {}) {
    super(message);
    this.name = "WatchFailure";
    this.code = code;
    this.url = url;
    this.status = status;
  }
}

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const normalizeOptions = (options) =>
  (Array.isArray(options) ? options : [])
    .filter((option) => option && typeof option.name === "string")
    .map((option) => ({ name: option.name, id: option.id ?? null }));

const optionsKey = (options) =>
  JSON.stringify(
    normalizeOptions(options)
      .map(({ name, id }) => [name, id])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

const sameValue = (field, a, b) => {
  if (field === "price") {
    const [x, y] = [toNumber(a), toNumber(b)];
    return x === null || y === null ? x === y : Math.abs(x - y) < 0.005;
  }
  if (field === "options") return optionsKey(a) === optionsKey(b);
  return (a ?? null) === (b ?? null);
};

const toRecord = (row) => ({
  id: row.id,
  documentId: row.documentId,
  externalId: row.externalId,
  url: row.url ?? null,
  name: row.name ?? null,
  brand: row.brand ?? null,
  model: row.model ?? null,
  price: toNumber(row.price),
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: normalizeOptions(row.options),
  state: row.state ?? "new",
  missedRuns: Number(row.missedRuns) || 0,
  watchId: row.watch?.id ?? null,
  lastChange: row.lastChange ?? null,
});

const fieldsFromPage = (page, url) => ({
  externalId: String(page.externalId),
  url,
  name: page.name,
  brand: page.brand ?? null,
  model: page.model ?? null,
  price: toNumber(page.price),
  inStock: page.inStock,
  options: normalizeOptions(page.options),
});

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const emptyCounts = () => ({
  listed: 0,
  listingPages: 0,
  productPages: 0,
  productPageErrors: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  missed: 0,
  gone: 0,
});

const loadLinks = async (strapi, itemIds) => {
  const links = new Map();
  for (const ids of chunks(itemIds)) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["id", "documentId"],
      where: { supplierItem: { id: { $in: ids } } },
      populate: { supplierItem: { select: ["id"] } },
    });
    for (const row of rows) {
      const itemId = row.supplierItem?.id;
      if (itemId === undefined || itemId === null) continue;
      if (!links.has(itemId)) links.set(itemId, new Set());
      links.get(itemId).add(row.documentId);
    }
  }
  return links;
};

const walkListing = async (ctx, watch) => {
  let url;
  try {
    url = ctx.adapter.normalizeUrl(watch.listingUrl);
  } catch (error) {
    throw new WatchFailure("invalid-listing-url", error.message, { url: watch.listingUrl ?? null });
  }
  const visited = new Set();
  const cards = new Map();
  const brands = new Map();
  let pages = 0;
  while (url) {
    if (visited.has(url)) throw new WatchFailure("pagination-loop", `listing page ${url} was already visited`, { url });
    if (pages >= ctx.maxListingPages) {
      throw new WatchFailure("too-many-pages", `listing has more than ${ctx.maxListingPages} pages`, { url });
    }
    visited.add(url);
    let listing;
    try {
      const response = await ctx.fetchText(url);
      listing = ctx.adapter.parseListing(response.text, response.url ?? url);
    } catch (error) {
      throw new WatchFailure("listing-error", error.message, { url, status: error.status ?? null });
    }
    pages += 1;
    for (const card of listing.items) if (!cards.has(card.url)) cards.set(card.url, card);
    for (const brand of listing.brands ?? []) if (brand?.name && !brands.has(brand.name)) brands.set(brand.name, brand);
    url = listing.nextUrl;
  }
  return { cards: [...cards.values()], brands: [...brands.values()], pages };
};

const createCrawlContext = async ({ strapi, supplier, now, fetchText, adapter, minListingShare, maxListingPages }) => {
  const runAt = now();
  const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
    where: { supplier: { id: supplier.id } },
    populate: { watch: { select: ["id"] } },
    orderBy: { id: "asc" },
  });
  const items = rows.map(toRecord);
  const ctx = {
    strapi,
    supplier,
    adapter,
    fetchText,
    runAt,
    minListingShare,
    maxListingPages,
    items,
    byExternalId: new Map(),
    byUrl: new Map(),
    links: await loadLinks(strapi, items.map((item) => item.id)),
    seen: new Set(),
  };
  for (const item of items) index(ctx, item);
  return ctx;
};

const index = (ctx, item) => {
  if (item.externalId) ctx.byExternalId.set(item.externalId, item);
  if (item.url) ctx.byUrl.set(item.url, item);
};

const summarize = (ctx, item) => ({
  documentId: item.documentId,
  externalId: item.externalId,
  url: item.url,
  name: item.name,
  brand: item.brand,
  model: item.model,
  price: item.price,
  inStock: item.inStock,
  options: item.options,
  state: item.state,
  missedRuns: item.missedRuns,
  linkedProducts: [...(ctx.links.get(item.id) ?? [])],
});

const see = (ctx, run, item) => {
  ctx.seen.add(item.id);
  run.seenHere.add(item.id);
};

const isLinked = (ctx, item) => (ctx.links.get(item.id)?.size ?? 0) > 0;

const needsProductPage = (ctx, item, card) =>
  isLinked(ctx, item) ||
  item.state === "gone" ||
  item.price === null ||
  item.inStock === null ||
  card.name !== item.name ||
  card.inStock !== item.inStock ||
  (card.price !== null && card.price !== undefined && !sameValue("price", card.price, item.price));

const loadProductPage = async (ctx, url, brands) => {
  const response = await ctx.fetchText(url);
  return ctx.adapter.parseProduct(response.text, response.url ?? url, { brands });
};

const ruleContext = (ctx, run) => ({ watch: run.watch, settings: ctx.settings });

const nextStateFor = (ctx, run, item, candidate) => {
  if (isLinked(ctx, item)) {
    return { state: ["new", "ignored", "gone"].includes(item.state) ? "linked" : item.state, reasons: null };
  }
  const ruleIgnored = item.state === "ignored" && Array.isArray(item.lastChange?.ignoredReasons);
  if (!REEVALUATED_STATES.has(item.state) && !ruleIgnored) return { state: item.state, reasons: null };
  const reasons = ineligibilityReasons(candidate, ruleContext(ctx, run));
  return { state: reasons.length > 0 ? "ignored" : "new", reasons: reasons.length > 0 ? reasons : null };
};

const recordStateLists = (ctx, run, item, previousState, reasons) => {
  if (item.state === previousState) return;
  if (item.state === "new") run.newItems.push(summarize(ctx, item));
  if (item.state === "ignored") run.ignoredItems.push({ ...summarize(ctx, item), reasons: reasons ?? [] });
  if (previousState === "gone") run.returnedItems.push(summarize(ctx, item));
};

const createItem = async (ctx, run, page, card) => {
  const fields = fieldsFromPage(page, card.url);
  const reasons = ineligibilityReasons(fields, ruleContext(ctx, run));
  const state = reasons.length > 0 ? "ignored" : "new";
  const lastChange = {
    at: ctx.runAt.toISOString(),
    fields: {},
    state: { from: null, to: state },
    ...(reasons.length > 0 ? { ignoredReasons: reasons } : {}),
  };
  const created = await ctx.strapi.documents(SUPPLIER_ITEM_UID).create({
    data: {
      ...fields,
      supplier: ctx.supplier.documentId,
      watch: run.watch.documentId,
      state,
      firstSeenAt: ctx.runAt,
      lastSeenAt: ctx.runAt,
      missedRuns: 0,
      lastChange,
    },
  });
  const item = toRecord({ ...created, ...fields, state, missedRuns: 0, lastChange, watch: { id: run.watch.id } });
  ctx.items.push(item);
  index(ctx, item);
  see(ctx, run, item);
  run.touched.add(item.id);
  run.counts.created += 1;
  recordStateLists(ctx, run, item, null, lastChange.ignoredReasons);
};

const reasonsKey = (reasons) =>
  (Array.isArray(reasons) ? reasons : []).map((reason) => `${reason?.code}:${reason?.value ?? ""}`).join("|");
const sameReasons = (a, b) => reasonsKey(a) === reasonsKey(b);

const updateItem = async (ctx, run, item, card, page) => {
  const data = {};
  const fieldChanges = {};
  const next = page ? fieldsFromPage(page, card.url) : { url: card.url };
  if (page) {
    if (next.brand === null) next.brand = item.brand;
    if (next.model === null) next.model = item.model;
  }
  for (const field of DATA_FIELDS) {
    if (!Object.hasOwn(next, field) || sameValue(field, item[field], next[field])) continue;
    fieldChanges[field] = { from: item[field], to: next[field] };
    data[field] = next[field];
  }

  const candidate = { ...item, ...data };
  const previousState = item.state;
  const { state, reasons } = nextStateFor(ctx, run, item, candidate);
  const stateChanged = state !== previousState;
  const reasonsChanged = state === "ignored" && reasons !== null && !sameReasons(reasons, item.lastChange?.ignoredReasons);
  const hasFieldChanges = Object.keys(fieldChanges).length > 0;
  if (stateChanged) data.state = state;
  if (hasFieldChanges || stateChanged || reasonsChanged) {
    data.lastChange = {
      at: ctx.runAt.toISOString(),
      fields: fieldChanges,
      ...(stateChanged ? { state: { from: previousState, to: state } } : {}),
      ...(state === "ignored" && reasons ? { ignoredReasons: reasons } : {}),
    };
  }
  if (item.watchId === null || !ctx.enabledWatchIds.has(item.watchId)) data.watch = run.watch.documentId;

  if (Object.keys(data).length === 0) {
    run.counts.unchanged += 1;
  } else {
    await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({
      documentId: item.documentId,
      data: { ...data, lastSeenAt: ctx.runAt, missedRuns: 0 },
    });
    if (data.url && data.url !== item.url && ctx.byUrl.get(item.url) === item) ctx.byUrl.delete(item.url);
    for (const field of DATA_FIELDS) if (Object.hasOwn(data, field)) item[field] = data[field];
    if (data.watch) item.watchId = run.watch.id;
    if (data.lastChange) item.lastChange = data.lastChange;
    item.state = state;
    item.missedRuns = 0;
    index(ctx, item);
    run.touched.add(item.id);
    if (hasFieldChanges || stateChanged || reasonsChanged) run.counts.updated += 1;
    else run.counts.unchanged += 1;
  }
  if (hasFieldChanges) run.changedItems.push({ ...summarize(ctx, item), changes: fieldChanges });
  recordStateLists(ctx, run, item, previousState, reasons);
};

const processCard = async (ctx, run, card) => {
  let item = (card.externalId && ctx.byExternalId.get(card.externalId)) || ctx.byUrl.get(card.url) || null;
  if (item && ctx.seen.has(item.id)) return;

  let page = null;
  if (!item || needsProductPage(ctx, item, card)) {
    run.counts.productPages += 1;
    try {
      page = await loadProductPage(ctx, card.url, run.brands);
    } catch (error) {
      run.counts.productPageErrors += 1;
      run.errors.push({
        code: "product-page",
        url: card.url,
        externalId: item?.externalId ?? card.externalId ?? null,
        status: error.status ?? null,
        message: error.message,
      });
    }
  }
  if (page && (!item || item.externalId !== String(page.externalId))) {
    item = ctx.byExternalId.get(String(page.externalId)) ?? null;
    if (item && ctx.seen.has(item.id)) return;
  }
  if (!item) {
    if (page) await createItem(ctx, run, page, card);
    return;
  }
  see(ctx, run, item);
  await updateItem(ctx, run, item, card, page);
};

const markSeen = async (ctx, run) => {
  const ids = [...run.seenHere].filter((id) => !run.touched.has(id));
  for (const chunk of chunks(ids)) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({
      where: { id: { $in: chunk } },
      data: { lastSeenAt: ctx.runAt, missedRuns: 0 },
    });
  }
  for (const item of ctx.items) if (run.seenHere.has(item.id)) item.missedRuns = 0;
};

const failedRun = (run, failure) => ({
  ...run,
  status: "failed",
  reason: { code: failure.code, message: failure.message, url: failure.url, status: failure.status },
});

const crawlWatch = async (ctx, watch) => {
  const run = {
    watch,
    status: "ok",
    reason: null,
    brands: [],
    counts: emptyCounts(),
    newItems: [],
    changedItems: [],
    ignoredItems: [],
    returnedItems: [],
    missedItems: [],
    goneItems: [],
    linkedItems: [],
    errors: [],
    touched: new Set(),
    seenHere: new Set(),
  };
  let listing;
  try {
    listing = await walkListing(ctx, watch);
  } catch (error) {
    if (!(error instanceof WatchFailure)) throw error;
    return failedRun(run, error);
  }
  run.counts.listed = listing.cards.length;
  run.counts.listingPages = listing.pages;
  run.brands = listing.brands;

  const previous = ctx.previousCounts.get(watch.id) ?? 0;
  if (previous > 0 && listing.cards.length < previous * ctx.minListingShare) {
    return failedRun(
      run,
      new WatchFailure(
        "listing-shrank",
        `listing has ${listing.cards.length} items, the previous successful run saw ${previous}`,
        { url: watch.listingUrl }
      )
    );
  }

  for (const card of listing.cards) await processCard(ctx, run, card);
  await markSeen(ctx, run);
  for (const item of ctx.items) {
    if (run.seenHere.has(item.id) && isLinked(ctx, item)) run.linkedItems.push(summarize(ctx, item));
  }
  return run;
};

const recordMisses = async (ctx, run) => {
  for (const item of ctx.items) {
    if (item.watchId !== run.watch.id || item.state === "gone" || ctx.seen.has(item.id)) continue;
    const missedRuns = item.missedRuns + 1;
    if (missedRuns >= GONE_AFTER_MISSES) {
      const lastChange = { at: ctx.runAt.toISOString(), fields: {}, state: { from: item.state, to: "gone" } };
      await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({
        documentId: item.documentId,
        data: { state: "gone", missedRuns, lastChange },
      });
      Object.assign(item, { state: "gone", missedRuns, lastChange });
      run.counts.gone += 1;
      run.goneItems.push(summarize(ctx, item));
    } else {
      await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { missedRuns } });
      item.missedRuns = missedRuns;
      run.counts.missed += 1;
      run.missedItems.push(summarize(ctx, item));
    }
  }
};

const publicRun = ({ watch, brands, touched, seenHere, ...run }) => ({
  watch: { documentId: watch.documentId, title: watch.title ?? null, listingUrl: watch.listingUrl ?? null },
  ...run,
});

const runStatus = (runs) => {
  const failed = runs.filter((run) => run.status === "failed").length;
  if (failed === 0) return "ok";
  return failed === runs.length ? "failed" : "partial";
};

const findSupplier = async (strapi, supplier) => {
  const documentId = typeof supplier === "string" ? supplier : supplier?.documentId;
  if (!documentId) throw new Error("crawlSupplier needs a supplier documentId");
  const found = await strapi.documents(SUPPLIER_UID).findOne({ documentId });
  if (!found) throw new Error(`supplier ${documentId} not found`);
  return found;
};

/**
 * Walks every enabled watch of a supplier (or only `watchDocumentIds`) and records what the supplier
 * lists in `supplier-item`. Changes nothing in our products; the result describes what happened.
 */
const crawlSupplier = async ({
  strapi,
  supplier: supplierRef,
  watchDocumentIds = null,
  fetchText = null,
  adapter = null,
  now = () => new Date(),
  minListingShare = MIN_LISTING_SHARE,
  maxListingPages = MAX_LISTING_PAGES,
}) => {
  const supplier = await findSupplier(strapi, supplierRef);
  const delayMs = Number.isInteger(supplier.requestDelayMs) ? { delayMs: supplier.requestDelayMs } : {};
  const fetcher = fetchText ?? createHttpClient(delayMs).fetchText;
  const ctx = await createCrawlContext({
    strapi,
    supplier,
    now,
    fetchText: fetcher,
    adapter: adapter ?? getAdapter(supplier.adapter),
    minListingShare,
    maxListingPages,
  });
  ctx.settings = (await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()) ?? {};

  const allWatches = await strapi.documents(SUPPLIER_WATCH_UID).findMany({
    filters: { supplier: { documentId: supplier.documentId } },
    sort: "id:asc",
  });
  const enabled = allWatches.filter((watch) => watch.enabled !== false);
  ctx.enabledWatchIds = new Set(enabled.map((watch) => watch.id));
  const watches = watchDocumentIds
    ? enabled.filter((watch) => watchDocumentIds.includes(watch.documentId))
    : enabled;

  ctx.previousCounts = new Map();
  for (const item of ctx.items) {
    if (item.watchId === null || item.state === "gone" || item.missedRuns !== 0) continue;
    ctx.previousCounts.set(item.watchId, (ctx.previousCounts.get(item.watchId) ?? 0) + 1);
  }

  const runs = [];
  for (const watch of watches) runs.push(await crawlWatch(ctx, watch));
  for (const run of runs) if (run.status === "ok") await recordMisses(ctx, run);

  return {
    supplier: { documentId: supplier.documentId, name: supplier.name ?? null, adapter: supplier.adapter ?? null },
    startedAt: ctx.runAt.toISOString(),
    finishedAt: now().toISOString(),
    status: runStatus(runs),
    watches: runs.map(publicRun),
  };
};

module.exports = { GONE_AFTER_MISSES, MIN_LISTING_SHARE, WatchFailure, crawlSupplier };
