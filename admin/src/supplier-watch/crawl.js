"use strict";

const { adapterHasDealerCosts, getAdapter } = require("./adapters");
const { createHttpClient } = require("./http");
const { scrubCredentials } = require("./html");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { buildDealerEvidence } = require("./dealer-evidence");
const { FRESH_RUN_STATUSES } = require("./freshness");
const { append, collectRetail, groupDealerCards, verifyCosts } = require("./kalyanchik-costs");
const { cents } = require("./price-rules");
const { findBannedCategory, ineligibilityReasons, toList } = require("./rules");
const { ownStockProducts, productsByItem } = require("./links");

const GONE_AFTER_MISSES = 2;
const GONE_PAGE_STATUSES = new Set([404, 410]);
const MIN_LISTING_SHARE = 0.5;
const SHRINK_RUNS_BEFORE_ACCEPT = 2;
const MAX_LISTING_PAGES = 500;
const STALE_RUN_MS = 6 * 60 * 60 * 1000;
const DEALER_SAMPLE_WAIT_MS = 90_000;
const KALYANCHIK_ADAPTER = "kalyanchik-opt";
const ID_CHUNK = 500;
const DATA_FIELDS = ["url", "name", "brand", "model", "price", "inStock", "options"];
const KEPT_WHEN_MISSING = ["brand", "model", "price"];
const RESTORABLE_STATES = new Set(["new", "linked", "drafted", "ignored"]);
const FINISHED_STATUSES = new Set(["ok", "partial", "failed", "blocked", "skipped"]);

const runningSuppliers = new Map();
let dealerSampleFinished = null;

const acquireDealerSampleLock = (supplier, now = Date.now()) => {
  const lastRunAt = new Date(supplier.lastRunAt).getTime();
  const running = supplier.lastRunStatus === "running" && supplier.lastRunAt != null &&
    (!Number.isFinite(lastRunAt) || lastRunAt >= now - STALE_RUN_MS);
  if (dealerSampleFinished || running || [...runningSuppliers.values()].includes(KALYANCHIK_ADAPTER)) return null;
  let finish;
  dealerSampleFinished = new Promise((resolve) => { finish = resolve; });
  return () => {
    dealerSampleFinished = null;
    finish(true);
  };
};

class WatchFailure extends Error {
  constructor(code, message, { url = null, status = null, details = null } = {}) {
    super(message);
    this.name = "WatchFailure";
    this.code = code;
    this.url = url;
    this.status = status;
    this.details = details;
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
  costPrice: positivePrice(row.costPrice),
  costChangedAt: row.costChangedAt ?? null,
  inStock: typeof row.inStock === "boolean" ? row.inStock : null,
  options: normalizeOptions(row.options),
  state: row.state ?? "new",
  ignoredBy: row.ignoredBy ?? null,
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
  costPricesRead: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  missed: 0,
  gone: 0,
  writeErrors: 0,
});

const walkListing = async (ctx, rawUrl, run = null) => {
  let url;
  try {
    url = ctx.adapter.normalizeUrl(rawUrl);
  } catch (error) {
    throw new WatchFailure("invalid-listing-url", error.message, { url: withoutCredentials(rawUrl) });
  }
  const visited = new Set();
  const cards = new Map();
  const brands = new Map();
  const errors = [];
  let pages = 0;
  while (url) {
    let listing;
    try {
      if (visited.has(url)) throw new WatchFailure("pagination-loop", `listing page ${url} was already visited`, { url });
      if (pages >= ctx.maxListingPages) {
        throw new WatchFailure("too-many-pages", `listing has more than ${ctx.maxListingPages} pages`, { url });
      }
      visited.add(url);
      const response = await ctx.fetchText(url);
      listing = ctx.adapter.parseListing(response.text, response.url ?? url);
    } catch (error) {
      const failure = error instanceof WatchFailure ? error : new WatchFailure("listing-error", error.message, { url, status: error.status ?? null });
      if (ctx.adapter.name !== "kalyanchik-opt" || !run || cards.size === 0) throw failure;
      errors.push(failure);
      break;
    }
    errors.push(...(listing.errors ?? []));
    pages += 1;
    for (const card of listing.items) {
      if (ctx.wholesaleCards) ctx.wholesaleCards.push({ card, run });
      if (!cards.has(card.url)) cards.set(card.url, card);
    }
    if (ctx.wholesaleCards) {
      for (const card of listing.retailOnly ?? []) ctx.wholesaleCards.push({ card, run, retailOnly: true });
    }
    for (const brand of listing.brands ?? []) if (brand?.name && !brands.has(brand.name)) brands.set(brand.name, brand);
    url = listing.nextUrl;
  }
  if (cards.size === 0 && errors.length > 0) {
    const error = errors[0];
    throw new WatchFailure("listing-error", error.message, { url: error.url ?? rawUrl, status: error.status ?? null });
  }
  return { cards: [...cards.values()], brands: [...brands.values()], pages, errors };
};

// A product-page watch lists its one product. A gone page lists nothing, so the item is missed as usual,
// unless no item was ever recorded at that URL: then the URL is more likely a typo and the watch fails.
const readProductWatch = async (ctx, run) => {
  const rawUrl = run.watch.listingUrl;
  let url;
  try {
    url = ctx.adapter.normalizeUrl(rawUrl);
  } catch (error) {
    throw new WatchFailure("invalid-listing-url", error.message, { url: withoutCredentials(rawUrl) });
  }
  try {
    const page = await loadProductPage(ctx, url, []);
    const card = { externalId: page.externalId, url, name: page.name, price: page.price, costPrice: page.costPrice, inStock: page.inStock, page };
    return { cards: [card], brands: [], pages: 0 };
  } catch (error) {
    const known = ctx.byUrl.has(url);
    if (known && GONE_PAGE_STATUSES.has(error.status)) return { cards: [], brands: [], pages: 0 };
    throw new WatchFailure("product-page-error", error.message, { url, status: error.status ?? null });
  }
};

const index = (ctx, item) => {
  if (item.externalId) ctx.byExternalId.set(item.externalId, item);
  if (item.url) ctx.byUrl.set(item.url, item);
};

const createCrawlContext = async ({
  strapi,
  supplier,
  runAt,
  supplierRunAt,
  now,
  fetchText,
  sessionFetchText,
  env,
  adapter,
  minListingShare,
  maxListingPages,
  allWatches,
  enabled,
}) => {
  const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({
    where: { supplier: { id: supplier.id } },
    populate: { watch: { select: ["id", "documentId"] } },
    orderBy: { id: "asc" },
  });
  const items = rows.map(toRecord);
  const links = await productsByItem(strapi, items.map((item) => item.id));
  const verifyDealerCosts = adapter.name === "kalyanchik-opt" &&
    Boolean(sessionFetchText && env.KALYANCHIK_DEALER_LOGIN && env.KALYANCHIK_DEALER_PASSWORD);
  const ctx = {
    strapi,
    supplier,
    adapter,
    fetchText,
    sessionFetchText,
    env,
    wholesaleCards: verifyDealerCosts ? [] : null,
    identityChanged: new Set(),
    runAt,
    supplierRunAt,
    now,
    tracksDealerEvidence: typeof adapter.loadCosts === "function",
    dealerCheckedAt: null,
    dealerCostsById: new Map(),
    dealerTables: new Map(),
    minListingShare,
    maxListingPages,
    items,
    settings: (await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst()) ?? {},
    watchesById: new Map(allWatches.map((watch) => [watch.id, watch])),
    enabledWatchIds: new Set(enabled.map((watch) => watch.id)),
    runsByWatchId: new Map(),
    byExternalId: new Map(),
    byUrl: new Map(),
    links,
    ownStock: await ownStockProducts(strapi, [...links.values()].flatMap((products) => [...products])),
    banned: { urls: new Map(), externalIds: new Map() },
    bannedListings: [],
    observations: [],
    obsByUrl: new Map(),
    obsByExternalId: new Map(),
    obsByItemId: new Map(),
    listedItems: new Set(),
    seen: new Set(),
    pageRead: new Set(),
    written: new Set(),
    dealerCostsRead: false,
    verifiedDealerCosts: new Map(),
    rejectedRetailCosts: new Map(),
    confirmedCosts: new Map(),
    keptCosts: 0,
    warnings: [],
  };
  for (const item of items) index(ctx, item);
  return ctx;
};

const isLinked = (ctx, item) => (ctx.links.get(item.id)?.size ?? 0) > 0;

const isOwnStockOnly = (ctx, item) => isLinked(ctx, item) && [...ctx.links.get(item.id)].every((product) => ctx.ownStock.has(product));

const isRuleIgnored = (item) => item.state === "ignored" && item.ignoredBy === "rule";

const summarize = (ctx, item, previousState = item.state) => ({
  documentId: item.documentId,
  externalId: item.externalId,
  url: item.url,
  name: item.name,
  brand: item.brand,
  model: item.model,
  price: item.price,
  costPrice: item.costPrice,
  inStock: item.inStock,
  options: item.options,
  state: item.state,
  previousState,
  missedRuns: item.missedRuns,
  watchDocumentId: item.watchDocumentId,
  linkedProducts: [...(ctx.links.get(item.id) ?? [])],
  ownStockOnly: isOwnStockOnly(ctx, item),
});

const failRun = (run, error) => {
  run.status = "failed";
  run.reason =
    error instanceof WatchFailure
      ? {
          code: error.code,
          message: scrubCredentials(error.message),
          url: withoutCredentials(error.url),
          status: error.status,
          ...(error.details ?? {}),
        }
      : { code: "unexpected-error", message: scrubCredentials(error?.message ?? error), url: null, status: null };
};

const newRun = (watch) => ({
  watch,
  status: "ok",
  reason: null,
  acceptedShrink: null,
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

const shrinkOf = (watch) => ({
  count: Number.isInteger(watch.shrinkCount) ? watch.shrinkCount : null,
  streak: Number(watch.shrinkStreak) || 0,
});

// A shrink seen on SHRINK_RUNS_BEFORE_ACCEPT failed runs in a row with the same count becomes the new
// baseline on the next run with that count.
const checkShrink = (ctx, run, listed) => {
  const previous = Number(run.watch.lastListedCount) || 0;
  if (previous === 0 || listed >= previous * ctx.minListingShare) return;
  if (run.listingIncomplete) {
    throw new WatchFailure(
      "listing-shrank",
      `incomplete listing has ${listed} readable items, the previous successful run saw ${previous}`,
      { url: run.watch.listingUrl, details: { listed, previous, incomplete: true } }
    );
  }
  const shrink = shrinkOf(run.watch);
  const streak = shrink.count === listed ? shrink.streak : 0;
  if (streak >= SHRINK_RUNS_BEFORE_ACCEPT) {
    run.acceptedShrink = { from: previous, to: listed, runs: streak };
    return;
  }
  run.shrink = { count: listed, streak: streak + 1 };
  const what = listed === 0 ? "listing is empty" : `listing has ${listed} items`;
  throw new WatchFailure(
    "listing-shrank",
    `${what}, the previous successful run saw ${previous}; the new count is accepted after ${SHRINK_RUNS_BEFORE_ACCEPT - streak} more run(s) with ${listed} items, or when lastListedCount of the watch is cleared`,
    { url: run.watch.listingUrl, details: { listed, previous, runsLeft: SHRINK_RUNS_BEFORE_ACCEPT - streak } }
  );
};

const walkWatch = async (ctx, run) => {
  try {
    const productPage = ctx.adapter.productPageWatches === true;
    const listing = productPage ? await readProductWatch(ctx, run) : await walkListing(ctx, run.watch.listingUrl, run);
    run.cards = listing.cards;
    run.brands = listing.brands;
    run.counts.listed = listing.cards.length;
    run.counts.listingPages = listing.pages;
    if (listing.errors?.length) {
      run.listingIncomplete = true;
      for (const error of listing.errors) {
        run.errors.push({ code: "listing-error", url: withoutCredentials(error.url ?? run.watch.listingUrl), ...errorDetails(error) });
      }
    }
    if (!productPage) checkShrink(ctx, run, listing.cards.length);
  } catch (error) {
    failRun(run, error);
  }
};

const hostOf = (raw) => {
  try {
    return new URL(String(raw).trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

// A banned URL on another host belongs to another supplier. One on this supplier's host, or one without a
// host, that the adapter refuses fails the watches it lies under, or every watch when that is unknown.
const refuseBannedUrl = (ctx, runs, banned, error) => {
  const host = hostOf(banned);
  const ownHosts = new Set(runs.map((run) => hostOf(run.watch.listingUrl)).filter(Boolean));
  if (host !== null && !ownHosts.has(host)) return;
  const active = runs.filter((run) => run.status === "ok");
  const under = host === null ? [] : active.filter((run) => findBannedCategory(banned, [run.watch.listingUrl]));
  const failing = under.length > 0 ? under : active;
  const url = withoutCredentials(banned);
  const message = `banned category ${url} cannot be read by this supplier's adapter: ${scrubCredentials(error?.message ?? error)}`;
  const failure = new WatchFailure("banned-url-invalid", message, { url });
  for (const run of failing) failRun(run, failure);
  ctx.bannedListings.push({
    url,
    status: "failed",
    pages: 0,
    listed: 0,
    reason: { code: "banned-url-invalid", status: null, message },
    watches: failing.map((run) => run.watch.documentId),
  });
};

const bannedListingsUnder = (ctx, runs) => {
  const listings = new Map();
  for (const banned of toList(ctx.settings.bannedCategoryUrls)) {
    let url;
    try {
      url = ctx.adapter.normalizeUrl(banned);
    } catch (error) {
      refuseBannedUrl(ctx, runs, banned, error);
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
      if (listing.errors.length) throw listing.errors[0];
      for (const card of listing.cards) {
        ctx.banned.urls.set(card.url, entry.value);
        if (card.externalId) ctx.banned.externalIds.set(String(card.externalId), entry.value);
      }
      ctx.bannedListings.push({ url: entry.url, status: "ok", pages: listing.pages, listed: listing.cards.length, reason: null, watches: active.map((run) => run.watch.documentId) });
    } catch (error) {
      const failure = new WatchFailure(
        "banned-listing-error",
        `banned category ${entry.url} could not be read: ${scrubCredentials(error.message)}`,
        { url: error.url ?? entry.url, status: error.status ?? null }
      );
      for (const run of active) failRun(run, failure);
      ctx.bannedListings.push({
        url: entry.url,
        status: "failed",
        pages: 0,
        listed: 0,
        reason: { code: error.code ?? null, ...errorDetails(error) },
        watches: active.map((run) => run.watch.documentId),
      });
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
  return ctx.adapter.parseProduct(response.text, response.url ?? url, {
    brands,
    ...(ctx.wholesaleCards ? { requestUrl: url } : {}),
  });
};

const addLister = (ctx, obs, run, url) => {
  if (!obs.listers.includes(run)) obs.listers.push(run);
  if (url) ctx.obsByUrl.set(url, obs);
};

const readCardPage = async (ctx, run, card, item) => {
  run.counts.productPages += 1;
  try {
    return { page: card.page ?? await loadProductPage(ctx, card.url, run.brands), pageError: null };
  } catch (error) {
    const details = errorDetails(error);
    run.counts.productPageErrors += 1;
    run.errors.push({
      code: "product-page",
      url: card.url,
      externalId: item?.externalId ?? card.externalId ?? null,
      itemState: item?.state ?? null,
      ...details,
    });
    return { page: null, pageError: { at: ctx.runAt.toISOString(), url: card.url, ...details } };
  }
};

const observeCard = async (ctx, run, card) => {
  const listed = ctx.obsByUrl.get(card.url) ?? (card.externalId ? ctx.obsByExternalId.get(String(card.externalId)) : undefined);
  if (listed) return addLister(ctx, listed, run, card.url);

  let item = (card.externalId && ctx.byExternalId.get(String(card.externalId))) || ctx.byUrl.get(card.url) || null;
  if (item && ctx.obsByItemId.has(item.id)) return addLister(ctx, ctx.obsByItemId.get(item.id), run, card.url);

  let page = card.page ?? null;
  let pageError = null;
  if (page || !item || needsProductPage(ctx, item, card)) {
    ({ page, pageError } = await readCardPage(ctx, run, card, item));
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

  const retailInvalid = ctx.adapter.name === "kalyanchik-opt" && Boolean(page ? page.price === null : card.priceInvalid);
  const obs = { item, card, page, pageError, externalId: item?.externalId ?? String(page.externalId), retailInvalid, listers: [run] };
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

const readWholesalePages = async (ctx, retailCards, dealerCards = []) => {
  const byUrl = new Map();
  const retailIds = new Set();
  for (const obs of retailCards) {
    append(byUrl, obs.card.url, obs);
    if (obs.card.externalId && positivePrice(obs.card.price) !== null) retailIds.add(obs.card.externalId);
  }
  const dealerIdsWithoutRetail = new Set();
  const pricedDealerUrls = new Set();
  for (const { externalId, price, url } of dealerCards) {
    if (price === null || retailIds.has(externalId)) continue;
    if (externalId) dealerIdsWithoutRetail.add(externalId);
    pricedDealerUrls.add(url);
  }
  for (const observations of byUrl.values()) {
    const request = observations.find(({ run, card }) => {
      if (run?.status !== "ok") return false;
      const item = card.externalId ? ctx.byExternalId.get(card.externalId) : ctx.byUrl.get(card.url);
      return !item || needsProductPage(ctx, item, card) || dealerIdsWithoutRetail.has(card.externalId) || pricedDealerUrls.has(card.url);
    });
    if (!request) continue;
    const { run, card } = request;
    const item = card.externalId ? ctx.byExternalId.get(card.externalId) : ctx.byUrl.get(card.url);
    const result = await readCardPage(ctx, run, card, item);
    for (const obs of observations) Object.assign(obs, result);
  }
};

const observeWholesale = (ctx) => {
  const byId = new Map();
  for (const obs of ctx.wholesaleCards) {
    if (obs.retailOnly || obs.run?.status !== "ok") continue;
    const { card, page } = obs;
    const externalId = page?.externalId ?? card.externalId ?? ctx.byUrl.get(card.url)?.externalId;
    if (externalId) append(byId, externalId, obs);
  }
  for (const [externalId, entries] of byId) {
    const item = ctx.byExternalId.get(externalId) ?? null;
    const preference = ({ page, card }) => (page ? 2 : 0) + Number(card.externalId === externalId);
    const [primary] = [...entries].sort((a, b) => preference(b) - preference(a) || a.card.url.localeCompare(b.card.url));
    if (!item && !primary.page) continue;
    ctx.observations.push({
      item,
      card: primary.card,
      page: primary.page ?? null,
      pageError: primary.pageError ?? null,
      externalId,
      retailInvalid: Boolean(primary.page ? primary.page.price === null : primary.card.priceInvalid),
      listers: [...new Set(entries.map(({ run }) => run))],
    });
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
  if (isLinked(ctx, item)) {
    const kept = state === "drafted" || (state === "ignored" && !isRuleIgnored(item));
    return { state: kept ? state : "linked", reasons: null };
  }
  if (state === "drafted") return { state, reasons: null };
  if (state === "ignored" && !isRuleIgnored(item)) return { state, reasons: null };
  const reasons = reasonsFor(ctx, candidate, owner, obs);
  return reasons.length > 0 ? { state: "ignored", reasons } : { state: "new", reasons: null };
};

const restoredState = (item) => (RESTORABLE_STATES.has(item.stateBeforeGone) ? item.stateBeforeGone : "new");

const reasonsKey = (reasons) =>
  (Array.isArray(reasons) ? reasons : []).map((reason) => `${reason?.code}:${reason?.value ?? ""}`).join("|");
const sameReasons = (a, b) => reasonsKey(a) === reasonsKey(b);

const differentProductId = (cardId, confirmedId) => cardId != null && confirmedId != null && String(cardId) !== String(confirmedId);

const dealerCostKey = (costs, card, obs) => {
  const confirmedId = obs?.page?.externalId ?? obs?.externalId;
  const id = confirmedId ?? card.externalId;
  const sameCard = card.externalId == null
    ? !obs?.page?.url || obs.page.url === card.url
    : !differentProductId(card.externalId, confirmedId);
  return [id, sameCard ? card.url : null]
    .filter((key) => key != null)
    .map(String)
    .find((key) => positivePrice(costs.get(key)) !== null);
};

const loadCosts = async (ctx, runs) => {
  if (typeof ctx.adapter.loadCosts !== "function" || !ctx.sessionFetchText) return;
  const active = runs.filter((run) => run.status === "ok");
  if (active.length === 0) return;
  const listingUrls = active.map((run) => run.watch.listingUrl);
  try {
    const { costs, warning, incompleteUrls } = await ctx.adapter.loadCosts({ fetchText: ctx.sessionFetchText, listingUrls, env: ctx.env });
    if (warning) {
      ctx.warnings.push({
        code: warning.code,
        message: scrubCredentials(warning.message),
        ...(warning.detail ? { detail: scrubCredentials(warning.detail) } : {}),
      });
    }
    if (!costs) return;
    ctx.dealerCheckedAt = ctx.now();
    if (ctx.wholesaleCards) return { costs, incompleteUrls };
    for (const obs of ctx.observations) {
      const key = dealerCostKey(costs, obs.card, obs);
      if (key === undefined) continue;
      const price = positivePrice(costs.get(key));
      ctx.verifiedDealerCosts.set(obs, price);
      if (key === String(obs.externalId)) ctx.dealerCostsById.set(obs, price);
    }
    ctx.dealerCostsRead = true;
  } catch (error) {
    ctx.warnings.push({ code: "dealer-costs-failed", message: Number.isInteger(error?.status) ? `HTTP ${error.status}` : "network or listing error" });
  }
};

const verifyWholesaleCosts = (ctx, evidence, { costs, incompleteUrls }) => {
  const incomplete = new Set(incompleteUrls);
  const { verified, rejectedRetailCosts, dealerRrpRejected } = verifyCosts(evidence, costs, incomplete, (run) => withoutCredentials(run.watch.listingUrl));
  if (rejectedRetailCosts.size > 0) {
    ctx.warnings.push({
      code: "kalyanchik-retail-price-rejected",
      count: rejectedRetailCosts.size,
      names: [...rejectedRetailCosts.values()].sort().slice(0, 3).map((name) => scrubCredentials(name)),
      ...(dealerRrpRejected ? { dealerRrpRejected } : {}),
      message: dealerRrpRejected
        ? "Дилерські ціни збіглися з підтвердженими роздрібними цінами або дорівнювали РРЦ чи перевищили її. Закупка лишається попередня. За потреби задайте її вручну."
        : "Дилерські ціни збіглися з підтвердженими роздрібними цінами. Закупка лишається попередня. За потреби задайте її вручну.",
    });
  }
  if (incomplete.size > 0) {
    ctx.warnings.push({
      code: "kalyanchik-dealer-listing-incomplete",
      message: "dealer prices were unavailable on one or more Kalyanchik listing pages",
      detail: scrubCredentials([...incomplete].sort().join(", ")),
    });
  }
  ctx.verifiedDealerCosts = verified;
  ctx.dealerTables = new Map([...groupDealerCards(evidence, costs)].map(([id, cards]) => [id, cards.map(({ variants }) => variants)]));
  ctx.rejectedRetailCosts = rejectedRetailCosts;
  ctx.dealerCostsRead = true;
};

const observedCost = (ctx, obs) => {
  const cost = positivePrice(obs.page?.costPrice) ?? positivePrice(obs.card.costPrice) ??
    ctx.verifiedDealerCosts.get(ctx.wholesaleCards ? obs.externalId : obs) ?? null;
  return cost === null ? null : positivePrice(cents(cost));
};

// The dealer price counts as checked only when it was found under the item's own ID and is the price stored.
const dealerEvidenceOf = (ctx, obs, storedCost, options, previous = null) => {
  const dealerCost = (ctx.wholesaleCards ? ctx.verifiedDealerCosts.get(obs.externalId) : ctx.dealerCostsById.get(obs)) ?? null;
  const confirmed = dealerCost !== null && storedCost !== null && sameValue("price", cents(dealerCost), storedCost);
  return buildDealerEvidence({
    supplier: ctx.supplier,
    runAt: ctx.supplierRunAt,
    checkedAt: ctx.dealerCheckedAt,
    externalId: obs.externalId,
    cost: confirmed ? storedCost : null,
    variants: ctx.dealerTables.get(obs.externalId) ?? null,
    options,
    stormSku: obs.page?.sku ?? null,
    previous,
  });
};

// An item that changed its ID or supplier under the crawl gets no check, only the mark of this visit under the
// ID and supplier the crawl saw: whatever was checked for it before no longer describes what is stored now.
const uncheckedVisit = (ctx, externalId, previous = null) =>
  buildDealerEvidence({
    supplier: ctx.supplier,
    runAt: ctx.supplierRunAt,
    checkedAt: null,
    externalId,
    cost: null,
    variants: null,
    options: [],
    stormSku: null,
    previous,
  });

const createItem = async (ctx, run, owner, obs, cost) => {
  const fields = { ...fieldsFromPage(obs.page, obs.card.url), ...(cost === null ? {} : { costPrice: cost, costChangedAt: ctx.runAt }) };
  if (obs.retailInvalid) fields.price = null;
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
      ignoredBy: state === "ignored" ? "rule" : null,
      firstSeenAt: ctx.runAt,
      lastSeenAt: ctx.runAt,
      missedRuns: 0,
      lastChange,
      reportedNewAt,
      lastPageError: null,
      lastPageAt: obs.retailInvalid ? null : ctx.runAt,
      ...(ctx.tracksDealerEvidence ? { dealerEvidence: dealerEvidenceOf(ctx, obs, cost, fields.options) } : {}),
    },
  });
  const item = toRecord({
    ...created,
    ...fields,
    state,
    ignoredBy: state === "ignored" ? "rule" : null,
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
  return item;
};

const keepGone = async (ctx, run, item, obs) => {
  await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { lastPageError: obs.pageError } });
  item.lastPageError = obs.pageError;
  run.counts.unchanged += 1;
};

const updateItem = async (ctx, run, owner, obs, cost, stored) => {
  const { item, card, page } = obs;
  const data = {};
  const fieldChanges = {};
  const next = page ? fieldsFromPage(page, card.url) : { url: card.url };
  if (obs.retailInvalid) {
    delete next.price;
    data.lastPageAt = null;
  }
  if (page) for (const field of KEPT_WHEN_MISSING) if (next[field] === null) next[field] = item[field];
  for (const field of DATA_FIELDS) {
    if (!Object.hasOwn(next, field) || sameValue(field, item[field], next[field])) continue;
    fieldChanges[field] = { from: item[field], to: next[field] };
    data[field] = next[field];
  }

  if (cost !== null && !sameValue("price", item.costPrice, cost)) Object.assign(data, { costPrice: cost, costChangedAt: ctx.runAt });

  const candidate = { ...item, ...data };
  if (ctx.dealerCostsRead && cost === null && !ctx.rejectedRetailCosts.has(obs.externalId) &&
      item.costPrice !== null && candidate.inStock === true && isLinked(ctx, item)) ctx.keptCosts += 1;
  const previousState = item.state;
  const fromState = previousState === "gone" ? restoredState(item) : previousState;
  const { state, reasons } = nextStateFor(ctx, owner, obs, fromState, candidate);
  const stateChanged = state !== previousState;
  const reasonsChanged = state === "ignored" && reasons !== null && !sameReasons(reasons, item.lastChange?.ignoredReasons);
  const hasFieldChanges = Object.keys(fieldChanges).length > 0;
  const returned = previousState === "gone";
  const reportNew = state === "new" && !item.reportedNewAt;
  if (stateChanged) data.state = state;
  const ignoredBy = state === "ignored" ? (reasons ? "rule" : item.ignoredBy ?? "person") : null;
  if (stateChanged || ignoredBy !== item.ignoredBy) data.ignoredBy = ignoredBy;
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
  const storedCost = Object.hasOwn(data, "costPrice") ? data.costPrice : stored.costPrice;
  const evidence = !ctx.tracksDealerEvidence
    ? null
    : {
        dealerEvidence: stored.checkedItem
          ? dealerEvidenceOf(ctx, obs, storedCost, candidate.options, stored.dealerEvidence)
          : uncheckedVisit(ctx, obs.externalId, stored.dealerEvidence),
      };

  if (Object.keys(data).length === 0 && !ctx.wholesaleCards) {
    if (evidence) await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({ where: { id: item.id }, data: evidence });
    run.counts.unchanged += 1;
  } else {
    await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({
      documentId: item.documentId,
      data: {
        ...data,
        ...evidence,
        lastSeenAt: ctx.runAt,
        missedRuns: 0,
        ...(ctx.wholesaleCards && page && !obs.retailInvalid ? { lastPageAt: ctx.runAt } : {}),
      },
    });
    if (data.url && data.url !== item.url && ctx.byUrl.get(item.url) === item) ctx.byUrl.delete(item.url);
    for (const field of DATA_FIELDS) if (Object.hasOwn(data, field)) item[field] = data[field];
    for (const field of ["costPrice", "costChangedAt", "lastChange", "lastPageError", "reportedNewAt", "stateBeforeGone", "ignoredBy"]) {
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
  if (isLinked(ctx, item) && !summary.ownStockOnly) {
    run.linkedItems.push({
      ...summary,
      stale: obs.pageError !== null || obs.retailInvalid === true,
      ...(obs.retailInvalid && !obs.pageError ? { retailInvalid: true } : {}),
    });
  }
  if (page && !ctx.wholesaleCards && !obs.retailInvalid) ctx.pageRead.add(item.id);
};

// An item that changed its ID under the crawl and has no check gets the mark of this visit under the ID the
// crawl loaded, so what is stored for that ID is not taken for the new one. A check it has names the old ID already.
const markChangedIdentity = async (ctx, item, row) => {
  if (!ctx.tracksDealerEvidence || (row.dealerEvidence ?? null) !== null) return;
  await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({
    where: { id: item.id, dealerEvidence: { $null: true } },
    data: { dealerEvidence: uncheckedVisit(ctx, item.externalId) },
  });
};

// A person may ignore or unignore an item while the crawl runs, so its state is read again right before
// the crawl decides on it; `lock` holds the row as read until the transaction ends. Null when it was deleted.
const rereadState = async (ctx, item, { lock = false } = {}) => {
  const query = ctx.strapi.db.queryBuilder(SUPPLIER_ITEM_UID)
    .select(["state", "ignoredBy", "stateBeforeGone", "externalId", "documentId", "costPrice", "dealerEvidence"])
    .where({ id: item.id });
  if (lock && ctx.strapi.db.dialect.client === "postgres") query.forUpdate();
  const row = await query.first().execute();
  if (!row) return null;
  const sameItem = row.externalId === item.externalId && row.documentId === item.documentId;
  if (!sameItem) await markChangedIdentity(ctx, item, row);
  if (ctx.wholesaleCards && !sameItem) {
    ctx.identityChanged.add(item.id);
    return null;
  }
  Object.assign(item, { state: row.state ?? "new", ignoredBy: row.ignoredBy ?? null, stateBeforeGone: row.stateBeforeGone ?? null });
  return { costPrice: positivePrice(row.costPrice), sameItem, dealerEvidence: row.dealerEvidence ?? null };
};

const belongsToSupplier = async (ctx, item) =>
  (await ctx.strapi.db.query(SUPPLIER_ITEM_UID).count({ where: { id: item.id, supplier: { id: ctx.supplier.id } } })) === 1;

const writeObservation = async (ctx, run, owner, obs, lock) => {
  let { item } = obs;
  const stored = item ? await rereadState(ctx, item, { lock }) : null;
  if (item && !stored) return null;
  if (item?.state === "gone" && !obs.page) {
    await keepGone(ctx, run, item, obs);
    return null;
  }

  const cost = observedCost(ctx, obs);
  if (!item) item = await createItem(ctx, run, owner, obs, cost);
  else {
    stored.checkedItem = ctx.tracksDealerEvidence && stored.sameItem && (await belongsToSupplier(ctx, item));
    await updateItem(ctx, run, owner, obs, cost, stored);
    ctx.seen.add(item.id);
  }
  return cost === null ? null : { item, cost };
};

const writeObservations = async (ctx) => {
  for (const obs of ctx.observations) {
    const listers = obs.listers.filter((run) => run.status === "ok");
    if (listers.length === 0) continue;
    if (obs.item) ctx.listedItems.add(obs.item.id);
    const owner = settleOwner(ctx, obs.item, listers);
    const run = listers.find((candidate) => candidate.watch.id === owner.id) ?? listers[0];
    try {
      // A dealer check is stored against the identity and cost read under the row lock of this transaction.
      const lock = Boolean(obs.item) && (Boolean(ctx.wholesaleCards) || ctx.tracksDealerEvidence);
      const write = () => writeObservation(ctx, run, owner, obs, lock);
      const confirmed = lock ? await ctx.strapi.db.transaction(write) : await write();
      if (!confirmed) continue;
      const { item, cost } = confirmed;
      ctx.confirmedCosts.set(item.documentId, { externalId: obs.externalId, price: cost, changedAt: item.costChangedAt });
      for (const lister of listers) lister.counts.costPricesRead += 1;
    } catch (error) {
      run.counts.writeErrors += 1;
      run.errors.push({
        code: "write",
        url: obs.card.url,
        externalId: obs.externalId,
        itemState: obs.item?.state ?? null,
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
  const presentWithMisses = ctx.items
    .filter((item) => item.missedRuns > 0 && item.state !== "gone" && ctx.listedItems.has(item.id) && !ctx.seen.has(item.id) && !ctx.identityChanged.has(item.id));
  for (const chunk of chunks(presentWithMisses.map(({ id }) => id))) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({
      where: { id: { $in: chunk } },
      data: { missedRuns: 0 },
    });
  }
  for (const chunk of chunks([...ctx.pageRead])) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).updateMany({ where: { id: { $in: chunk } }, data: { lastPageAt: ctx.runAt } });
  }
  for (const item of ctx.items) if (ctx.seen.has(item.id)) item.missedRuns = 0;
};

const clearPageError = async (ctx, item) => {
  await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { lastPageError: null } });
  item.lastPageError = null;
};

const recordMiss = async (ctx, run, item) => {
  const missedRuns = item.missedRuns + 1;
  if (missedRuns < GONE_AFTER_MISSES) {
    await ctx.strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { missedRuns, lastPageError: null } });
    item.missedRuns = missedRuns;
    item.lastPageError = null;
    run.counts.missed += 1;
    run.missedItems.push(summarize(ctx, item));
    return;
  }
  const previousState = item.state;
  const stateBeforeGone = isRuleIgnored(item) ? "new" : previousState;
  const lastChange = { at: ctx.runAt.toISOString(), fields: {}, state: { from: previousState, to: "gone" } };
  const data = { state: "gone", ignoredBy: null, missedRuns, lastChange, stateBeforeGone, lastPageError: null };
  await ctx.strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data });
  Object.assign(item, data);
  run.counts.gone += 1;
  run.goneItems.push(summarize(ctx, item, previousState));
};

const recordMisses = async (ctx, { okRunsOnly = false } = {}) => {
  for (const item of ctx.items) {
    if (ctx.listedItems.has(item.id) || ctx.seen.has(item.id) || ctx.identityChanged.has(item.id) || !ctx.enabledWatchIds.has(item.watchId)) continue;
    const run = ctx.runsByWatchId.get(item.watchId);
    if (!run || (okRunsOnly && run.status !== "ok")) continue;
    try {
      if (item.state === "gone") {
        if (item.lastPageError !== null) await clearPageError(ctx, item);
        continue;
      }
      if (!(await rereadState(ctx, item)) || item.state === "gone") continue;
      await recordMiss(ctx, run, item);
    } catch (error) {
      run.counts.writeErrors += 1;
      run.errors.push({ code: "write", url: item.url, externalId: item.externalId, itemState: item.state, ...errorDetails(error) });
    }
  }
};

const listingState = (run) => {
  if (run.listingIncomplete) return null;
  if (run.status === "ok") {
    const data = { lastListedCount: run.cards.length };
    if (run.watch.shrinkCount !== null && run.watch.shrinkCount !== undefined) data.shrinkCount = null;
    if (run.watch.shrinkStreak) data.shrinkStreak = null;
    return data;
  }
  if (run.reason?.code === "listing-shrank" && run.shrink) {
    return { shrinkCount: run.shrink.count, shrinkStreak: run.shrink.streak };
  }
  return null;
};

const storeListedCounts = async (ctx, runs) => {
  for (const run of runs) {
    const data = listingState(run);
    if (!data) continue;
    try {
      await ctx.strapi.db.query(SUPPLIER_WATCH_UID).update({ where: { id: run.watch.id }, data });
    } catch (error) {
      run.errors.push({ code: "write", url: withoutCredentials(run.watch.listingUrl), externalId: null, itemState: null, ...errorDetails(error) });
    }
  }
};

const publicRun = ({ watch, brands, cards, shrink, ...run }) => ({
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
  warnings: [],
  watches: [],
});

const runCrawl = async (options) => {
  const { supplier, runAt, now, watches, partialRun } = options;
  const runs = watches.map(newRun);
  let reason = null;
  let productPages = false;
  let ctx = null;
  let missesCounted = false;
  try {
    const adapter = options.adapter ?? getAdapter(supplier.adapter);
    productPages = adapter.productPageWatches === true;
    const http = {
      rateLimit: { queue: Promise.resolve(), lastFinishedAt: null },
      ...(Number.isInteger(supplier.requestDelayMs) ? { delayMs: supplier.requestDelayMs } : {}),
      ...(Number.isInteger(adapter.requestTimeoutMs) ? { timeoutMs: adapter.requestTimeoutMs } : {}),
    };
    ctx = await createCrawlContext({
      ...options,
      fetchText: options.fetchText ?? createHttpClient(http).fetchText,
      sessionFetchText: options.sessionFetchText ?? (options.fetchText ? null : createHttpClient({ ...http, cookies: true }).fetchText),
      env: options.env ?? process.env,
      adapter,
    });
    for (const run of runs) ctx.runsByWatchId.set(run.watch.id, run);
    for (const run of runs) await walkWatch(ctx, run);
    if (!productPages) await walkBannedListings(ctx, runs);
    if (ctx.wholesaleCards) {
      const dealer = await loadCosts(ctx, runs);
      const retailCards = ctx.wholesaleCards.filter(({ run, retailOnly }) => !run || run.status === "ok" || retailOnly);
      await readWholesalePages(ctx, retailCards, dealer?.costs);
      observeWholesale(ctx);
      if (dealer) verifyWholesaleCosts(ctx, collectRetail(retailCards, ctx.adapter.externalIdFromUrl), dealer);
    } else {
      for (const run of runs) if (run.status === "ok") await observeWatch(ctx, run);
      await loadCosts(ctx, runs);
    }
    await writeObservations(ctx);
    if (ctx.keptCosts > 0 && !ctx.warnings.some((warning) => warning.code === "kalyanchik-dealer-listing-incomplete")) {
      ctx.warnings.push({ code: "dealer-cost-missing", count: ctx.keptCosts, message: `${ctx.keptCosts} linked items in stock have no dealer price this run; their last cost is kept` });
    }
    await markSeen(ctx);
    // Each product-page watch owns its one item, so a failed watch holds back only its own misses.
    missesCounted = productPages || (!partialRun && runs.every((run) => run.status === "ok" && !run.listingIncomplete));
    if (missesCounted) await recordMisses(ctx, { okRunsOnly: productPages });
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
    missesCounted: !reason && missesCounted,
    bannedListings: ctx?.bannedListings ?? [],
    warnings: ctx?.warnings ?? [],
    confirmedCosts: ctx?.confirmedCosts ?? new Map(),
    itemIdentities: new Map(ctx?.items.map(({ id, documentId, externalId }) => [id, { documentId, externalId }])),
    watches: runs.map(publicRun),
  };
};

const acquireSupplierLock = async (strapi, supplier, startedAt, sample, signal) => {
  if (runningSuppliers.has(supplier.documentId)) return false;
  runningSuppliers.set(supplier.documentId, supplier.adapter);
  let acquired = false;
  try {
    if (sample && !(await waitWithTimeout(sample, DEALER_SAMPLE_WAIT_MS, signal))) return false;
    if (signal?.aborted) return false;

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
    acquired = count === 1;
    return acquired;
  } finally {
    if (!acquired) runningSuppliers.delete(supplier.documentId);
  }
};

const errorText = (error) => scrubCredentials(error?.message ?? error);

// Sets the run status inside the stored check of every matching row, in one statement of the given database.
const CONFIRMATION_SQL = {
  postgres: {
    match: "??->>'runAt' = ? and ??->>'supplierDocumentId' = ?",
    set: "jsonb_set(??, '{runStatus}', to_jsonb(?::text))",
  },
  sqlite: {
    match: "json_extract(??, '$.runAt') = ? and json_extract(??, '$.supplierDocumentId') = ?",
    set: "json_set(??, '$.runStatus', ?)",
  },
};

// Marks the dealer checks written under this run's start time, and only on items of this supplier.
const confirmDealerEvidence = async (strapi, trx, supplier, startedAt, status) => {
  const { client } = strapi.db.dialect;
  const sql = CONFIRMATION_SQL[client];
  if (!sql) throw new Error(`dealer checks cannot be confirmed on a ${client} database`);
  const meta = strapi.db.metadata.get(SUPPLIER_ITEM_UID);
  const column = meta.attributes.dealerEvidence.columnName;
  const link = meta.attributes.supplier.joinTable;
  const schema = strapi.db.getSchemaName?.();
  const from = (table) => (schema ? trx(table).withSchema(schema) : trx(table));
  await from(meta.tableName)
    .whereIn("id", from(link.name).where(link.inverseJoinColumn.name, supplier.id).select(link.joinColumn.name))
    .whereRaw(sql.match, [column, startedAt.toISOString(), column, supplier.documentId])
    .update({ [column]: trx.raw(sql.set, [column, status]) });
};

// Writes the final status only while the row still carries this run's start time, so a run that lost the
// lock to a stale takeover does not overwrite the run that took it. A usable run of a dealer supplier confirms
// its dealer checks in the same transaction; if only that fails, the status is still saved.
const releaseSupplierLock = async (strapi, supplier, startedAt, status, { full, scheduled }) => {
  const finish = () =>
    strapi.db.query(SUPPLIER_UID).updateMany({
      where: { id: supplier.id, lastRunAt: startedAt },
      data: {
        lastRunStatus: status,
        ...(full ? { lastFullRunAt: startedAt, lastFullRunStatus: status } : {}),
        ...(full && scheduled ? { lastScheduledRunAt: startedAt, lastScheduledRunStatus: status } : {}),
      },
    });
  try {
    if (!FRESH_RUN_STATUSES.has(status) || !adapterHasDealerCosts(supplier.adapter)) {
      await finish();
      return;
    }
    let statusWritten = false;
    try {
      await strapi.db.transaction(async ({ trx }) => {
        const { count } = await finish();
        statusWritten = true;
        if (count === 1) await confirmDealerEvidence(strapi, trx, supplier, startedAt, status);
      });
    } catch (error) {
      if (!statusWritten) throw error;
      strapi.log.error(`Supplier watch: the dealer checks of ${supplier.documentId} were not confirmed: ${errorText(error)}`);
      await finish();
    }
  } catch (error) {
    strapi.log.error(`Supplier watch: the run status of ${supplier.documentId} was not saved: ${errorText(error)}`);
  } finally {
    runningSuppliers.delete(supplier.documentId);
  }
};

const inFlight = new Set();
const waitingForSample = new Map();

const cancelDealerSampleWaits = (strapi) => {
  for (const [controller, owner] of waitingForSample) {
    if (owner === strapi) controller.abort();
  }
};

const taskStatus = (strapi, supplier, value) => {
  if (FINISHED_STATUSES.has(value?.status)) return value.status;
  strapi.log.error(`Supplier watch: the run of ${supplier.documentId} ended without a known status (${value?.status})`);
  return null;
};

// `full` marks a run of all watches in the supplier's own mode; only a full run started by the scheduler
// (`scheduled`) moves the night schedule.
const withSupplierLock = async ({ strapi, supplier, startedAt = new Date(), full = false, scheduled = false }, task) => {
  const sample = supplier.adapter === KALYANCHIK_ADAPTER ? dealerSampleFinished : null;
  const controller = sample ? new AbortController() : null;
  if (controller) waitingForSample.set(controller, strapi);
  const work = (async () => {
    const locked = await acquireSupplierLock(strapi, supplier, startedAt, sample, controller?.signal);
    if (!locked) return { locked: false, value: null };
    let status = "failed";
    try {
      if (controller?.signal.aborted) {
        status = "skipped";
        return { locked: false, value: null };
      }
      waitingForSample.delete(controller);
      const value = await task();
      status = taskStatus(strapi, supplier, value);
      return { locked: true, value };
    } finally {
      await releaseSupplierLock(strapi, supplier, startedAt, status, { full: full && !controller?.signal.aborted, scheduled });
    }
  })();
  inFlight.add(work);
  try {
    return await work;
  } finally {
    waitingForSample.delete(controller);
    inFlight.delete(work);
  }
};

const waitWithTimeout = async (work, timeoutMs, signal) => {
  let timer;
  let cancel;
  const timeout = new Promise((resolve) => {
    cancel = () => resolve(false);
    signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(cancel, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
};

const waitForSupplierRuns = (timeoutMs) => inFlight.size === 0
  ? Promise.resolve(true)
  : waitWithTimeout(Promise.allSettled([...inFlight]).then(() => true), timeoutMs);

const isSupplierRunning = (documentId) => runningSuppliers.has(documentId);

const resetInterruptedRuns = async (strapi) => {
  const { count } = await strapi.db.query(SUPPLIER_UID).updateMany({
    where: { lastRunStatus: "running" },
    data: { lastRunStatus: "failed" },
  });
  if (count > 0) strapi.log.warn(`Supplier watch: ${count} run(s) interrupted by a restart were marked failed`);
  return count;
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
  sessionFetchText = null,
  env = null,
  adapter = null,
  now = () => new Date(),
  minListingShare = MIN_LISTING_SHARE,
  maxListingPages = MAX_LISTING_PAGES,
  lock = true,
  supplierRunAt = null,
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
      supplierRunAt: supplierRunAt ?? startedAt,
      now,
      watches,
      allWatches,
      enabled,
      partialRun: watches.length < enabled.length,
      fetchText,
      sessionFetchText,
      env,
      adapter,
      minListingShare,
      maxListingPages,
    });
  if (!lock) return run();
  const outcome = await withSupplierLock({ strapi, supplier, startedAt }, run);
  return outcome.locked ? outcome.value : skippedResult(supplier, startedAt, now, "already-running");
};

module.exports = {
  GONE_AFTER_MISSES,
  MIN_LISTING_SHARE,
  STALE_RUN_MS,
  WatchFailure,
  acquireDealerSampleLock,
  cancelDealerSampleWaits,
  crawlSupplier,
  isSupplierRunning,
  resetInterruptedRuns,
  waitForSupplierRuns,
  withSupplierLock,
};
