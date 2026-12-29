"use strict";

const { mergeChanges } = require("./catalog-state");
const {
  LOCALES,
  describePath,
  fetchSitemap,
  readCompositeIds,
  readSitemap,
  request,
  runWarm,
  siteOrigin,
  sitemapPaths,
  warmOrder,
} = require("./warm");

const PRODUCT_UID = "api::product.product";
// The storefront deletes the changed pages once more a few seconds after it answers.
const DELAY_MS = 6000;
// That second deletion takes longer the more pages a change names; a page requested this long after
// a delivery is taken as rebuilt.
const SETTLED_MS = 30_000;
// Longer than the pauses between orders handled one after another, and than a change's settle pass
// (90 seconds), so one run opens pages that neither will delete again.
const QUIET_MS = 3 * 60 * 1000;
// Changes that never pause still get their pages opened.
const MAX_WAIT_MS = 15 * 60 * 1000;
const RENDERED = ["MISS", "REVALIDATED"];
const CACHED = ["HIT", "STALE", "PRERENDER"];
const SITEMAP_TTL_MS = 6 * 60 * 60 * 1000;
const SITEMAP_RETRY_MS = 60_000;
const MAX_PATHS = 2000;

/** Decoded path segments after the locale. */
const segmentsOf = (path) => {
  const segments = path.split("?")[0].split("/").filter(Boolean);
  if (LOCALES.includes(segments[0])) segments.shift();
  return segments.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
};

const isHome = (path) => {
  const segments = path.split("?")[0].split("/").filter(Boolean);
  return segments.length === 0 || (segments.length === 1 && LOCALES.includes(segments[0]));
};

/** The storefront's key of the listing a path belongs to; a city or a selection page has the key of the one above. */
const listKeyOf = (path, slugs) => {
  const [section, ...rest] = segmentsOf(path);
  const brand = rest.findLast((segment) => slugs.has(`${section}:b:${segment}`));
  if (brand) return `${section}:b:${brand}`;
  return slugs.has(`${section}:t:${rest[0]}`) ? `${section}:t:${rest[0]}` : section;
};

/** Sitemap paths split into the pages of each product and the listings of each section. */
const indexPaths = (paths, compositeIds) => {
  const products = new Map();
  const listings = [];
  const slugs = new Set();
  for (const path of paths) {
    const { section, kind } = describePath(path, compositeIds);
    if (kind === "products") {
      const segments = segmentsOf(path);
      const id = segments.at(-1);
      products.set(id, [...(products.get(id) ?? []), path]);
      slugs.add(`${section}:b:${segments.at(-2)}`);
      if (segments.length === 4) slugs.add(`${section}:t:${segments[1]}`);
    } else if (section !== "other" || isHome(path)) {
      listings.push({ path, section });
    }
  }
  return {
    products,
    listings: listings.map((listing) => ({ ...listing, list: listKeyOf(listing.path, slugs) })),
  };
};

/** Product pages first, then the home pages and the change's listings, or whole sections when it names none. */
const pathsOf = ({ products, listings }, { compositeIds, sections, lists }) => {
  const pages = compositeIds.flatMap((id) => products.get(id) ?? []);
  const affected = listings
    .filter(({ path, section, list }) => isHome(path) || (lists ? lists.has(list) : sections.has(section)))
    .map(({ path }) => path);
  return [...new Set([...pages, ...warmOrder(affected)])].slice(0, MAX_PATHS);
};

/** The published products a change names, with their sections and the listings it is limited to. */
const readChanged = async (strapi, scope) => {
  const ids = scope.products.map(({ compositeId }) => compositeId).filter(Boolean);
  const numbers = scope.products.map(({ odId }) => odId).filter((odId) => odId !== undefined);
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["compositeId"],
    where: {
      publishedAt: { $notNull: true },
      $or: [
        ...(ids.length ? [{ compositeId: { $in: ids } }] : []),
        ...(numbers.length ? [{ odId: { $in: numbers } }] : []),
      ],
    },
    populate: { category: { select: ["name"] } },
  });
  return {
    compositeIds: [...new Set([...ids, ...rows.map((row) => row.compositeId).filter(Boolean)])],
    sections: new Set(rows.map((row) => row.category?.name).filter(Boolean)),
    lists: scope.lists ? new Set(scope.lists) : null,
  };
};

/** Resolves a change to the storefront paths worth requesting; keeps the sitemap for a few hours. */
const createPathResolver = ({
  origin,
  loadSitemap,
  loadCompositeIds,
  loadChanged,
  now = Date.now,
  ttlMs = SITEMAP_TTL_MS,
  retryMs = SITEMAP_RETRY_MS,
}) => {
  let index = null;
  let readAt = -Infinity;
  const refresh = async (signal) => {
    const [xml, compositeIds] = await Promise.all([loadSitemap(origin, signal), loadCompositeIds()]);
    index = indexPaths(sitemapPaths(xml, origin), compositeIds);
    readAt = now();
  };
  return async (scope, signal) => {
    const changed = await loadChanged(scope);
    if (!index || now() - readAt > ttlMs) await refresh(signal);
    // A product published after the sitemap was read has no page in it yet.
    const unknown = changed.compositeIds.some((id) => !index.products.has(id));
    if (unknown && now() - readAt > retryMs) await refresh(signal);
    return pathsOf(index, changed);
  };
};

/**
 * Requests the pages of delivered changes one run at a time, so the storefront rebuilds them before a
 * visitor has to wait. A settle pass does not prolong the pause before a run; a full refresh is left to visitors.
 */
const createPageRebuilder = ({
  resolve,
  warm,
  log = () => {},
  delayMs = DELAY_MS,
  settledMs = SETTLED_MS,
  quietMs = QUIET_MS,
  maxWaitMs = MAX_WAIT_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  const controller = new AbortController();
  const empty = () => ({ scope: null, firstChangeAt: null, lastChangeAt: null, deletedAt: 0 });
  let batch = empty();
  let late = empty();
  // The start of the last answered request of each page, and the time of the last delivery of any
  // kind: it can delete pages that the run of another delivery names.
  const servedAt = new Map();
  let deliveredAt = 0;
  let timer = null;
  let running = null;
  let stopped = false;
  const take = () => {
    const taken = batch;
    batch = late;
    late = empty();
    return taken;
  };
  // A later delivery would move the run past the longest wait, since its pages are deleted once more.
  const closed = () => batch.firstChangeAt !== null && now() > batch.firstChangeAt + maxWaitMs - delayMs;
  const collect = (into, scope, settle) => {
    const merged = mergeChanges(into.scope, scope);
    if (merged.all) log("Too many products changed at once to rebuild the storefront pages of the last change");
    else into.scope = merged;
    if (!into.scope) return;
    into.deletedAt = now();
    if (settle) return;
    into.firstChangeAt ??= into.deletedAt;
    into.lastChangeAt = into.deletedAt;
  };
  // After the second deletion of every delivery, also of one the run does not name, up to the longest wait.
  const dueAt = () => {
    const deleted = deliveredAt + delayMs;
    if (batch.firstChangeAt === null) return deleted;
    const quiet = Math.max(deleted, batch.lastChangeAt + quietMs);
    return Math.max(batch.deletedAt + delayMs, Math.min(quiet, batch.firstChangeAt + maxWaitMs));
  };
  const run = async () => {
    const { scope } = take();
    if (!scope) return;
    try {
      const paths = await resolve(scope, controller.signal);
      // A page that a later delivery deleted again is opened once, by the run of that delivery.
      const later = paths.length && batch.scope ? resolve(batch.scope, controller.signal).catch(() => []) : [];
      const again = new Set(await later);
      // Nor is a page opened again that an earlier run requested after the last deletion.
      const settled = deliveredAt + settledMs;
      for (const [path, at] of servedAt) if (at < settled) servedAt.delete(path);
      const open = paths.filter((path) => !again.has(path) && !servedAt.has(path));
      if (open.length && !stopped) await warm(open, controller.signal, (path, at) => servedAt.set(path, at));
    } catch (error) {
      if (!stopped) log(`Changed storefront pages were not rebuilt: ${error?.message ?? error}`);
    }
  };
  const schedule = () => {
    if (timer) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      if (stopped || running) return;
      running = run().finally(() => {
        running = null;
        if (batch.scope && !stopped) schedule();
      });
    }, Math.max(0, dueAt() - now()));
    timer?.unref?.();
  };
  return {
    request(scope, { settle = false } = {}) {
      if (stopped || !scope) return;
      deliveredAt = now();
      if (!scope.all) collect(closed() ? late : batch, scope, settle);
      if (batch.scope && !running) schedule();
    },
    idle: () => running ?? Promise.resolve(),
    stop() {
      stopped = true;
      batch = empty();
      late = empty();
      if (timer) clearTimer(timer);
      timer = null;
      controller.abort();
    },
  };
};

const warmPaths = (strapi, origin) => async (paths, signal, onServed) => {
  const controller = new AbortController();
  const run = {
    state: signal.aborted ? "stopped" : "running",
    controller,
    requested: 0,
    failed: 0,
    missing: 0,
    pauses: 0,
    cache: {},
    failedSample: [],
    missingSample: [],
  };
  const abort = () => {
    run.state = "stopped";
    controller.abort();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await runWarm({ origin, paths, run, load: request, onServed });
  } finally {
    signal.removeEventListener("abort", abort);
  }
  if (signal.aborted) return;
  const answered = (states) => states.reduce((sum, state) => sum + (run.cache[state] ?? 0), 0);
  strapi.log.info(
    `Storefront pages after a catalog change: ${run.requested} of ${paths.length} requested, ` +
      `${answered(RENDERED)} rebuilt, ${answered(CACHED)} already cached, ${run.failed} failed`,
  );
};

/** The site to request: only the one the deliveries go to, so another storefront is never touched. */
const rebuildOrigin = (strapi) => {
  const origin = siteOrigin(strapi);
  try {
    const delivery = new URL(String(strapi.config.get("storefront.revalidateUrl", "") || "").trim());
    return origin && delivery.origin === origin ? origin : null;
  } catch {
    return null;
  }
};

const rebuilders = new WeakMap();

const rebuilderFor = (strapi) => {
  let rebuilder = rebuilders.get(strapi);
  if (rebuilder) return rebuilder;
  const origin = rebuildOrigin(strapi);
  const warn = (message) => {
    try {
      strapi.log.warn(message);
    } catch {}
  };
  if (!origin) warn("Changed storefront pages are not rebuilt: refreshes go to another site than the storefront");
  rebuilder = createPageRebuilder({
    resolve: origin
      ? createPathResolver({
          origin,
          loadSitemap: (site, signal) => readSitemap(site, fetchSitemap, signal),
          loadCompositeIds: () => readCompositeIds(strapi),
          loadChanged: (scope) => readChanged(strapi, scope),
        })
      : async () => [],
    warm: warmPaths(strapi, origin),
    log: warn,
    quietMs: Number(strapi.config.get("storefront.rebuildQuietMs", QUIET_MS)) || QUIET_MS,
  });
  rebuilders.set(strapi, rebuilder);
  return rebuilder;
};

/** Rebuilds the storefront pages of a delivered change in the background. Never throws. */
const rebuildStorefrontPages = (strapi, scope, options) => {
  try {
    rebuilderFor(strapi).request(scope, options);
  } catch {}
};

const stopPageRebuilder = (strapi) => {
  rebuilders.get(strapi)?.stop();
  rebuilders.delete(strapi);
};

module.exports = {
  DELAY_MS,
  MAX_PATHS,
  MAX_WAIT_MS,
  QUIET_MS,
  SETTLED_MS,
  createPageRebuilder,
  createPathResolver,
  indexPaths,
  pathsOf,
  readChanged,
  rebuildOrigin,
  rebuildStorefrontPages,
  warmPaths,
  stopPageRebuilder,
};
