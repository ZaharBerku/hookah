"use strict";

const { getAdapter } = require("./adapters");
const { createHttpClient } = require("./http");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { findBannedCategory, ineligibilityReasons, toList } = require("./rules");

const PRODUCT_UID = "api::product.product";
const GONE_AFTER_MISSES = 2;
const MIN_LISTING_SHARE = 0.5;
const MAX_LISTING_PAGES = 500;
const STALE_RUN_MS = 6 * 60 * 60 * 1000;
const ID_CHUNK = 500;
const DATA_FIELDS = ["url", "name", "brand", "model", "price", "inStock", "options"];
const KEPT_WHEN_MISSING = ["brand", "model", "price"];
const RESTORABLE_STATES = new Set(["new", "linked", "drafted", "ignored"]);
const FINISHED_STATUSES = new Set(["ok", "partial", "failed", "blocked", "skipped"]);

const runningSuppliers = new Set();

class WatchFailure extends Error {
  constructor(code, message, { url = null, status = null } = {}) {
    super(message);
    this.name = "WatchFailure";
    this.code = code;
    this.url = url;
    this.status = status;
  }
}

const withoutCredentials = (raw) => {
  if (raw === null || raw === undefined) return null;
  try {
    const url = new URL(String(raw).trim());
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return String(raw).replace(/\/\/[^/?#\s]*@/, "//");
  }
};

const scrubCredentials = (text) => String(text).replace(/\/\/[^/?#\s@]*@/g, "//");

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const positivePrice = (value) => {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
};

const normalizeOptions = (options) =>
  (Array.isArray(options) ? options : [])
    .filter((option) => option && typeof option.name === "string")
    .map((option) => ({ name: option.name, id: option.id ?? null }));

const optionsKey = (options) =>
  JSON.stringify(
    normalizeOptions(options)
      .map(({ name, id }) => [name.normalize("NFC"), id])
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
  price: positivePrice(row.price),
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: normalizeOptions(row.options),
  state: row.state ?? "new",
  stateBeforeGone: row.stateBeforeGone ?? null,
  missedRuns: Number(row.missedRuns) || 0,
  watchId: row.watch?.id ?? null,
  watchDocumentId: row.watch?.documentId ?? null,
  lastChange: row.lastChange ?? null,
  reportedNewAt: row.reportedNewAt ?? null,
  lastPageError: row.lastPageError ?? null,
});

const fieldsFromPage = (page, url) => ({
  externalId: String(page.externalId),
  url,
  name: page.name,
  brand: page.brand ?? null,
  model: page.model ?? null,
  price: positivePrice(page.price),
  inStock: page.inStock,
  options: normalizeOptions(page.options),
});

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const errorDetails = (error) => ({ status: error?.status ?? null, message: scrubCredentials(error?.message ?? error) });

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
  writeErrors: 0,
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

const walkListing = async (ctx, rawUrl) => {
  let url;
  try {
    url = ctx.adapter.normalizeUrl(rawUrl);
  } catch (error) {
    throw new WatchFailure("invalid-listing-url", error.message, { url: withoutCredentials(rawUrl) });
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

const index = (ctx, item) => {
  if (item.externalId) ctx.byExternalId.set(item.externalId, item);
  if (item.url) ctx.byUrl.set(item.url, item);
};

const createCrawlContext = async ({ strapi, supplier, runAt, fetchText, adapter, minListingShare, maxListingPages, allWatches, enabled }) => {
  const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
    where: { supplier: { id: supplier.id } },
    populate: { watch: { select: ["id", "documentId"] } },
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
    settings: (await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()) ?? {},
    watchesById: new Map(allWatches.map((watch) => [watch.id, watch])),
    enabledWatchIds: new Set(enabled.map((watch) => watch.id)),
    runsByWatchId: new Map(),
    byExternalId: new Map(),
    byUrl: new Map(),
    links: await loadLinks(strapi, items.map((item) => item.id)),
    banned: { urls: new Map(), externalIds: new Map() },
    bannedListings: [],
    observations: [],
    obsByUrl: new Map(),
    obsByExternalId: new Map(),
    obsByItemId: new Map(),
    seen: new Set(),
    written: new Set(),
  };
  for (const item of items) index(ctx, item);
  return ctx;
};

const isLinked = (ctx, item) => (ctx.links.get(item.id)?.size ?? 0) > 0;

const isRuleIgnored = (item) => item.state === "ignored" && Array.isArray(item.lastChange?.ignoredReasons);

const summarize = (ctx, item, previousState = item.state) => ({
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
  previousState,
  missedRuns: item.missedRuns,
  watchDocumentId: item.watchDocumentId,
  linkedProducts: [...(ctx.links.get(item.id) ?? [])],
});

const failRun = (run, error) => {
  run.status = "failed";
  run.reason =
    error instanceof WatchFailure
      ? { code: error.code, message: scrubCredentials(error.message), url: withoutCredentials(error.url), status: error.status }
      : { code: "unexpected-error", message: scrubCredentials(error?.message ?? error), url: null, status: null };
};

const newRun = (watch) => ({
  watch,
  status: "ok",
  reason: null,
  brands: [],
  cards: [],
  counts: emptyCounts(),
  newItems: [],
  changedItems: [],
  ignoredItems: [],
  returnedItems: [],
  missedItems: [],
  goneItems: [],
  linkedItems: [],
  errors: [],
});

const walkWatch = async (ctx, run) => {
  try {
    const listing = await walkListing(ctx, run.watch.listingUrl);
    run.cards = listing.cards;
    run.brands = listing.brands;
    run.counts.listed = listing.cards.length;
    run.counts.listingPages = listing.pages;
    const previous = Number(run.watch.lastListedCount) || 0;
    if (previous > 0 && listing.cards.length < previous * ctx.minListingShare) {
      throw new WatchFailure(
        "listing-shrank",
        `listing has ${listing.cards.length} items, the previous successful run saw ${previous}`,
        { url: run.watch.listingUrl }
      );
    }
  } catch (error) {
    failRun(run, error);
  }
};

const bannedListingsUnder = (ctx, runs) => {
  const listings = new Map();
  for (const banned of toList(ctx.settings.bannedCategoryUrls)) {
    let url;
    try {
      url = ctx.adapter.normalizeUrl(banned);
    } catch {
      continue;
    }
    for (const run of runs) {
      if (run.status !== "ok") continue;
      const listingUrl = run.watch.listingUrl;
      if (!findBannedCategory(url, [listingUrl]) || findBannedCategory(listingUrl, [url])) continue;
      const entry = listings.get(url) ?? { url, value: banned, runs: [] };
      entry.runs.push(run);
      listings.set(url, entry);
    }
  }
  return [...listings.values()];
};

const walkBannedListings = async (ctx, runs) => {
  for (const entry of bannedListingsUnder(ctx, runs)) {
    const active = entry.runs.filter((run) => run.status === "ok");
    if (active.length === 0) continue;
    try {
      const listing = await walkListing(ctx, entry.url);
      for (const card of listing.cards) {
        ctx.banned.urls.set(card.url, entry.value);
        if (card.externalId) ctx.banned.externalIds.set(String(card.externalId), entry.value);
      }
      ctx.bannedListings.push({ url: entry.url, status: "ok", pages: listing.pages, listed: listing.cards.length, reason: null });
    } catch (error) {
      const failure = new WatchFailure(
        "banned-listing-error",
        `banned category ${entry.url} could not be read: ${scrubCredentials(error.message)}`,
        { url: error.url ?? entry.url, status: error.status ?? null }
      );
      for (const run of active) failRun(run, failure);
      ctx.bannedListings.push({ url: entry.url, status: "failed", pages: 0, listed: 0, reason: { code: error.code ?? null, ...errorDetails(error) } });
    }
  }
};

const needsProductPage = (ctx, item, card) => {
  const cardPrice = positivePrice(card.price);
  return (
    isLinked(ctx, item) ||
    item.state === "gone" ||
    item.price === null ||
    item.inStock === null ||
    card.name !== item.name ||
    card.inStock !== item.inStock ||
    (cardPrice !== null && !sameValue("price", cardPrice, item.price))
  );
};

const loadProductPage = async (ctx, url, brands) => {
  const response = await ctx.fetchText(url);
  return ctx.adapter.parseProduct(response.text, response.url ?? url, { brands });
};

const addLister = (ctx, obs, run, url) => {
  if (!obs.listers.includes(run)) obs.listers.push(run);
  if (url) ctx.obsByUrl.set(url, obs);
};

const observeCard = async (ctx, run, card) => {
  const listed = ctx.obsByUrl.get(card.url) ?? (card.externalId ? ctx.obsByExternalId.get(String(card.externalId)) : undefined);
  if (listed) return addLister(ctx, listed, run, card.url);

  let item = (card.externalId && ctx.byExternalId.get(String(card.externalId))) || ctx.byUrl.get(card.url) || null;
  if (item && ctx.obsByItemId.has(item.id)) return addLister(ctx, ctx.obsByItemId.get(item.id), run, card.url);

  let page = null;
  let pageError = null;
  if (!item || needsProductPage(ctx, item, card)) {
    run.counts.productPages += 1;
    try {
      page = await loadProductPage(ctx, card.url, run.brands);
    } catch (error) {
      run.counts.productPageErrors += 1;
      pageError = { at: ctx.runAt.toISOString(), url: card.url, ...errorDetails(error) };
      run.errors.push({
        code: "product-page",
        url: card.url,
        externalId: item?.externalId ?? card.externalId ?? null,
        itemState: item?.state ?? null,
        ...errorDetails(error),
      });
    }
  }
  if (page) {
    const externalId = String(page.externalId);
    if (!item || item.externalId !== externalId) {
      const same = ctx.obsByExternalId.get(externalId);
      if (same) return addLister(ctx, same, run, card.url);
      item = ctx.byExternalId.get(externalId) ?? null;
      if (item && ctx.obsByItemId.has(item.id)) return addLister(ctx, ctx.obsByItemId.get(item.id), run, card.url);
    }
  }
  if (!item && !page) return;

  const obs = { item, card, page, pageError, externalId: item?.externalId ?? String(page.externalId), listers: [run] };
  ctx.observations.push(obs);
  ctx.obsByUrl.set(card.url, obs);
  ctx.obsByExternalId.set(obs.externalId, obs);
  if (item) ctx.obsByItemId.set(item.id, obs);
};

const observeWatch = async (ctx, run) => {
  try {
    for (const card of run.cards) {
      try {
        await observeCard(ctx, run, card);
      } catch (error) {
        run.errors.push({ code: "card", url: card.url, externalId: card.externalId ?? null, itemState: null, ...errorDetails(error) });
      }
    }
  } catch (error) {
    failRun(run, error);
  }
};

const settleOwner = (ctx, item, listers) => {
  const first = listers[0].watch;
  if (!item || item.watchId === null || !ctx.enabledWatchIds.has(item.watchId)) return first;
  if (listers.some((run) => run.watch.id === item.watchId)) return ctx.watchesById.get(item.watchId);
  const ownerRun = ctx.runsByWatchId.get(item.watchId);
  return ownerRun?.status === "ok" ? first : ctx.watchesById.get(item.watchId);
};

const bannedCategoryOf = (ctx, obs) => {
  const { urls, externalIds } = ctx.banned;
  for (const url of [obs.card.url, obs.item?.url, obs.page?.url]) if (url && urls.has(url)) return urls.get(url);
  for (const id of [obs.card.externalId, obs.item?.externalId, obs.page?.externalId]) {
    if (id !== null && id !== undefined && externalIds.has(String(id))) return externalIds.get(String(id));
  }
  return null;
};

const reasonsFor = (ctx, candidate, owner, obs) => {
  const reasons = ineligibilityReasons(candidate, { watch: owner, settings: ctx.settings });
  const banned = bannedCategoryOf(ctx, obs);
  if (banned && !reasons.some((reason) => reason.code === "banned-category")) reasons.push({ code: "banned-category", value: banned });
  return reasons;
};

const nextStateFor = (ctx, owner, obs, state, candidate) => {
  const { item } = obs;
  if (isLinked(ctx, item)) return { state: state === "drafted" ? "drafted" : "linked", reasons: null };
  if (state === "drafted") return { state, reasons: null };
  if (state === "ignored" && !isRuleIgnored(item)) return { state, reasons: null };
  const reasons = reasonsFor(ctx, candidate, owner, obs);
  return reasons.length > 0 ? { state: "ignored", reasons } : { state: "new", reasons: null };
};

const restoredState = (item) => (RESTORABLE_STATES.has(item.stateBeforeGone) ? item.stateBeforeGone : "new");

const reasonsKey = (reasons) =>
  (Array.isArray(reasons) ? reasons : []).map((reason) => `${reason?.code}:${reason?.value ?? ""}`).join("|");
const sameReasons = (a, b) => reasonsKey(a) === reasonsKey(b);

const createItem = async (ctx, run, owner, obs) => {
  const fields = fieldsFromPage(obs.page, obs.card.url);
  const reasons = reasonsFor(ctx, fields, owner, obs);
  const state = reasons.length > 0 ? "ignored" : "new";
  const lastChange = {
    at: ctx.runAt.toISOString(),
    fields: {},
    state: { from: null, to: state },
    ...(reasons.length > 0 ? { ignoredReasons: reasons } : {}),
  };
  const reportedNewAt = state === "new" ? ctx.runAt : null;
  const created = await ctx.strapi.documents(SUPPLIER_ITEM_UID).create({
    data: {
      ...fields,
      supplier: ctx.supplier.documentId,
      watch: owner.documentId,
      state,
      firstSeenAt: ctx.runAt,
      lastSeenAt: ctx.runAt,
      missedRuns: 0,
      lastChange,
      reportedNewAt,
      lastPageError: null,
    },
  });
  const item = toRecord({
    ...created,
    ...fields,
    state,
    missedRuns: 0,
    lastChange,
    reportedNewAt,
    watch: { id: owner.id, documentId: owner.documentId },
  });
  ctx.items.push(item);
  index(ctx, item);
  ctx.seen.add(item.id);
  ctx.written.add(item.id);
  run.counts.created += 1;
  if (state === "new") run.newItems.push(summarize(ctx, item, null));
  else run.ignoredItems.push({ ...summarize(ctx, item, null), reasons });
};

const keepGone = async (ctx, run, item, obs) => {
  await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { lastPageError: obs.pageError } });
  item.lastPageError = obs.pageError;
  run.counts.unchanged += 1;
};

const updateItem = async (ctx, run, owner, obs) => {
  const { item, card, page } = obs;
  const data = {};
  const fieldChanges = {};
  const next = page ? fieldsFromPage(page, card.url) : { url: card.url };
  if (page) for (const field of KEPT_WHEN_MISSING) if (next[field] === null) next[field] = item[field];
  for (const field of DATA_FIELDS) {
    if (!Object.hasOwn(next, field) || sameValue(field, item[field], next[field])) continue;
    fieldChanges[field] = { from: item[field], to: next[field] };
    data[field] = next[field];
  }

  const candidate = { ...item, ...data };
  const previousState = item.state;
  const fromState = previousState === "gone" ? restoredState(item) : previousState;
  const { state, reasons } = nextStateFor(ctx, owner, obs, fromState, candidate);
  const stateChanged = state !== previousState;
  const reasonsChanged = state === "ignored" && reasons !== null && !sameReasons(reasons, item.lastChange?.ignoredReasons);
  const hasFieldChanges = Object.keys(fieldChanges).length > 0;
  const returned = previousState === "gone";
  const reportNew = state === "new" && !item.reportedNewAt;
  if (stateChanged) data.state = state;
  if (returned || item.stateBeforeGone !== null) data.stateBeforeGone = null;
  if (hasFieldChanges || stateChanged || reasonsChanged) {
    data.lastChange = {
      at: ctx.runAt.toISOString(),
      fields: fieldChanges,
      ...(stateChanged ? { state: { from: previousState, to: state } } : {}),
      ...(state === "ignored" && reasons ? { ignoredReasons: reasons } : {}),
    };
  }
  if (owner.id !== item.watchId) data.watch = owner.documentId;
  if (obs.pageError) data.lastPageError = obs.pageError;
  else if (page && item.lastPageError !== null) data.lastPageError = null;
  if (reportNew) data.reportedNewAt = ctx.runAt;

  if (Object.keys(data).length === 0) {
    run.counts.unchanged += 1;
  } else {
    await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({
      documentId: item.documentId,
      data: { ...data, lastSeenAt: ctx.runAt, missedRuns: 0 },
    });
    if (data.url && data.url !== item.url && ctx.byUrl.get(item.url) === item) ctx.byUrl.delete(item.url);
    for (const field of DATA_FIELDS) if (Object.hasOwn(data, field)) item[field] = data[field];
    for (const field of ["lastChange", "lastPageError", "reportedNewAt", "stateBeforeGone"]) {
      if (Object.hasOwn(data, field)) item[field] = data[field];
    }
    if (data.watch) Object.assign(item, { watchId: owner.id, watchDocumentId: owner.documentId });
    item.state = state;
    item.missedRuns = 0;
    index(ctx, item);
    ctx.written.add(item.id);
    if (hasFieldChanges || stateChanged || reasonsChanged) run.counts.updated += 1;
    else run.counts.unchanged += 1;
  }

  const summary = summarize(ctx, item, previousState);
  if (hasFieldChanges) run.changedItems.push({ ...summary, changes: fieldChanges });
  if (returned) run.returnedItems.push(state === "ignored" ? { ...summary, reasons: reasons ?? [] } : summary);
  else if (reportNew) run.newItems.push(summary);
  else if (stateChanged && state === "ignored") run.ignoredItems.push({ ...summary, reasons: reasons ?? [] });
  if (isLinked(ctx, item)) run.linkedItems.push({ ...summary, stale: obs.pageError !== null });
};

const writeObservations = async (ctx) => {
  for (const obs of ctx.observations) {
    const listers = obs.listers.filter((run) => run.status === "ok");
    if (listers.length === 0) continue;
    const owner = settleOwner(ctx, obs.item, listers);
    const run = listers.find((candidate) => candidate.watch.id === owner.id) ?? listers[0];
    const { item } = obs;
    try {
      if (!item) await createItem(ctx, run, owner, obs);
      else if (item.state === "gone" && !obs.page) await keepGone(ctx, run, item, obs);
      else {
        ctx.seen.add(item.id);
        await updateItem(ctx, run, owner, obs);
      }
    } catch (error) {
      run.counts.writeErrors += 1;
      run.errors.push({
        code: "write",
        url: obs.card.url,
        externalId: obs.externalId,
        itemState: item?.state ?? null,
        ...errorDetails(error),
      });
    }
  }
};

const markSeen = async (ctx) => {
  const ids = [...ctx.seen].filter((id) => !ctx.written.has(id));
  for (const chunk of chunks(ids)) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({
      where: { id: { $in: chunk } },
      data: { lastSeenAt: ctx.runAt, missedRuns: 0 },
    });
  }
  for (const item of ctx.items) if (ctx.seen.has(item.id)) item.missedRuns = 0;
};

const recordMiss = async (ctx, run, item) => {
  const missedRuns = item.missedRuns + 1;
  if (missedRuns < GONE_AFTER_MISSES) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { missedRuns } });
    item.missedRuns = missedRuns;
    run.counts.missed += 1;
    run.missedItems.push(summarize(ctx, item));
    return;
  }
  const previousState = item.state;
  const stateBeforeGone = isRuleIgnored(item) ? "new" : previousState;
  const lastChange = { at: ctx.runAt.toISOString(), fields: {}, state: { from: previousState, to: "gone" } };
  const data = { state: "gone", missedRuns, lastChange, stateBeforeGone, lastPageError: null };
  await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data });
  Object.assign(item, data);
  run.counts.gone += 1;
  run.goneItems.push(summarize(ctx, item, previousState));
};

const recordMisses = async (ctx) => {
  for (const item of ctx.items) {
    if (item.state === "gone" || ctx.seen.has(item.id) || !ctx.enabledWatchIds.has(item.watchId)) continue;
    const run = ctx.runsByWatchId.get(item.watchId);
    if (!run) continue;
    try {
      await recordMiss(ctx, run, item);
    } catch (error) {
      run.counts.writeErrors += 1;
      run.errors.push({ code: "write", url: item.url, externalId: item.externalId, itemState: item.state, ...errorDetails(error) });
    }
  }
};

const storeListedCounts = async (ctx, runs) => {
  for (const run of runs) {
    if (run.status !== "ok") continue;
    try {
      await ctx.strapi.db.query(SUPPLIER_WATCH_UID).update({ where: { id: run.watch.id }, data: { lastListedCount: run.cards.length } });
    } catch (error) {
      run.errors.push({ code: "write", url: withoutCredentials(run.watch.listingUrl), externalId: null, itemState: null, ...errorDetails(error) });
    }
  }
};

const publicRun = ({ watch, brands, cards, ...run }) => ({
  watch: { documentId: watch.documentId, title: watch.title ?? null, listingUrl: withoutCredentials(watch.listingUrl) },
  ...run,
});

const runStatus = (runs) => {
  const failed = runs.filter((run) => run.status === "failed").length;
  if (failed === 0) return "ok";
  return failed === runs.length ? "failed" : "partial";
};

const supplierSummary = (supplier) => ({
  documentId: supplier.documentId,
  name: supplier.name ?? null,
  adapter: supplier.adapter ?? null,
});

const SKIP_MESSAGES = {
  "supplier-not-found": "the supplier does not exist",
  "supplier-disabled": "the supplier is disabled",
  "no-watches": "no enabled watch matches this run",
  "already-running": "another run of this supplier is in progress",
};

const skippedResult = (supplier, startedAt, now, code) => ({
  supplier: supplierSummary(supplier),
  startedAt: startedAt.toISOString(),
  finishedAt: now().toISOString(),
  status: "skipped",
  reason: { code, message: SKIP_MESSAGES[code] },
  partialRun: false,
  missesCounted: false,
  bannedListings: [],
  watches: [],
});

const runCrawl = async (options) => {
  const { supplier, runAt, now, watches, partialRun } = options;
  const runs = watches.map(newRun);
  let reason = null;
  let ctx = null;
  try {
    const delayMs = Number.isInteger(supplier.requestDelayMs) ? { delayMs: supplier.requestDelayMs } : {};
    ctx = await createCrawlContext({
      ...options,
      fetchText: options.fetchText ?? createHttpClient(delayMs).fetchText,
      adapter: options.adapter ?? getAdapter(supplier.adapter),
    });
    for (const run of runs) ctx.runsByWatchId.set(run.watch.id, run);
    for (const run of runs) await walkWatch(ctx, run);
    await walkBannedListings(ctx, runs);
    for (const run of runs) if (run.status === "ok") await observeWatch(ctx, run);
    await writeObservations(ctx);
    await markSeen(ctx);
    if (!partialRun && runs.every((run) => run.status === "ok")) await recordMisses(ctx);
    await storeListedCounts(ctx, runs);
  } catch (error) {
    reason = { code: "unexpected-error", ...errorDetails(error) };
  }
  return {
    supplier: supplierSummary(supplier),
    startedAt: runAt.toISOString(),
    finishedAt: now().toISOString(),
    status: reason ? "failed" : runStatus(runs),
    reason,
    partialRun,
    missesCounted: !reason && !partialRun && runs.every((run) => run.status === "ok"),
    bannedListings: ctx?.bannedListings ?? [],
    watches: runs.map(publicRun),
  };
};

const acquireSupplierLock = async (strapi, supplier, startedAt) => {
  if (runningSuppliers.has(supplier.documentId)) return false;
  runningSuppliers.add(supplier.documentId);
  try {
    const { count } = await strapi.db.query(SUPPLIER_UID).updateMany({
      where: {
        id: supplier.id,
        $or: [
          { lastRunStatus: { $null: true } },
          { lastRunStatus: { $ne: "running" } },
          { lastRunAt: { $null: true } },
          { lastRunAt: { $lt: new Date(startedAt.getTime() - STALE_RUN_MS) } },
        ],
      },
      data: { lastRunStatus: "running", lastRunAt: startedAt },
    });
    if (count === 1) return true;
  } catch (error) {
    runningSuppliers.delete(supplier.documentId);
    throw error;
  }
  runningSuppliers.delete(supplier.documentId);
  return false;
};

const releaseSupplierLock = async (strapi, supplier, status) => {
  try {
    await strapi.db.query(SUPPLIER_UID).update({
      where: { id: supplier.id },
      data: { lastRunStatus: FINISHED_STATUSES.has(status) ? status : "failed" },
    });
  } finally {
    runningSuppliers.delete(supplier.documentId);
  }
};

// Runs `task` while holding the supplier's run lock; `{ locked: false }` when another run holds it.
const withSupplierLock = async ({ strapi, supplier, startedAt = new Date() }, task) => {
  if (!(await acquireSupplierLock(strapi, supplier, startedAt))) return { locked: false, value: null };
  let status = "failed";
  try {
    const value = await task();
    status = value?.status;
    return { locked: true, value };
  } finally {
    await releaseSupplierLock(strapi, supplier, status);
  }
};

const findSupplier = async (strapi, supplier) => {
  const documentId = typeof supplier === "string" ? supplier : supplier?.documentId;
  if (!documentId) throw new Error("crawlSupplier needs a supplier documentId");
  return { documentId, found: await strapi.documents(SUPPLIER_UID).findOne({ documentId }) };
};

const crawlSupplier = async ({
  strapi,
  supplier: supplierRef,
  watchDocumentIds = null,
  fetchText = null,
  adapter = null,
  now = () => new Date(),
  minListingShare = MIN_LISTING_SHARE,
  maxListingPages = MAX_LISTING_PAGES,
  lock = true,
}) => {
  const startedAt = now();
  const { documentId, found: supplier } = await findSupplier(strapi, supplierRef);
  if (!supplier) return skippedResult({ documentId }, startedAt, now, "supplier-not-found");
  if (supplier.enabled !== true) return skippedResult(supplier, startedAt, now, "supplier-disabled");

  const allWatches = await strapi.documents(SUPPLIER_WATCH_UID).findMany({
    filters: { supplier: { documentId: supplier.documentId } },
    sort: "id:asc",
  });
  const enabled = allWatches.filter((watch) => watch.enabled !== false);
  const watches = watchDocumentIds ? enabled.filter((watch) => watchDocumentIds.includes(watch.documentId)) : enabled;
  if (watches.length === 0) return skippedResult(supplier, startedAt, now, "no-watches");

  const run = () =>
    runCrawl({
      strapi,
      supplier,
      runAt: startedAt,
      now,
      watches,
      allWatches,
      enabled,
      partialRun: watches.length < enabled.length,
      fetchText,
      adapter,
      minListingShare,
      maxListingPages,
    });
  if (!lock) return run();
  const outcome = await withSupplierLock({ strapi, supplier, startedAt }, run);
  return outcome.locked ? outcome.value : skippedResult(supplier, startedAt, now, "already-running");
};

module.exports = { GONE_AFTER_MISSES, MIN_LISTING_SHARE, STALE_RUN_MS, WatchFailure, crawlSupplier, withSupplierLock };
