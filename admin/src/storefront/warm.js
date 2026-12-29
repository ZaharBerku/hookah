"use strict";

const { randomUUID } = require("node:crypto");

const PRODUCT_UID = "api::product.product";
const USER_AGENT = "hookahstore-cache-warmer";
const SECTIONS = ["hookah", "tobacco", "coal", "accessory", "pod", "bong", "blog", "other"];
const KINDS = ["listings", "products"];
const LOCALES = ["uk", "ru"];
const PRODUCT_DEPTH = { hookah: 3, tobacco: 3, coal: 4, accessory: 4, bong: 4, pod: 4 };
const MAX_PATHS = 500;
const MAX_PATH_LENGTH = 2000;
const MAX_REDIRECTS = 5;
const CONCURRENCY = 2;
const REQUEST_TIMEOUT_MS = 60_000;
const SITEMAP_TIMEOUT_MS = 90_000;
const SLOW_MS = 8000;
const PAUSE_MS = 15_000;
const MAX_FAILURES_IN_A_ROW = 20;
const SAMPLE = 20;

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
    PRODUCT_DEPTH[section] === segments.length &&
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
    if (invalid.length) return { error: "BAD_PATHS", invalid: invalid.slice(0, SAMPLE) };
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

const served = (status) => (status >= 200 && status < 300) || status === 404;

const drain = async (body) => {
  if (!body) return;
  const reader = body.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
};

/** Follows redirects that stay on the site and reads the whole page, so a slow render counts as slow. */
const request = async (url, signal) => {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  const origin = new URL(url).origin;
  let current = url;
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": USER_AGENT },
      signal: deadline,
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location && hop < MAX_REDIRECTS) {
      await response.body?.cancel().catch(() => {});
      const next = new URL(location, current);
      if (next.origin !== origin) return { status: response.status, cache: "none" };
      current = next.href;
      continue;
    }
    await drain(response.body);
    return { status: response.status, cache: response.headers.get("x-vercel-cache") ?? "none" };
  }
};

const recordFailure = (run, path, status) => {
  run.requested += 1;
  run.failed += 1;
  if (run.failedSample.length < SAMPLE) run.failedSample.push({ path, status });
};

/**
 * Requests each path a few at a time. A failed or slow answer pauses every worker,
 * so a busy CMS behind the site is not pushed further; a long run of failures ends the run.
 */
const runWarm = async ({
  origin,
  paths,
  run,
  concurrency = CONCURRENCY,
  load = request,
  wait = sleep,
  now = Date.now,
  onServed,
}) => {
  const queue = [...paths];
  const awaitingRetry = new Map();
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
      if (failed && !awaitingRetry.has(path)) {
        awaitingRetry.set(path, answer.status);
        queue.push(path);
      } else {
        awaitingRetry.delete(path);
        if (failed) recordFailure(run, path, answer.status);
        else {
          run.requested += 1;
          onServed?.(path, startedAt);
          if (answer.status === 404) {
            run.missing += 1;
            if (run.missingSample.length < SAMPLE) run.missingSample.push(path);
          }
          run.cache[answer.cache] = (run.cache[answer.cache] ?? 0) + 1;
        }
      }
      failuresInARow = failed ? failuresInARow + 1 : 0;
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW && run.state === "running") {
        for (const [waiting, status] of awaitingRetry) recordFailure(run, waiting, status);
        awaitingRetry.clear();
        run.state = "aborted";
        run.controller.abort();
      }
      if (failed || now() - startedAt > SLOW_MS) {
        if (now() >= pausedUntil) run.pauses += 1;
        pausedUntil = Math.max(pausedUntil, now() + PAUSE_MS);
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
    error: run.error,
    failedSample: run.failedSample.map((entry) => ({ ...entry })),
    missingSample: [...run.missingSample],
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

const fetchSitemap = (url, signal) =>
  fetch(url, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.any([signal, AbortSignal.timeout(SITEMAP_TIMEOUT_MS)]),
  });

const readSitemap = async (origin, load, signal) => {
  const response = await load(`${origin}/sitemap.xml`, signal);
  if (!response.ok) throw new Error(`the sitemap answered HTTP ${response.status}`);
  return response.text();
};

const finish = (strapi, run, now) => {
  run.finishedAt = new Date(now()).toISOString();
  strapi.log.info(
    `Cache warm-up ${run.state}: ${run.requested} of ${run.total} pages, ${run.failed} failed, ${run.pauses} pauses`,
  );
};

const preparePaths = async (strapi, run, origin, selection, loadSitemap) => {
  if (selection.paths) return selection.paths;
  try {
    const [xml, compositeIds] = await Promise.all([
      readSitemap(origin, loadSitemap, run.controller.signal),
      readCompositeIds(strapi),
    ]);
    return filterSitemap(sitemapPaths(xml, origin), selection, compositeIds);
  } catch (error) {
    run.controller.abort();
    if (run.state === "running") strapi.log.warn(`Cache warm-up could not read the sitemap: ${error.message}`);
    return null;
  }
};

const fail = (run, error) => {
  if (run.state !== "running") return;
  run.state = "failed";
  run.error = error;
};

/** One run at a time per Strapi process; the sitemap is read and the pages requested in the background. */
const startWarm = (strapi, body, { load, wait, now = Date.now, loadSitemap = fetchSitemap } = {}) => {
  const current = runs.get(strapi);
  if (current?.state === "running") return { ok: false, error: "RUNNING", run: publicRun(current) };
  const origin = siteOrigin(strapi);
  if (!origin) return { ok: false, error: "NOT_CONFIGURED" };
  const parsed = parseSelection(body, origin);
  if (parsed.error) return { ok: false, ...parsed, error: parsed.error };
  const { selection } = parsed;

  const run = {
    id: randomUUID(),
    state: "running",
    error: null,
    selection: selection.paths ? { paths: selection.paths.length } : selection,
    total: selection.paths ? selection.paths.length : 0,
    requested: 0,
    failed: 0,
    missing: 0,
    pauses: 0,
    cache: {},
    failedSample: [],
    missingSample: [],
    startedAt: new Date(now()).toISOString(),
    finishedAt: null,
    controller: new AbortController(),
  };
  runs.set(strapi, run);

  run.done = (async () => {
    const paths = await preparePaths(strapi, run, origin, selection, loadSitemap);
    if (!paths) return fail(run, "SITEMAP_FAILED");
    if (!paths.length) return fail(run, "NOTHING_FOUND");
    if (run.state !== "running") return;
    const ordered = warmOrder(paths);
    run.total = ordered.length;
    strapi.log.info(`Cache warm-up started for ${run.total} pages`);
    await runWarm({ origin, paths: ordered, run, load, wait, now });
  })()
    .catch((error) => {
      if (run.state === "running") run.state = "aborted";
      run.controller.abort();
      strapi.log.warn(`Cache warm-up stopped: ${error.message}`);
    })
    .finally(() => finish(strapi, run, now));
  return { ok: true, run: publicRun(run) };
};

const warmStatus = (strapi) => publicRun(runs.get(strapi)) ?? null;

const stopWarm = (strapi, id) => {
  const run = runs.get(strapi);
  if (run?.state === "running" && (id === undefined || run.id === id)) {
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
  fetchSitemap,
  parseSelection,
  readCompositeIds,
  readSitemap,
  request,
  runWarm,
  siteOrigin,
  sitemapPaths,
  startWarm,
  stopWarm,
  warmIdle,
  warmOrder,
  warmStatus,
};
