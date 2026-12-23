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
const SITEMAP_TTL_MS = 6 * 60 * 60 * 1000;
const SITEMAP_RETRY_MS = 60_000;
const MAX_PATHS = 2000;

const lastSegment = (path) => {
  const segments = path.split("?")[0].split("/").filter(Boolean);
  const last = segments.at(-1) ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};

const isHome = (path) => {
  const segments = path.split("?")[0].split("/").filter(Boolean);
  return segments.length === 0 || (segments.length === 1 && LOCALES.includes(segments[0]));
};

/** Sitemap paths split into the pages of each product and the listings of each section. */
const indexPaths = (paths, compositeIds) => {
  const products = new Map();
  const listings = [];
  for (const path of paths) {
    const { section, kind } = describePath(path, compositeIds);
    if (kind === "products") {
      const id = lastSegment(path);
      products.set(id, [...(products.get(id) ?? []), path]);
    } else if (section !== "other" || isHome(path)) {
      listings.push({ path, section });
    }
  }
  return { products, listings };
};

/** The changed products' pages first, then the home pages and every listing of their sections. */
const pathsOf = ({ products, listings }, { compositeIds, sections }) => {
  const pages = compositeIds.flatMap((id) => products.get(id) ?? []);
  const lists = listings
    .filter(({ path, section }) => sections.has(section) || isHome(path))
    .map(({ path }) => path);
  return [...new Set([...pages, ...warmOrder(lists)])].slice(0, MAX_PATHS);
};

const sectionOfList = (key) => String(key).split(":")[0];

/** The published products a change names, with the sections their listings live in. */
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
    sections: new Set([
      ...(scope.lists ?? []).map(sectionOfList),
      ...rows.map((row) => row.category?.name).filter(Boolean),
    ]),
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
 * Requests the pages of delivered changes one run at a time, so the storefront rebuilds them before
 * a visitor has to wait. Changes that arrive meanwhile merge into the next run; a full refresh is
 * left to the visitors.
 */
const createPageRebuilder = ({
  resolve,
  warm,
  log = () => {},
  delayMs = DELAY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  const controller = new AbortController();
  let pending = null;
  let timer = null;
  let running = null;
  let stopped = false;
  const run = async () => {
    const scope = pending;
    pending = null;
    if (!scope) return;
    try {
      const paths = await resolve(scope, controller.signal);
      if (paths.length && !stopped) await warm(paths, controller.signal);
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
        if (pending && !stopped) schedule();
      });
    }, delayMs);
    timer?.unref?.();
  };
  return {
    request(scope) {
      if (stopped || !scope || scope.all) return;
      const merged = mergeChanges(pending, scope);
      if (merged.all) log("Too many products changed at once to rebuild their storefront pages");
      pending = merged.all ? null : merged;
      if (pending && !running) schedule();
    },
    idle: () => running ?? Promise.resolve(),
    stop() {
      stopped = true;
      pending = null;
      if (timer) clearTimer(timer);
      timer = null;
      controller.abort();
    },
  };
};

const warmPaths = (strapi, origin) => async (paths, signal) => {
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
    await runWarm({ origin, paths, run, load: request });
  } finally {
    signal.removeEventListener("abort", abort);
  }
  if (signal.aborted) return;
  strapi.log.info(
    `Storefront pages after a catalog change: ${run.requested} of ${paths.length} requested, ` +
      `${run.cache.MISS ?? 0} rebuilt, ${run.failed} failed`,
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
  });
  rebuilders.set(strapi, rebuilder);
  return rebuilder;
};

/** Rebuilds the storefront pages of a delivered change in the background. Never throws. */
const rebuildStorefrontPages = (strapi, scope) => {
  try {
    rebuilderFor(strapi).request(scope);
  } catch {}
};

const stopPageRebuilder = (strapi) => {
  rebuilders.get(strapi)?.stop();
  rebuilders.delete(strapi);
};

module.exports = {
  DELAY_MS,
  MAX_PATHS,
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
