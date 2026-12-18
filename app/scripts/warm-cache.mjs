import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HELP = `Requests every page of the sitemap so that visitors and crawlers find it cached.

Usage:
  node scripts/warm-cache.mjs [options]

Pages are requested from the shallowest path down, a few at a time. A slow or
failed answer pauses every worker, so a busy CMS is not pushed further.

Options:
  --origin <url>       site to warm (default https://hookahstore.com.ua)
  --concurrency <n>    parallel requests (default 4)
  --budget <minutes>   stop starting requests after this long (default 30)
  --limit <n>          warm only the first n pages
  --help

Exits with 1 when the sitemap cannot be read, when the site stops answering,
or when more than 2% of the pages fail. A page fails when its answer is not
2xx, 3xx or 404.
`;

const USER_AGENT = "hookahstore-cache-warmer";
const REQUEST_TIMEOUT_MS = 60_000;
const SLOW_MS = 8000;
const PAUSE_MS = 15_000;
const MAX_FAILURES_IN_A_ROW = 20;
const MAX_FAILED_SHARE = 0.02;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const sitemapPaths = (xml) =>
  [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(([, loc]) => {
    const url = new URL(loc.replaceAll("&amp;", "&"));
    return url.pathname + url.search;
  });

const depth = (path) => path.split("/").filter(Boolean).length;

export const warmOrder = (paths) =>
  [...new Set(paths)]
    .map((path, index) => ({ path, index }))
    .sort((a, b) => depth(a.path) - depth(b.path) || a.index - b.index)
    .map(({ path }) => path);

const served = (status) => (status >= 200 && status < 400) || status === 404;

const request = async (url) => {
  const response = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  await response.body?.cancel();
  return {
    status: response.status,
    cache: response.headers.get("x-vercel-cache") ?? "none"
  };
};

export const warm = async ({
  origin,
  paths,
  concurrency = 4,
  budgetMs = Infinity,
  load = request,
  wait = sleep,
  now = Date.now,
  log = () => {}
}) => {
  const startedAt = now();
  const queue = [...paths];
  const retried = new Set();
  const result = {
    total: paths.length,
    requested: 0,
    cache: {},
    missing: [],
    failed: [],
    slowest: [],
    pauses: 0,
    aborted: false
  };
  let pausedUntil = 0;
  let failuresInARow = 0;

  const pause = () => {
    if (now() < pausedUntil) return;
    pausedUntil = now() + PAUSE_MS;
    result.pauses += 1;
  };

  const worker = async () => {
    while (queue.length && !result.aborted) {
      if (now() - startedAt > budgetMs) return;
      if (now() < pausedUntil) {
        await wait(pausedUntil - now());
        continue;
      }
      const path = queue.shift();
      const requestedAt = now();
      let answer;
      try {
        answer = await load(origin + path);
      } catch (error) {
        answer = { status: 0, cache: "none", error: String(error) };
      }
      const ms = now() - requestedAt;
      const failed = !served(answer.status);
      if (failed && !retried.has(path)) {
        retried.add(path);
        queue.push(path);
      } else {
        result.requested += 1;
        if (failed) result.failed.push({ path, status: answer.status });
        else if (answer.status === 404) result.missing.push(path);
        if (!failed) {
          result.cache[answer.cache] = (result.cache[answer.cache] ?? 0) + 1;
          result.slowest.push({ path, ms });
          result.slowest.sort((a, b) => b.ms - a.ms).splice(10);
        }
        if (result.requested % 500 === 0) {
          log(`${result.requested}/${result.total} pages requested`);
        }
      }
      failuresInARow = failed ? failuresInARow + 1 : 0;
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) result.aborted = true;
      if (failed || ms > SLOW_MS) pause();
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  result.left = result.total - result.requested;
  result.seconds = Math.round((now() - startedAt) / 1000);
  result.ok =
    !result.aborted &&
    result.failed.length <= result.requested * MAX_FAILED_SHARE;
  return result;
};

export const report = (result) =>
  [
    `Requested ${result.requested} of ${result.total} pages in ${result.seconds} s`,
    `Cache before the request: ${
      Object.entries(result.cache)
        .map(([state, count]) => `${state} ${count}`)
        .join(", ") || "no answers"
    }`,
    result.left && !result.aborted
      ? `Out of time with ${result.left} pages left`
      : "",
    result.aborted ? "Stopped: the site kept failing" : "",
    result.pauses ? `Paused ${result.pauses} times for slow answers` : "",
    result.missing.length
      ? `404 from the sitemap (${result.missing.length}): ${result.missing.slice(0, 20).join(", ")}`
      : "",
    result.failed.length
      ? `Failed (${result.failed.length}): ${result.failed
          .slice(0, 20)
          .map(({ path, status }) => `${path} ${status || "no answer"}`)
          .join(", ")}`
      : "",
    `Slowest: ${result.slowest
      .map(({ path, ms }) => `${path} ${(ms / 1000).toFixed(1)} s`)
      .join(", ")}`
  ]
    .filter(Boolean)
    .join("\n");

const main = async () => {
  const { values } = parseArgs({
    options: {
      origin: { type: "string", default: "https://hookahstore.com.ua" },
      concurrency: { type: "string", default: "4" },
      budget: { type: "string", default: "30" },
      limit: { type: "string" },
      help: { type: "boolean" }
    }
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const origin = values.origin.replace(/\/$/, "");
  const count = (name) => {
    const value = Number(values[name]);
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`--${name} must be a whole number above zero`);
    }
    return value;
  };
  const concurrency = count("concurrency");
  const budget = count("budget");
  const limit = values.limit === undefined ? undefined : count("limit");
  const sitemap = await fetch(`${origin}/sitemap.xml`, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!sitemap.ok) throw new Error(`Sitemap answered ${sitemap.status}`);
  const ordered = warmOrder(sitemapPaths(await sitemap.text()));
  if (!ordered.length) throw new Error("The sitemap has no pages");
  const paths = ordered.slice(0, limit);
  const result = await warm({
    origin,
    paths,
    concurrency,
    budgetMs: budget * 60_000,
    log: console.log
  });
  console.log(report(result));
  if (!result.ok) process.exitCode = 1;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
