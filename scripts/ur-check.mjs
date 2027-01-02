#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from "node:fs";

const usage = `Usage: node scripts/ur-check.mjs <start URL> [options]

  --targets a,b,c       Target paths or URLs
  --prefix /uk          Crawl prefix (default: start path, / for the whole site)
  --max 6000            Maximum pages to crawl
  --concurrency 4       Parallel requests
  --delay 0             Pause between requests per worker in ms
  --timeout 25000       Request timeout in ms
  --max-links 150       Threshold for unique internal links per page
  --crawl-params page   Query keys allowed in the graph, comma separated
  --also-host host      Treat these comma-separated hosts as the start origin
  --outside-limit 300   Maximum URLs to check for status only
  --product-pattern re  Product path pattern (default: final segment starts with digits and a dash)
  --baseline file.json  Compare against an earlier report
  --out ur-report.json  JSON report path

Exit codes: 0 no critical issues, 1 critical issues, 2 required checks incomplete or failed run.`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

const argv = process.argv.slice(2);
const opts = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--help") fail(usage);
  if (argv[i].startsWith("--")) {
    const key = argv[i].slice(2);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) fail(`Missing value for --${key}`);
    opts[key] = argv[++i];
  } else positional.push(argv[i]);
}
if (!positional[0]) fail(usage);

let start;
try {
  start = new URL(positional[0]);
} catch {
  fail("Invalid URL: " + positional[0]);
}
if (!["http:", "https:"].includes(start.protocol)) fail("Expected an HTTP or HTTPS URL");
start.hash = "";

function num(key, fallback, min = 0) {
  const value = Number(opts[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min) fail(`Invalid --${key} value`);
  return value;
}
const list = (k) =>
  (opts[k] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const MAX = num("max", 6000, 1);
const CONCURRENCY = Math.max(1, num("concurrency", 4));
const DELAY = num("delay", 0);
const MAX_LINKS = num("max-links", 150);
const OUTSIDE_LIMIT = num("outside-limit", 300);
const TIMEOUT = num("timeout", 25000);
const OUT = opts.out || "ur-report.json";
const CRAWL_PARAMS = new Set(opts["crawl-params"] ? list("crawl-params") : ["page"]);
const ALSO_HOSTS = new Set(list("also-host").map((host) => host.toLowerCase()));
let PRODUCT_RE;
try {
  PRODUCT_RE = new RegExp(opts["product-pattern"] || "/\\d+-[^/]+/?$");
} catch (e) {
  fail("Invalid --product-pattern: " + e.message);
}
const PREFIX = (opts.prefix || start.pathname).replace(/\/+$/, "") || "/";
const HEADERS = {
  "user-agent": "ur-check/1.0 (internal link audit of own site)",
  accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5"
};

const local = /^(?:localhost|.+\.localhost|127\..+|0\.0\.0\.0|\[::1\])$/.test(start.hostname);
const bare = start.hostname.replace(/^www\./, "");
const storeHost = "hookahstore.com.ua";
const store =
  bare === storeHost || (local && (ALSO_HOSTS.has(storeHost) || ALSO_HOSTS.has("www." + storeHost)));
const expectedEntry = bare === storeHost ? `https://${storeHost}/uk` : null;
const entryUrls = local
  ? [start.origin + "/"]
  : [`http://${bare}/`, `https://${bare}/`, `http://www.${bare}/`, `https://www.${bare}/`];
const isStoreVariant = (u) =>
  store && (u.hostname === "www." + storeHost || (u.hostname === storeHost && u.protocol === "http:"));
const allowedEntry = (u) => !u.username && !u.password && entryUrls.includes(u.origin + "/");
const storeIssues = new Map();

function normalize(href, base, kind) {
  let u;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  if (isStoreVariant(u)) {
    const issue = storeIssues.get(u.href) ?? { kinds: new Set(), sources: new Set() };
    issue.kinds.add(kind);
    issue.sources.add(short(base));
    storeIssues.set(u.href, issue);
  } else if (ALSO_HOSTS.has(u.host)) {
    u.protocol = start.protocol;
    u.hostname = start.hostname;
    u.port = start.port;
  }
  return u;
}
const sameSite = (u) => u.origin === start.origin;
const inScope = (u) =>
  sameSite(u) && (PREFIX === "/" || u.pathname === PREFIX || u.pathname.startsWith(PREFIX + "/"));
const crawlable = (u) => [...u.searchParams.keys()].every((k) => CRAWL_PARAMS.has(k));
const short = (url) => {
  try {
    const u = new URL(url);
    return u.origin === start.origin ? u.pathname + u.search : url;
  } catch {
    return url;
  }
};

const targetUrls = list("targets").map((t) => normalize(t, start.origin + "/", "target")?.href ?? t);

function readBaseline(path) {
  let data;
  try {
    const source = statSync(path);
    const output = statSync(OUT, { throwIfNoEntry: false });
    if (output && source.dev === output.dev && source.ino === output.ino)
      fail("Report would overwrite the baseline: " + path);
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail("Cannot open baseline or report: " + e.message);
  }
  const params = data?.meta?.options?.crawlParams;
  if (params !== undefined) {
    if (!Array.isArray(params) || !params.every((key) => typeof key === "string"))
      fail("Invalid --crawl-params in baseline: " + path);
    const keys = new Set(params.map((key) => key.trim()).filter(Boolean));
    if (keys.size !== CRAWL_PARAMS.size || [...keys].some((key) => !CRAWL_PARAMS.has(key)))
      fail("Incompatible --crawl-params in baseline: " + path);
  }
  const counts = ["htmlPages", "medianLinks", "weakPages", "linksToRedirects", "linksToBroken"];
  if (
    data?.meta?.prefix !== PREFIX ||
    data.meta.truncated ||
    (data.meta.baselineComplete ?? data.meta.complete ?? true) !== true ||
    data.summary?.statusOnlyChecked !== data.summary?.statusOnlyUrls ||
    !counts.every((key) => Number.isInteger(data.summary?.[key]) && data.summary[key] >= 0) ||
    !data.summary.htmlPages ||
    !Array.isArray(data.targets) ||
    !data.targets.every(
      (t) =>
        typeof t?.target === "string" &&
        Number.isFinite(t.prShare) &&
        t.prShare >= 0 &&
        t.prShare <= 1 &&
        (t.prRank === null || (Number.isInteger(t.prRank) && t.prRank > 0))
    )
  ) {
    fail("Invalid, incomplete or incompatible baseline: " + path);
  }
  for (const url of targetUrls) {
    if (!data.targets.some((t) => t.target === short(url))) fail("Missing baseline target: " + short(url));
  }
  return data;
}
const baseline = opts.baseline ? readBaseline(opts.baseline) : null;

const TOKEN =
  /<!--[\s\S]*?-->|<(script|style|noscript|template|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const c = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(c) && c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
function attrs(s) {
  const o = {};
  for (const m of s.matchAll(ATTR)) o[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return o;
}
const REGIONS = new Set(["nav", "header", "footer"]);
const regionOf = (stack) =>
  stack.includes("nav")
    ? "nav"
    : stack.includes("header")
      ? "header"
      : stack.includes("footer")
        ? "footer"
        : "content";

function parseHtml(html) {
  const out = { links: [], canonical: null, robots: [], hreflang: 0 };
  const stack = [];
  let a = null;
  let last = 0;
  const close = () => {
    const text = decode(a.text).replace(/\s+/g, " ").trim() || a.label.trim();
    out.links.push({
      href: a.href,
      nofollow: /\bnofollow\b/i.test(a.rel),
      region: a.region,
      text: text.slice(0, 80)
    });
    a = null;
  };
  for (const m of html.matchAll(TOKEN)) {
    if (a) a.text += html.slice(last, m.index);
    last = m.index + m[0].length;
    if (!m[3]) continue;
    const tag = m[3].toLowerCase();
    const closing = m[2] === "/";
    if (REGIONS.has(tag)) {
      if (closing) {
        const i = stack.lastIndexOf(tag);
        if (i >= 0) stack.length = i;
      } else stack.push(tag);
      continue;
    }
    if (tag === "a") {
      if (a) close();
      if (!closing) {
        const at = attrs(m[4]);
        if (at.href !== undefined)
          a = {
            href: at.href,
            rel: at.rel || "",
            region: regionOf(stack),
            text: "",
            label: at["aria-label"] || at.title || ""
          };
      }
      continue;
    }
    if (closing) continue;
    if (tag === "img" && a) {
      const at = attrs(m[4]);
      if (at.alt) a.text += " " + at.alt + " ";
    } else if (tag === "link") {
      const at = attrs(m[4]);
      const rel = (at.rel || "").toLowerCase();
      if (rel === "canonical" && at.href && !out.canonical) out.canonical = at.href;
      else if (rel === "alternate" && at.hreflang) out.hreflang++;
    } else if (tag === "meta") {
      const at = attrs(m[4]);
      if ((at.name || "").toLowerCase() === "robots") out.robots.push(at.content || "");
    }
  }
  if (a) close();
  return out;
}

const robotsDirectives = (value) =>
  value
    .toLowerCase()
    .replace(/\bmax-[\w-]+\s*:\s*[^,\s]+/g, "")
    .split(/[,\s:]+/);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function request(url) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: "manual",
        headers: HEADERS,
        signal: AbortSignal.timeout(TIMEOUT)
      });
      if ((res.status >= 500 || res.status === 429) && attempt === 0) {
        await res.body?.cancel();
        await sleep(1500);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      await sleep(800);
    }
  }
  throw lastErr ?? new Error("request failed");
}
const errText = (e) =>
  e?.name === "TimeoutError"
    ? "timeout"
    : e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.message || String(e);

async function load(url, depth) {
  const rec = {
    url,
    depth,
    status: 0,
    redirectTo: null,
    parsed: false,
    error: null,
    uniq: new Map(),
    aTotal: 0,
    byRegion: { nav: 0, header: 0, footer: 0, content: 0 },
    external: 0,
    nofollowInternal: 0,
    canonical: null,
    noindex: false,
    hreflang: 0
  };
  try {
    const res = await request(url);
    rec.status = res.status;
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      rec.redirectTo = normalize(loc, url, "redirect")?.href ?? null;
      await res.body?.cancel();
      return rec;
    }
    const type = res.headers.get("content-type") || "";
    if (res.status !== 200 || !/html/i.test(type)) {
      await res.body?.cancel();
      return rec;
    }
    const doc = parseHtml(await res.text());
    rec.parsed = true;
    rec.canonical = doc.canonical ? normalize(doc.canonical, url, "canonical")?.href ?? null : null;
    const robots = new Set([...doc.robots, res.headers.get("x-robots-tag") || ""].flatMap(robotsDirectives));
    rec.noindex = robots.has("noindex") || robots.has("none");
    const nofollow = robots.has("nofollow") || robots.has("none");
    rec.hreflang = doc.hreflang;
    for (const l of doc.links) {
      const u = normalize(l.href, url, "link");
      if (!u) continue;
      rec.aTotal++;
      if (!sameSite(u) && !isStoreVariant(u)) {
        rec.external++;
        continue;
      }
      const skip = nofollow || l.nofollow;
      if (skip) rec.nofollowInternal++;
      const key = u.href;
      if (key === url) continue;
      const prev = rec.uniq.get(key);
      // Prefer a followed anchor, then prefer content over navigation.
      if (!prev || (prev.nofollow && !skip)) {
        rec.uniq.set(key, { region: l.region, text: l.text, nofollow: skip });
      } else if (prev.nofollow === skip) {
        if (l.region === "content" && prev.region !== "content") {
          prev.region = "content";
          if (l.text) prev.text = l.text;
        }
        if (!prev.text && l.text) prev.text = l.text;
      }
    }
    for (const v of rec.uniq.values()) rec.byRegion[v.region]++;
  } catch (e) {
    rec.error = errText(e);
  }
  return rec;
}

async function pool(items, worker) {
  const results = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (i < items.length) {
        const index = i++;
        results[index] = await worker(items[index]);
        if (DELAY) await sleep(DELAY);
      }
    })
  );
  return results;
}

const pages = new Map();
const outside = new Map();
const t0 = Date.now();
const tty = process.stderr.isTTY;
let crawled = 0;
let truncated = false;
let level = [start.href];

console.error(`ur-check: ${start.href} · prefix ${PREFIX} · limit ${MAX} pages · ${CONCURRENCY} workers`);
for (let depth = 0; level.length; depth++) {
  const next = new Set();
  let batch = level;
  while (batch.length) {
    const pending = batch.slice(0, MAX - pages.size);
    if (pending.length < batch.length) truncated = true;
    const loaded = await pool(pending, async (url) => {
      const p = await load(url, depth);
      crawled++;
      if (tty) process.stderr.write(`\r  Crawled ${crawled} pages…   `);
      else if (crawled % 250 === 0) console.error(`  Crawled ${crawled} pages…`);
      return p;
    });

    // Process each level in discovery order, with redirects at the current depth.
    const same = new Set();
    for (const p of loaded) pages.set(p.url, p);
    for (const p of loaded) {
      if (p.redirectTo && !pages.has(p.redirectTo)) {
        const u = new URL(p.redirectTo);
        if (inScope(u) && crawlable(u)) same.add(p.redirectTo);
      }
      for (const [to, link] of p.uniq) {
        if (pages.has(to)) continue;
        const u = new URL(to);
        if (link.nofollow || !inScope(u) || !crawlable(u)) outside.set(to, (outside.get(to) || 0) + 1);
        else next.add(to);
      }
    }
    batch = [...same];
  }
  level = [...next].filter((url) => !pages.has(url));
}
if (tty) process.stderr.write("\r" + " ".repeat(50) + "\r");

const all = [...pages.values()];
const first = pages.get(start.href);
if (!first.parsed && !first.redirectTo) {
  fail(`Start page unavailable or not HTML: ${first.error || "HTTP " + first.status}`);
}

const statusOnly = [...outside].filter(([url]) => !pages.has(url)).sort((a, b) => b[1] - a[1]);
const outsideStatus = new Map();
const probeable = statusOnly.filter(([url]) => {
  const u = new URL(url);
  return sameSite(u) || (start.origin === `https://${storeHost}` && allowedEntry(u));
});
const outsideTop = probeable.slice(0, OUTSIDE_LIMIT).map(([url]) => url);
await pool(outsideTop, async (url) => {
  const rec = { url, status: 0, redirectTo: null, error: null };
  try {
    const res = await request(url);
    rec.status = res.status;
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc)
      rec.redirectTo = normalize(loc, url, "redirect")?.href ?? null;
    await res.body?.cancel();
  } catch (e) {
    rec.error = errText(e);
  }
  outsideStatus.set(url, rec);
});

const lookup = (url) => pages.get(url) || outsideStatus.get(url) || null;
function resolve(url) {
  let cur = url;
  const codes = [];
  for (let hop = 0; hop < 8; hop++) {
    const r = lookup(cur);
    if (!r || !r.redirectTo) return { final: cur, hops: codes.length, codes };
    codes.push(r.status);
    cur = r.redirectTo;
  }
  return { final: cur, hops: codes.length, codes, loop: true };
}

if (!pages.get(resolve(start.href).final)?.parsed)
  fail("Start URL did not reach an HTML page in the crawl prefix");

const nodes = all.filter((p) => p.status === 200 && p.parsed);
const nodeSet = new Set(nodes.map((p) => p.url));
const indexable = (p) =>
  p.status === 200 && p.parsed && !p.noindex && (!p.canonical || p.canonical === p.url);
const statusCount = {};
for (const p of all) {
  const k = p.error ? "request error" : String(p.status);
  statusCount[k] = (statusCount[k] || 0) + 1;
}

const toRedirect = new Map();
const toBroken = new Map();
const addProblem = (map, to, from, extra) => {
  const e = map.get(to) || { to, sources: 0, sample: [], ...extra };
  e.sources++;
  if (e.sample.length < 3) e.sample.push(short(from));
  map.set(to, e);
};
const inAll = new Map(nodes.map((p) => [p.url, new Set()]));
const inContent = new Map(nodes.map((p) => [p.url, new Set()]));
const anchors = new Map();
const edges = new Map();
let nofollowInternal = 0;
for (const p of nodes) {
  nofollowInternal += p.nofollowInternal;
  const targets = new Set();
  for (const [to, link] of p.uniq) {
    const r = lookup(to);
    if (r) {
      if (r.status >= 300 && r.status < 400) {
        const res = resolve(to);
        addProblem(toRedirect, to, p.url, { status: r.status, final: res.final, hops: res.hops });
      } else if (r.error || r.status >= 400) addProblem(toBroken, to, p.url, { status: r.error || r.status });
    }
    if (link.nofollow) continue;
    const final = resolve(to).final;
    if (!nodeSet.has(final) || final === p.url) continue;
    inAll.get(final).add(p.url);
    if (link.region === "content") inContent.get(final).add(p.url);
    if (link.text) {
      const m = anchors.get(final) || new Map();
      m.set(link.text, (m.get(link.text) || 0) + 1);
      anchors.set(final, m);
    }
    targets.add(final);
  }
  edges.set(p.url, [...targets]);
}

const N = nodes.length;
let pr = new Map(nodes.map((p) => [p.url, 1 / N]));
const D = 0.85;
for (let it = 0; it < 40 && N > 0; it++) {
  const nextPr = new Map(nodes.map((p) => [p.url, 0]));
  let dangling = 0;
  for (const p of nodes) {
    const out = edges.get(p.url);
    const share = pr.get(p.url);
    if (!out.length) {
      dangling += share;
      continue;
    }
    const part = share / out.length;
    for (const to of out) nextPr.set(to, nextPr.get(to) + part);
  }
  for (const p of nodes) nextPr.set(p.url, (1 - D) / N + D * (nextPr.get(p.url) + dangling / N));
  pr = nextPr;
}
const ranked = [...pr.entries()].sort((a, b) => b[1] - a[1]);
const rankOf = new Map(ranked.map(([u], i) => [u, i + 1]));

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const outCounts = nodes.map((p) => p.uniq.size);
const heavy = nodes.filter((p) => p.uniq.size > MAX_LINKS);
const regionMedian = Object.fromEntries(
  ["nav", "header", "footer", "content"].map((r) => [r, median(nodes.map((p) => p.byRegion[r]))])
);
const depthDist = {};
for (const p of nodes) depthDist[p.depth] = (depthDist[p.depth] || 0) + 1;
const deep = nodes.filter((p) => p.depth > 3);
const weak = nodes.filter((p) => p.url !== start.href && indexable(p) && inAll.get(p.url).size <= 1);
const weakProducts = weak.filter((p) => PRODUCT_RE.test(new URL(p.url).pathname));
const noCanonical = nodes.filter((p) => !p.canonical && !p.noindex);
const foreignCanonical = nodes.filter((p) => p.canonical && p.canonical !== p.url);
const noHreflang = nodes.filter((p) => !p.hreflang && !p.noindex);
const noindex = nodes
  .filter((p) => p.noindex)
  .map((p) => ({ url: p.url, inlinks: inAll.get(p.url).size }))
  .sort((a, b) => b.inlinks - a.inlinks);

const incomplete = [];
const unavailable = (p) => p.error || p.status === 429 || p.status === 403 || p.status >= 500;
if (truncated) incomplete.push(`Crawl capped by --max ${MAX}`);
const unreadable = all.filter(unavailable);
if (unreadable.length) incomplete.push(`Unavailable crawl URLs: ${unreadable.length}`);
const graphComplete = !incomplete.length;
if (probeable.length < statusOnly.length) {
  incomplete.push(
    `Noncanonical store URLs outside allowed origins, not requested: ${statusOnly.length - probeable.length}`
  );
}
if (outsideTop.length < probeable.length) {
  incomplete.push(`Checked ${outsideTop.length} of ${probeable.length} status-only URLs (--outside-limit)`);
}
const outsideErrors = [...outsideStatus.values()].filter(unavailable);
if (outsideErrors.length) incomplete.push(`Unavailable status-only URLs: ${outsideErrors.length}`);
const baselineComplete = !incomplete.length;

const sitemapSet = new Set();
const sitemapErrors = [];
let rootSitemapMissing = false;
async function readSitemap(url, level = 0, redirects = 0) {
  try {
    const res = await request(url);
    if (res.status !== 200) {
      await res.body?.cancel();
      const loc = res.headers.get("location");
      const dest = loc && normalize(loc, url, "redirect");
      if (res.status >= 300 && res.status < 400 && dest && sameSite(dest) && redirects < 7) {
        return readSitemap(dest.href, level, redirects + 1);
      }
      if (!level && !redirects && (res.status === 404 || res.status === 410)) rootSitemapMissing = true;
      throw new Error("HTTP " + res.status);
    }
    const xml = await res.text();
    const index = /<sitemapindex\b/i.test(xml);
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) =>
      normalize(decode(m[1]), url, "sitemap")
    );
    const entries = xml.match(index ? /<sitemap\b/gi : /<url\b/gi);
    const closed = index ? /<\/sitemapindex>/i : /<urlset\b[^>]*>[\s\S]*<\/urlset>/i;
    if (!locs.length || entries?.length > locs.length || !closed.test(xml)) {
      throw new Error("Empty or invalid sitemap");
    }
    if (index && level >= 2) throw new Error("Sitemap nesting limit reached");
    if (index && locs.length > 50) sitemapErrors.push(short(url) + ": more than 50 child sitemaps");
    for (const u of index ? locs.slice(0, 50) : locs) {
      if (!u || !sameSite(u)) throw new Error("Invalid or foreign location: " + (u?.href ?? "invalid URL"));
      if (index) await readSitemap(u.href, level + 1);
      else if (inScope(u)) sitemapSet.add(u.href);
    }
  } catch (e) {
    sitemapErrors.push(short(url) + ": " + errText(e));
  }
}
await readSitemap(start.origin + "/sitemap.xml");
if (!sitemapSet.size && !sitemapErrors.length) sitemapErrors.push("No URLs in the crawl prefix");
for (const message of sitemapErrors) incomplete.push("Sitemap: " + message);
const sitemapComplete = !sitemapErrors.length;
const orphanCheck = graphComplete && sitemapComplete;
const unreached = [...sitemapSet].filter((u) => !pages.has(u));
const orphans = orphanCheck ? unreached : [];
const notInSitemap = sitemapComplete
  ? nodes.filter((p) => indexable(p) && !new URL(p.url).search && !sitemapSet.has(p.url)).length
  : null;

async function chain(url) {
  const hops = [];
  let cur = url;
  for (let i = 0; i < 7; i++) {
    try {
      const res = await request(cur);
      await res.body?.cancel();
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        hops.push(res.status);
        const dest = local ? normalize(loc, cur, "redirect") : new URL(loc, cur);
        if (local && (!dest || !sameSite(dest))) throw new Error("Redirect leaves the local origin");
        if (!local && store && !allowedEntry(dest)) throw new Error("Redirect leaves the store origins");
        cur = dest.href;
        continue;
      }
      return { url, hops, final: cur, status: res.status };
    } catch (e) {
      return { url, hops, final: cur, status: 0, error: errText(e) };
    }
  }
  return { url, hops, final: cur, status: 0, error: "Redirect loop" };
}

const entry = [];
for (const u of entryUrls) entry.push(await chain(u));
const entryUnavailable = entry.filter(unavailable);
if (entryUnavailable.length) incomplete.push(`Unavailable entry URLs: ${entryUnavailable.length}`);
const requiredComplete =
  baselineComplete &&
  (sitemapComplete || (!store && rootSitemapMissing)) &&
  entryUnavailable.every(
    (e) => !store && e.error && !e.hops.length && new URL(e.url).hostname !== start.hostname
  );
const entryBad = entry.filter(
  (e) =>
    e.hops.some((c) => c !== 301 && c !== 308) ||
    e.hops.length > 2 ||
    (!unavailable(e) && (e.status !== 200 || (expectedEntry && e.final !== expectedEntry)))
);

const pct = (v) => (v * 100).toFixed(v * 100 < 0.1 ? 3 : 2) + "%";
const targets = targetUrls.map((url) => {
  const page = pages.get(url);
  const res = resolve(url);
  const node = nodeSet.has(res.final) ? pages.get(res.final) : null;
  const share = node ? pr.get(node.url) : 0;
  const top =
    node && anchors.get(node.url)
      ? [...anchors.get(node.url).entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([text, n]) => ({ text, n }))
      : [];
  const problems = [];
  if (!page) problems.push("Not reached by the crawl");
  else if (page.redirectTo) problems.push(`Redirect ${page.status} to ${short(res.final)}`);
  else if (page.error) problems.push("Request error: " + page.error);
  else if (page.status !== 200) problems.push("HTTP " + page.status);
  else if (!node) problems.push("Not an HTML page");
  if (node?.noindex) problems.push("noindex");
  if (node && !node.canonical) problems.push("Missing canonical");
  if (node?.canonical && node.canonical !== node.url)
    problems.push("Different canonical: " + short(node.canonical));
  return {
    target: short(url),
    url,
    status: page ? page.status : node ? 200 : 0,
    depth: node ? node.depth : null,
    inlinks: node ? inAll.get(node.url).size : 0,
    contentInlinks: node ? inContent.get(node.url).size : 0,
    prShare: share,
    prRank: node ? rankOf.get(node.url) : null,
    timesAverage: node ? +(share * N).toFixed(1) : 0,
    outLinks: node ? node.uniq.size : 0,
    anchors: top,
    problems
  };
});

const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const out = [];
const say = (s = "") => out.push(s);
function listUp(arr, fn, limit = 8) {
  arr.slice(0, limit).forEach((x) => say("     " + fn(x)));
  if (arr.length > limit) say(`     … ${fmt(arr.length - limit)} more (full list in ${OUT})`);
}

const critical = [];
const warnings = [];
const entryScope = local ? "local" : "public";
const complete = !incomplete.length;
const medianLinks = median(outCounts);
const maxLinks = outCounts.length ? Math.max(...outCounts) : 0;
const date = new Date().toISOString();
say(`ur-check · ${start.href} · prefix ${PREFIX} · ${date}`);
say(`Crawled ${fmt(all.length)} pages in ${Math.round((Date.now() - t0) / 1000)} s`);
say(
  "HTTP responses: " +
    Object.entries(statusCount)
      .sort()
      .map(([k, v]) => `${k} — ${fmt(v)}`)
      .join(" · ")
);
if (!complete) {
  say(
    requiredComplete
      ? "Warnings for unavailable optional checks:"
      : "Incomplete coverage. Treat the results as provisional."
  );
  listUp(incomplete, (reason) => reason);
}
say();

say(
  `1. Entry redirects (${local ? "local root only, public entries unchecked" : "public HTTP, HTTPS and www roots"})`
);
for (const e of entry) {
  const route = [e.url, ...e.hops, short(e.final)].join(" → ");
  say(`     ${route} (${e.error || "HTTP " + e.status}, hops: ${e.hops.length})`);
}
if (entryBad.length) {
  critical.push(
    `Expected HTTP 200${expectedEntry ? " at " + expectedEntry : ""} after at most two 301/308 redirects: ${entryBad.map((e) => e.url).join(", ")}`
  );
}
say();

const redirectList = [...toRedirect.values()].sort((a, b) => b.sources - a.sources);
say(`2. Internal links to redirects: ${fmt(redirectList.length)} URLs`);
listUp(
  redirectList,
  (x) =>
    `${short(x.to)} → ${x.status} → ${short(x.final)} · hops: ${x.hops} · sources: ${fmt(x.sources)} (e.g. ${x.sample[0]})`
);
if (redirectList.length) critical.push(`Internal links to redirects: ${redirectList.length} URLs`);
const noncanonicalStoreUrls = [...storeIssues]
  .map(([url, { kinds, sources }]) => ({
    url,
    kinds: [...kinds].sort(),
    sources: sources.size,
    sample: [...sources].sort().slice(0, 3),
    status: lookup(url)?.status ?? null
  }))
  .sort((a, b) => a.url.localeCompare(b.url));
if (noncanonicalStoreUrls.length) {
  const message = `Noncanonical store URLs: ${noncanonicalStoreUrls.length}`;
  critical.push(message);
  say(message);
  listUp(noncanonicalStoreUrls, ({ url, status, kinds, sample }) => {
    const result = status === null ? "not requested" : status ? "HTTP " + status : "request failed";
    return `${url} · ${result} · ${kinds.join(", ")} (e.g. ${sample[0]})`;
  });
}
say();

const brokenList = [...toBroken.values()].sort((a, b) => b.sources - a.sources);
const gone = brokenList.filter((x) => x.status === 410);
const broken = brokenList.filter((x) => x.status !== 410);
say(
  `3. Internal links to broken pages (4XX/5XX): ${fmt(broken.length)} URLs · gone (410): ${fmt(gone.length)} URLs`
);
listUp(broken, (x) => `${short(x.to)} · ${x.status} · sources: ${fmt(x.sources)} (e.g. ${x.sample[0]})`);
listUp(gone, (x) => `${short(x.to)} · 410 · sources: ${fmt(x.sources)} · remove the links`, 5);
if (broken.length) critical.push(`Internal links to broken pages: ${broken.length} URLs`);
if (gone.length) warnings.push(`Internal links to gone pages (410): ${gone.length} URLs`);
say();

say(
  `4. Missing canonical: ${fmt(noCanonical.length)} · different canonical: ${fmt(foreignCanonical.length)} · noindex: ${fmt(noindex.length)} · missing hreflang: ${fmt(noHreflang.length)} · internal nofollow links: ${fmt(nofollowInternal)}`
);
listUp(foreignCanonical, (p) => `${short(p.url)} → canonical ${short(p.canonical)}`, 5);
listUp(
  noindex.filter((x) => x.inlinks > 50),
  (x) => `noindex with ${fmt(x.inlinks)} referring pages: ${short(x.url)}`,
  5
);
if (noCanonical.length) warnings.push(`Pages without canonical: ${noCanonical.length}`);
if (foreignCanonical.length) warnings.push(`Pages with a different canonical: ${foreignCanonical.length}`);
if (noHreflang.length && noHreflang.length < nodes.length - noindex.length)
  warnings.push(`Pages missing hreflang: ${noHreflang.length}`);
if (nofollowInternal) warnings.push(`Internal nofollow links: ${nofollowInternal}`);
say();

say(
  `5. Unique internal links per page: median ${fmt(medianLinks)} · maximum ${fmt(maxLinks)} · above ${MAX_LINKS}: ${fmt(heavy.length)} of ${fmt(N)} pages`
);
say(
  `     Regional medians: nav ${regionMedian.nav} · header ${regionMedian.header} · footer ${regionMedian.footer} · content ${regionMedian.content}`
);
if (heavy.length > N / 2)
  warnings.push(`Most pages have over ${MAX_LINKS} unique links (median ${medianLinks})`);
say();

say(
  "6. Click depth: " +
    Object.entries(depthDist)
      .map(([d, n]) => `${d} — ${fmt(n)}`)
      .join(" · ") +
    ` · deeper than 3: ${fmt(deep.length)}`
);
if (deep.length) warnings.push(`Pages deeper than 3 clicks: ${deep.length}`);
say();

say(
  `7. Weak indexable pages with at most one referring page: ${fmt(weak.length)} · products: ${fmt(weakProducts.length)}`
);
listUp(weak, (p) => `${short(p.url)} · referring pages: ${inAll.get(p.url).size}`, 5);
if (weak.length) warnings.push(`Weak pages with at most one referring page: ${weak.length}`);
say();

say(
  `8. Sitemap: ${fmt(sitemapSet.size)} URLs found in scope · orphans: ${orphanCheck ? fmt(orphans.length) : "unknown"} · indexable pages missing from sitemap: ${notInSitemap === null ? "unknown" : fmt(notInSitemap)}`
);
listUp(orphans, (u) => short(u), 5);
if (orphans.length) warnings.push(`Sitemap orphans: ${orphans.length}`);
say();

if (targets.length) {
  say("9. Target pages");
  for (const t of targets) {
    const old = baseline?.targets.find((b) => b.target === t.target);
    const was = old ? ` [was ${pct(old.prShare)}, #${old.prRank ?? "—"}]` : "";
    say(`   ${t.target}`);
    say(
      `     HTTP ${t.status || "—"} · depth ${t.depth ?? "—"} · referring pages ${fmt(t.inlinks)} (content ${fmt(t.contentInlinks)}) · outgoing links ${fmt(t.outLinks)}`
    );
    say(
      `     Internal PageRank share ${pct(t.prShare)} · #${t.prRank ?? "—"} of ${fmt(N)} · ×${t.timesAverage} average${was}`
    );
    if (t.anchors.length) say("     Anchors: " + t.anchors.map((a) => `“${a.text}” ${fmt(a.n)}`).join(" · "));
    if (t.problems.length) {
      say("     Problems: " + t.problems.join(", "));
      critical.push(`${t.target}: ${t.problems.join(", ")}`);
    }
    if (t.inlinks && !t.contentInlinks)
      warnings.push(`${t.target}: no content links, only navigation, header or footer links`);
  }
  say();
}

say("10. Top 15 pages by internal PageRank");
ranked.slice(0, 15).forEach(([u, v], i) => {
  say(
    `     ${String(i + 1).padStart(2)}. ${pct(v).padStart(7)}  ${short(u)}${pages.get(u).noindex ? "  (noindex)" : ""}`
  );
});
say();

if (baseline) {
  const b = baseline.summary;
  say(
    `Baseline ${opts.baseline}: HTML pages ${b.htmlPages} → ${N} · median links ${b.medianLinks} → ${medianLinks} · weak pages ${b.weakPages} → ${weak.length} · redirects ${b.linksToRedirects} → ${redirectList.length} · broken links ${b.linksToBroken} → ${broken.length}`
  );
  if (b.htmlPages !== N) warnings.push("PageRank graph size differs from the baseline");
  say();
}
if (critical.length) say(`Critical issues (${critical.length}):`);
else if (requiredComplete) say("No critical issues.");
critical.forEach((c) => say("  ✗ " + c));
if (warnings.length) {
  say(`Warnings (${warnings.length}):`);
  warnings.forEach((w) => say("  ! " + w));
}
const report = {
  meta: {
    start: start.href,
    prefix: PREFIX,
    date,
    pagesCrawled: all.length,
    truncated,
    complete,
    baselineComplete,
    entryScope,
    expectedEntry,
    options: {
      max: MAX,
      maxLinks: MAX_LINKS,
      crawlParams: [...CRAWL_PARAMS],
      alsoHost: [...ALSO_HOSTS],
      outsideLimit: OUTSIDE_LIMIT
    }
  },
  summary: {
    statusCount,
    htmlPages: N,
    medianLinks,
    maxLinks,
    pagesOverMaxLinks: heavy.length,
    regionMedian,
    depthDist,
    deepPages: deep.length,
    weakPages: weak.length,
    weakProducts: weakProducts.length,
    linksToRedirects: redirectList.length,
    noncanonicalStoreUrls: noncanonicalStoreUrls.length,
    linksToBroken: broken.length,
    linksToGone: gone.length,
    noCanonical: noCanonical.length,
    foreignCanonical: foreignCanonical.length,
    noindex: noindex.length,
    noHreflang: noHreflang.length,
    nofollowInternal,
    sitemapUrls: sitemapComplete ? sitemapSet.size : null,
    orphans: orphanCheck ? orphans.length : null,
    notInSitemap,
    statusOnlyUrls: statusOnly.length,
    statusOnlyChecked: outsideStatus.size
  },
  incomplete,
  sitemap: [...sitemapSet],
  unverifiedSitemapUrls: orphanCheck ? [] : unreached,
  critical,
  warnings: [...incomplete, ...warnings],
  entry,
  targets,
  linksToRedirects: redirectList,
  noncanonicalStoreUrls,
  linksToBroken: broken,
  linksToGone: gone,
  foreignCanonical: foreignCanonical.map((p) => ({ url: p.url, canonical: p.canonical })),
  noCanonical: noCanonical.map((p) => p.url),
  noindex,
  orphans,
  weakPages: weak.map((p) => ({
    url: p.url,
    inlinks: inAll.get(p.url).size,
    from: [...inAll.get(p.url)][0] || null
  })),
  pages: nodes
    .map((p) => ({
      url: p.url,
      depth: p.depth,
      inlinks: inAll.get(p.url).size,
      contentInlinks: inContent.get(p.url).size,
      links: p.uniq.size,
      nav: p.byRegion.nav,
      content: p.byRegion.content,
      pr: +pr.get(p.url).toFixed(8),
      rank: rankOf.get(p.url),
      noindex: p.noindex
    }))
    .sort((a, b) => a.rank - b.rank)
};
try {
  writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log(out.join("\n"));
  console.log(`\nFull report: ${OUT}`);
} catch (e) {
  fail("Cannot save report: " + e.message);
}
process.exitCode = critical.length ? 1 : requiredComplete ? 0 : 2;
