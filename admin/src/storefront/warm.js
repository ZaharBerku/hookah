"use strict";

const PRODUCT_UID = "api::product.product";
const USER_AGENT = "hookahstore-cache-warmer";
const SECTIONS = ["hookah", "tobacco", "coal", "accessory", "pod", "bong", "blog", "other"];
const KINDS = ["listings", "products"];
const LOCALES = ["uk", "ru"];
const PRODUCT_SECTIONS = new Set(["hookah", "tobacco", "coal", "accessory", "pod", "bong"]);
const MAX_PATHS = 500;
const MAX_PATH_LENGTH = 2000;
const CONCURRENCY = 2;
const REQUEST_TIMEOUT_MS = 60_000;
const SITEMAP_TIMEOUT_MS = 90_000;
const SLOW_MS = 8000;
const PAUSE_MS = 15_000;
const MAX_FAILURES_IN_A_ROW = 20;
const FAILED_SAMPLE = 20;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const siteOrigin = (strapi) => {
  try {
    const url = new URL(String(strapi.config.get("storefront.siteUrl", "") || "").trim());
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
};

const sitemapPaths = (xml, origin) =>
  [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].flatMap(([, loc]) => {
    try {
      const url = new URL(loc.replaceAll("&amp;", "&"));
      return url.origin === origin ? [url.pathname + url.search] : [];
    } catch {
      return [];
    }
  });

const decode = (segment) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const describePath = (path, compositeIds) => {
  const segments = path.split("?")[0].split("/").filter(Boolean).map(decode);
  const locale = LOCALES.includes(segments[0]) ? segments.shift() : "uk";
  const section = SECTIONS.includes(segments[0]) && segments[0] !== "other" ? segments[0] : "other";
  const product =
    PRODUCT_SECTIONS.has(section) &&
    segments.length >= 3 &&
    segments.length <= 4 &&
    !path.includes("?") &&
    compositeIds.has(segments[segments.length - 1]);
  return { locale, section, kind: product ? "products" : "listings" };
};

const depth = (path) => path.split("?")[0].split("/").filter(Boolean).length;

const warmOrder = (paths) =>
  [...new Set(paths)]
    .map((path, index) => ({ path, index }))
    .sort((a, b) => depth(a.path) - depth(b.path) || a.index - b.index)
    .map(({ path }) => path);

const pick = (values, allowed) => {
  if (values === undefined) return [...allowed];
  if (!Array.isArray(values)) return null;
  const chosen = allowed.filter((value) => values.includes(value));
  return chosen.length === values.length ? chosen : null;
};

/** Validates the admin's choice: pages from the sitemap by kind, section and language, or a list of addresses. */
const parseSelection = (body, origin) => {
  if (body && body.paths !== undefined) {
    if (!Array.isArray(body.paths)) return { error: "BAD_PATHS", invalid: [] };
    const lines = body.paths.map((line) => String(line ?? "").trim()).filter(Boolean);
    if (!lines.length) return { error: "NOTHING_SELECTED" };
    if (lines.length > MAX_PATHS) return { error: "TOO_MANY_PATHS", limit: MAX_PATHS };
    const invalid = [];
    const paths = lines.flatMap((line) => {
      try {
        if (line.length > MAX_PATH_LENGTH || !/^(\/|https?:\/\/)/.test(line)) throw new Error();
        const url = new URL(line, origin);
        if (url.origin !== origin) throw new Error();
        return [url.pathname + url.search];
      } catch {
        invalid.push(line);
        return [];
      }
    });
    if (invalid.length) return { error: "BAD_PATHS", invalid: invalid.slice(0, FAILED_SAMPLE) };
    return { selection: { paths: [...new Set(paths)] } };
  }
  const kinds = pick(body?.kinds, KINDS);
  const sections = pick(body?.sections, SECTIONS);
  const locales = pick(body?.locales, LOCALES);
  if (!kinds || !sections || !locales) return { error: "BAD_SELECTION" };
  if (!kinds.length || !sections.length || !locales.length) return { error: "NOTHING_SELECTED" };
  return { selection: { kinds, sections, locales } };
};

const filterSitemap = (paths, { kinds, sections, locales }, compositeIds) =>
  paths.filter((path) => {
    const { locale, section, kind } = describePath(path, compositeIds);
    return kinds.includes(kind) && sections.includes(section) && locales.includes(locale);
  });

const served = (status) => (status >= 200 && status < 400) || status === 404;

const request = async (url, signal) => {
  const response = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  await response.body?.cancel().catch(() => {});
  return { status: response.status, cache: response.headers.get("x-vercel-cache") ?? "none" };
};

/**
 * Requests each path a few at a time. A failed or slow answer pauses every worker,
 * so a busy CMS behind the site is not pushed further; a long run of failures ends the run.
 */
const runWarm = async ({ origin, paths, run, concurrency = CONCURRENCY, load = request, wait = sleep, now = Date.now }) => {
  const queue = [...paths];
  const retried = new Set();
  let pausedUntil = 0;
  let failuresInARow = 0;

  const worker = async () => {
    while (queue.length && run.state === "running") {
      if (now() < pausedUntil) {
        await wait(Math.min(pausedUntil - now(), 1000));
        continue;
      }
      const path = queue.shift();
      const startedAt = now();
      let answer;
      try {
        answer = await load(origin + path, run.controller.signal);
      } catch {
        answer = { status: 0, cache: "none" };
      }
      if (run.state !== "running") break;
      const failed = !served(answer.status);
      if (failed && !retried.has(path)) {
        retried.add(path);
        queue.push(path);
      } else {
        run.requested += 1;
        if (failed) {
          run.failed += 1;
          if (run.failedSample.length < FAILED_SAMPLE) run.failedSample.push({ path, status: answer.status });
        } else {
          if (answer.status === 404) run.missing += 1;
          run.cache[answer.cache] = (run.cache[answer.cache] ?? 0) + 1;
        }
      }
      failuresInARow = failed ? failuresInARow + 1 : 0;
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW && run.state === "running") run.state = "aborted";
      if ((failed || now() - startedAt > SLOW_MS) && now() >= pausedUntil) {
        pausedUntil = now() + PAUSE_MS;
        run.pauses += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  if (run.state === "running") run.state = "done";
};

const runs = new WeakMap();

const publicRun = (run) =>
  run && {
    id: run.id,
    state: run.state,
    selection: run.selection,
    total: run.total,
    requested: run.requested,
    failed: run.failed,
    missing: run.missing,
    pauses: run.pauses,
    cache: { ...run.cache },
    failedSample: run.failedSample.map((entry) => ({ ...entry })),
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };

const readCompositeIds = async (strapi) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["compositeId"],
    where: { publishedAt: { $notNull: true } },
  });
  return new Set(rows.map((row) => row.compositeId).filter(Boolean));
};

const readSitemap = async (origin, load) => {
  const response = await load(`${origin}/sitemap.xml`);
  if (!response.ok) throw new Error(`the sitemap answered HTTP ${response.status}`);
  return response.text();
};

const fetchSitemap = (url) =>
  fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(SITEMAP_TIMEOUT_MS) });

/** Starts a run in the background and answers at once; one run at a time per Strapi process. */
const startWarm = async (strapi, body, { load, wait, now = Date.now, loadSitemap = fetchSitemap } = {}) => {
  const current = runs.get(strapi);
  if (current?.state === "running") return { ok: false, error: "RUNNING", run: publicRun(current) };
  const origin = siteOrigin(strapi);
  if (!origin) return { ok: false, error: "NOT_CONFIGURED" };
  const parsed = parseSelection(body, origin);
  if (parsed.error) return { ok: false, ...parsed, error: parsed.error };

  let paths = parsed.selection.paths;
  if (!paths) {
    try {
      const [xml, compositeIds] = await Promise.all([readSitemap(origin, loadSitemap), readCompositeIds(strapi)]);
      paths = filterSitemap(sitemapPaths(xml, origin), parsed.selection, compositeIds);
    } catch (error) {
      strapi.log.warn(`Cache warm-up could not read the sitemap: ${error.message}`);
      return { ok: false, error: "SITEMAP_FAILED" };
    }
    if (!paths.length) return { ok: false, error: "NOTHING_FOUND" };
  }

  const run = {
    id: `${now()}`,
    state: "running",
    selection: parsed.selection.paths ? { paths: parsed.selection.paths.length } : parsed.selection,
    total: paths.length,
    requested: 0,
    failed: 0,
    missing: 0,
    pauses: 0,
    cache: {},
    failedSample: [],
    startedAt: new Date(now()).toISOString(),
    finishedAt: null,
    controller: new AbortController(),
  };
  runs.set(strapi, run);
  strapi.log.info(`Cache warm-up started for ${run.total} pages`);
  run.done = runWarm({ origin, paths: warmOrder(paths), run, load, wait, now })
    .catch((error) => {
      run.state = "aborted";
      strapi.log.warn(`Cache warm-up stopped: ${error.message}`);
    })
    .finally(() => {
      run.finishedAt = new Date(now()).toISOString();
      strapi.log.info(
        `Cache warm-up ${run.state}: ${run.requested} of ${run.total} pages, ${run.failed} failed, ${run.pauses} pauses`,
      );
    });
  return { ok: true, run: publicRun(run) };
};

const warmStatus = (strapi) => publicRun(runs.get(strapi)) ?? null;

const stopWarm = (strapi) => {
  const run = runs.get(strapi);
  if (run?.state === "running") {
    run.state = "stopped";
    run.controller.abort();
  }
  return publicRun(run) ?? null;
};

const warmIdle = async (strapi) => {
  await runs.get(strapi)?.done;
};

module.exports = {
  KINDS,
  LOCALES,
  MAX_PATHS,
  SECTIONS,
  describePath,
  filterSitemap,
  parseSelection,
  runWarm,
  sitemapPaths,
  startWarm,
  stopWarm,
  warmIdle,
  warmOrder,
  warmStatus,
};
