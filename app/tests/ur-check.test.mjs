import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(
  new URL("../../scripts/ur-check.mjs", import.meta.url)
);
const exec = promisify(execFile);
const sitemap = (...urls) =>
  `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;

async function fixture(t, routes) {
  const dir = await mkdtemp(join(tmpdir(), "ur-check-"));
  const requests = [];
  const server = createServer((req, res) => {
    const url = (req.headers["x-fixture-origin"] ?? origin) + req.url;
    requests.push(url);
    const reply = routes[url] ?? routes[req.url];
    const route = (Array.isArray(reply) ? reply.shift() : reply) ?? {
      status: 404
    };
    if (route === "disconnect") return res.destroy();
    const {
      status = 200,
      headers,
      canonical = url,
      body,
      delay = 0
    } = typeof route === "string" ? { body: route } : route;
    const xml = req.url.endsWith(".xml");
    res.writeHead(status, {
      "content-type": xml ? "application/xml" : "text/html",
      ...headers
    });
    const head =
      !xml && canonical ? `<link rel="canonical" href="${canonical}">` : "";
    setTimeout(() => res.end(head + (body ?? "")), delay);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });

  // Route even public HTTP and HTTPS entry probes to the loopback fixture.
  await writeFile(
    join(dir, "loopback.mjs"),
    `
    const send = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      if (url.origin === "${origin}") return send(input, options);
      if (options?.redirect !== "manual") throw new Error("Unsafe public redirect");
      return send("${origin}" + url.pathname + url.search, {
        ...options,
        headers: { ...options.headers, "x-fixture-origin": url.origin }
      });
    };
  `
  );
  let sequence = 0;
  async function run(start, ...args) {
    const output = `report-${++sequence}.json`;
    const command = [
      "--import",
      "./loopback.mjs",
      cli,
      new URL(start, origin).href
    ];
    if (!args.includes("--out")) command.push("--out", output);
    const {
      code = 0,
      stdout,
      stderr
    } = await exec(process.execPath, [...command, ...args], {
      cwd: dir,
      timeout: 10_000
    }).catch((error) => error);
    const json = await readFile(join(dir, output), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    return { code, stdout, stderr, output, report: json && JSON.parse(json) };
  }
  return { origin, dir, requests, run };
}

for (const locale of ["uk", "ru"]) {
  test(`the /${locale} crawl keeps aliases, page queries and PageRank stable across workers`, async (t) => {
    const root = "/" + locale;
    const other = locale === "uk" ? "/ru" : "/uk";
    const category = `${root}/catalog`;
    const product = `${category}/1-item`;
    const page = `${category}?page=2`;
    const alias = "https://shop.test";
    const { run, origin, requests } = await fixture(t, {
      "/": { status: 308, headers: { location: "/uk" } },
      [root]: `<nav><a href="${category}">Menu</a></nav>
        <a href="${alias}${category}#top">Cups &amp; bowls</a>
        <a href="${product}">Product</a><a href="${other}">Language</a>
        <script>const template = '<a href="/missing">Ignore</a>'</script>`,
      [other]: '<a href="/missing">Outside the prefix</a>',
      [category]: {
        canonical: alias + category,
        body: '<a href="?page=2">Next</a><a href="?sort=price">Sort</a>',
        delay: 20
      },
      [category + "?sort=price"]: "",
      [product]: `<header><a href="${category}">Category</a></header><a href="${page}">More</a>`,
      [page]: `<a href="${category}">Back</a><a href="${product}">Item</a>`,
      "/sitemap.xml": `<sitemapindex><sitemap><loc>${alias}/items.xml</loc></sitemap></sitemapindex>`,
      "/items.xml": sitemap(
        ...[root, other, category, product].map((path) => alias + path)
      )
    });
    const args = ["--also-host", "shop.test", "--targets", alias + category];
    const before = await run(root, ...args);
    assert.equal(before.code, 0, before.stderr + before.stdout);
    const {
      summary,
      targets: [target],
      pages,
      meta
    } = before.report;
    assert.equal(summary.htmlPages, 4);
    assert.equal(summary.sitemapUrls, 3);
    assert.equal(summary.notInSitemap, 0);
    assert.equal(summary.orphans, 0);
    assert.equal(summary.weakPages, 0);
    assert.deepEqual(summary.depthDist, { 0: 1, 1: 2, 2: 1 });
    assert.equal(target.target, category);
    assert.equal(target.depth, 1);
    assert.equal(target.inlinks, 3);
    assert.equal(target.contentInlinks, 2);
    assert.ok(target.anchors.some(({ text }) => text === "Cups & bowls"));
    assert.ok(Math.abs(target.prShare - 0.32456140350877183) < 1e-14);
    assert.equal(pages.find((p) => p.url === origin + page).pr, 0.41017621);
    assert.equal(meta.entryScope, "local");
    assert.equal(meta.complete, true);
    assert.ok(requests.every((url) => new URL(url).origin === origin));
    const after = await run(
      root,
      ...args,
      "--prefix",
      root,
      "--concurrency",
      "1",
      "--baseline",
      before.output
    );
    assert.equal(after.code, 0, after.stderr + after.stdout);
    assert.match(after.stdout, /was 32\.46%/);
    assert.match(after.stdout, /baseline/i);
    after.report.meta.date = meta.date;
    assert.deepEqual(after.report, before.report);
  });
}

test("baseline comparisons require equivalent known crawl parameters across origins", async (t) => {
  const routes = {
    "/": "",
    "/uk":
      '<a href="/uk/bong">Bong</a><a href="?page=2">Page</a><a href="?sort=name">Sort</a>',
    "/uk/bong": '<a href="/uk">Home</a>',
    "/uk?page=2": '<a href="/uk/bong">Bong</a>',
    "/uk?sort=name": '<a href="/uk">Home</a>',
    "/sitemap.xml": sitemap("/uk", "/uk/bong")
  };
  const first = await fixture(t, routes);
  const second = await fixture(t, routes);
  const target = ["/uk", "--targets", "/uk/bong"];
  const before = await first.run(...target);
  assert.equal(before.code, 0);
  const baseline = ["--baseline", join(first.dir, before.output)];
  const incompatible = await second.run(
    ...target,
    ...baseline,
    "--crawl-params",
    "sort"
  );
  assert.equal(incompatible.code, 2);
  assert.match(incompatible.stderr, /crawl-params/i);
  assert.doesNotMatch(incompatible.stdout, /\[was /);
  assert.equal(second.requests.length, 0);
  assert.equal((await second.run(...target, ...baseline)).code, 0);
  const both = await first.run(...target, "--crawl-params", "page,sort");
  const equivalent = await second.run(
    ...target,
    "--baseline",
    join(first.dir, both.output),
    "--crawl-params",
    " sort, page,sort "
  );
  assert.equal(equivalent.code, 0, equivalent.stderr);
  assert.match(equivalent.stdout, /\[was /);
});

test("robots metadata and headers keep directive values separate from index and follow rules", async (t) => {
  const link = '<a href="/uk/target">Target</a>';
  const meta = (content) => `<meta name="robots" content="${content}">`;
  const cases = {
    image: { body: meta("index, follow, max-image-preview:none") + link },
    space: { body: meta("index follow MAX-image-preview: none") + link },
    none: { body: meta("none") + link },
    separate: { body: meta("index, follow") + meta("noindex nofollow") + link },
    header: {
      body: meta("index, max-image-preview:none") + link,
      headers: { "x-robots-tag": "googlebot: noindex follow" }
    },
    "header-nofollow": {
      body: meta("index, follow") + link,
      headers: { "x-robots-tag": "max-image-preview: none, nofollow" }
    },
    "header-none": { body: link, headers: { "x-robots-tag": "none" } }
  };
  const paths = Object.keys(cases).map((name) => "/uk/" + name);
  const { run } = await fixture(t, {
    "/": "",
    "/uk": paths.map((path) => `<a href="${path}">Case</a>`).join(""),
    ...Object.fromEntries(
      Object.entries(cases).map(([name, entry]) => ["/uk/" + name, entry])
    ),
    "/uk/target": "",
    "/sitemap.xml": sitemap("/uk", ...paths, "/uk/target")
  });
  const { code, report } = await run("/uk", "--targets", "/uk/target");
  assert.equal(code, 0);
  assert.deepEqual(
    report.noindex.map(({ url }) => new URL(url).pathname).sort(),
    ["/uk/header", "/uk/header-none", "/uk/none", "/uk/separate"]
  );
  assert.equal(report.summary.nofollowInternal, 4);
  assert.equal(report.targets[0].inlinks, 3);
});

const storeHost = "hookahstore.com.ua";
const shop = "https://" + storeHost;
const httpShop = "http://" + storeHost;
const wwwShop = "https://www." + storeHost;
const shopRoutes = () => ({
  "/": { status: 308, headers: { location: shop + "/uk" } },
  "/uk": {
    canonical: shop + "/uk",
    body: `<a href="${shop}/uk/bong">Bong</a>`
  },
  "/uk/bong": { canonical: shop + "/uk/bong" },
  "/sitemap.xml": sitemap(shop + "/uk", shop + "/uk/bong")
});

for (const local of [true, false]) {
  const mode = local ? "local alias" : "public HTTPS";
  const args = local ? ["/uk", "--also-host", storeHost] : [shop + "/uk"];
  test(`${mode}: HTTP and www links fail without inventing redirects or contacting unrelated origins`, async (t) => {
    const routes = shopRoutes();
    const { requests, run, origin } = await fixture(t, routes);
    const control = await run(...args, "--targets", shop + "/uk/bong");
    assert.equal(control.code, 0, control.stderr + control.stdout);
    assert.equal(control.report.targets[0].inlinks, 1);
    const http = httpShop + "/uk/bong";
    const www = wwwShop + "/uk/bong?sort=price";
    const port = httpShop + ":8080/uk/bong";
    routes["/uk"].body += `<a href="${http}#part">HTTP</a>
      <a rel="nofollow" href="${www}">WWW</a><a href="${port}">Other port</a>`;
    routes[http] = { status: 308, headers: { location: shop + "/uk/bong" } };
    routes[www] = "";
    const { code, report, stdout } = await run(...args);
    assert.equal(code, 1);
    assert.match(stdout, /noncanonical store/i);
    assert.equal(report.summary.noncanonicalStoreUrls, 3);
    const issues = new Map(
      report.noncanonicalStoreUrls.map((issue) => [issue.url, issue])
    );
    assert.equal(issues.get(http).status, local ? null : 308);
    assert.equal(issues.get(www).status, local ? null : 200);
    assert.equal(issues.get(port).status, null);
    assert.equal(report.summary.statusOnlyUrls, 3);
    assert.equal(report.summary.statusOnlyChecked, local ? 0 : 2);
    assert.equal(report.meta.baselineComplete, false);
    assert.deepEqual(issues.get(http).kinds, ["link"]);
    assert.deepEqual(issues.get(http).sample, ["/uk"]);
    assert.deepEqual(
      report.linksToRedirects.map(({ to }) => to),
      local ? [] : [http]
    );
    assert.equal(requests.includes(port), false);
    if (local) {
      assert.ok(requests.every((url) => new URL(url).origin === origin));
      assert.match(stdout, /not requested/i);
    }
  });

  test(`${mode}: a noncanonical store canonical fails even without a target`, async (t) => {
    const routes = shopRoutes();
    routes["/uk"].canonical = httpShop + "/uk";
    routes["/uk/bong"].canonical = wwwShop + "/uk/bong";
    const { requests, run, origin } = await fixture(t, routes);
    const { code, report } = await run(...args);
    assert.equal(code, 1);
    assert.deepEqual(
      report.foreignCanonical.map(({ canonical }) => canonical),
      [httpShop + "/uk", wwwShop + "/uk/bong"]
    );
    assert.deepEqual(report.linksToRedirects, []);
    assert.equal(report.summary.noncanonicalStoreUrls, 2);
    assert.ok(
      report.noncanonicalStoreUrls.every(
        (issue) => issue.status === null && issue.kinds.includes("canonical")
      )
    );
    if (local)
      assert.ok(requests.every((url) => new URL(url).origin === origin));
  });
}

test("public entry checks allow two permanent hops within store origins and stop at a foreign redirect", async (t) => {
  const routes = shopRoutes();
  const wwwHttpRoot = "http://www." + storeHost + "/";
  routes[wwwHttpRoot] = { status: 301, headers: { location: wwwShop + "/" } };
  const { run, requests } = await fixture(t, routes);
  const two = await run(shop + "/uk");
  assert.equal(two.code, 0);
  assert.deepEqual(
    two.report.entry.find((e) => e.url === wwwHttpRoot).hops,
    [301, 308]
  );
  routes[wwwShop + "/"] = { status: 308, headers: { location: shop + "/" } };
  const three = await run(shop + "/uk");
  assert.equal(three.code, 1);
  assert.deepEqual(
    three.report.entry.find((e) => e.url === wwwHttpRoot).hops,
    [301, 308, 308]
  );
  const other = "https://elsewhere.test/uk";
  routes[wwwShop + "/"].headers.location = other;
  const blocked = await run(shop + "/uk");
  assert.equal(blocked.code, 2);
  assert.equal(blocked.report.meta.complete, false);
  assert.equal(requests.includes(other), false);
});

test("local store aliases preserve bad sitemap and redirect destinations, including status-only responses", async (t) => {
  const routes = shopRoutes();
  const http = httpShop + "/uk/old";
  const www = wwwShop + "/uk/sorted";
  const badMap = "http://www." + storeHost + "/items.xml";
  routes["/uk"].body +=
    '<a href="/uk/old">Old</a><a href="/uk/sorted?sort=price">Sorted</a>';
  routes["/uk/old"] = { status: 301, headers: { location: http } };
  routes["/uk/sorted?sort=price"] = { status: 308, headers: { location: www } };
  routes["/sitemap.xml"] =
    `<sitemapindex><sitemap><loc>${badMap}</loc></sitemap></sitemapindex>`;
  routes["/items.xml"] = sitemap(shop + "/uk");
  const { run, requests, origin } = await fixture(t, routes);
  const { code, report } = await run(
    "/uk",
    "--also-host",
    `${storeHost},www.${storeHost}`
  );
  assert.equal(code, 1);
  assert.deepEqual(
    report.linksToRedirects.map(({ final }) => final).sort(),
    [http, www].sort()
  );
  assert.equal(report.summary.sitemapUrls, null);
  assert.equal(report.meta.complete, false);
  assert.deepEqual(
    report.noncanonicalStoreUrls.map(({ url }) => url).sort(),
    [badMap, http, www].sort()
  );
  assert.ok(
    requests.every(
      (url) => new URL(url).origin === origin && !url.endsWith("/items.xml")
    )
  );
});

test("an ordinary site's HTTP and www aliases still map to its local origin", async (t) => {
  const { requests, origin, run } = await fixture(t, {
    "/": "",
    "/uk": '<a href="http://shop.test/uk/bong">Bong</a>',
    "/uk/bong": { canonical: "https://www.shop.test/uk/bong" },
    "/sitemap.xml": sitemap(
      "http://www.shop.test/uk",
      "https://shop.test/uk/bong"
    )
  });
  const { code, report } = await run(
    "/uk",
    "--also-host",
    "shop.test,www.shop.test",
    "--targets",
    "/uk/bong"
  );
  assert.equal(code, 0);
  assert.equal(report.targets[0].inlinks, 1);
  assert.ok(requests.every((url) => new URL(url).origin === origin));
});

test("a foreign canonical warns on any page and fails the target check", async (t) => {
  const { run, origin } = await fixture(t, {
    "/": "",
    "/uk": '<a href="/uk/coal">Coal</a>',
    "/uk/coal": { canonical: "https://foreign.test/uk/coal" },
    "/sitemap.xml": sitemap("/uk", "/uk/coal")
  });
  const { code, report } = await run("/uk", "--targets", "/uk/coal");
  assert.equal(code, 1);
  assert.deepEqual(report.foreignCanonical, [
    { url: origin + "/uk/coal", canonical: "https://foreign.test/uk/coal" }
  ]);
  assert.match(report.targets[0].problems.join(" "), /canonical/);
  const other = await run("/uk");
  assert.equal(other.code, 0);
  assert.deepEqual(other.report.foreignCanonical, report.foreignCanonical);
  assert.match(other.report.warnings.join(" "), /canonical/i);
  assert.match(other.stdout, /Warnings.*canonical/is);
});

test("only followed sources and their own regions and anchors count, independently of sitemap orphans", async (t) => {
  const { run, origin } = await fixture(t, {
    "/": "",
    "/uk": `<nav><a href="/uk/1-cup">Cup</a></nav>
      <a href="/uk/1-cup" rel="nofollow">Ignored</a>
      <a href="/uk/guide">Guide</a><a href="/uk/other">Other</a>`,
    "/uk/guide": '<a rel="ugc nofollow" href="/uk/1-cup">Ignored</a>',
    "/uk/other":
      '<meta name="robots" content="nofollow"><a href="/uk/1-cup">Ignored</a>',
    "/uk/1-cup": "",
    "/sitemap.xml": sitemap("/uk", "/uk/1-cup", "/uk/orphan")
  });
  const { code, report } = await run("/uk", "--targets", "/uk/1-cup");
  assert.equal(code, 0);
  const [target] = report.targets;
  assert.equal(target.inlinks, 1);
  assert.equal(target.contentInlinks, 0);
  assert.deepEqual(target.anchors, [{ text: "Cup", n: 1 }]);
  assert.equal(report.summary.weakProducts, 1);
  assert.deepEqual(
    report.weakPages.find((p) => p.url.endsWith("1-cup")),
    {
      url: origin + "/uk/1-cup",
      inlinks: 1,
      from: origin + "/uk"
    }
  );
  assert.deepEqual(report.orphans, [origin + "/uk/orphan"]);
});

test("redirects, missing URLs, nofollow links to gone pages and non-indexable targets stay visible", async (t) => {
  const { run, origin } = await fixture(t, {
    "/": "",
    "/uk": `<a href="/uk/old">Old</a><a href="/uk/missing">Missing</a>
      <a rel="nofollow" href="/uk/gone">Gone</a><a href="/uk/asset">Asset</a>`,
    "/uk/old": { status: 301, headers: { location: "/uk/new" } },
    "/uk/new": { headers: { "x-robots-tag": "noindex" } },
    "/uk/gone": { status: 410 },
    "/uk/asset": { headers: { "content-type": "text/plain" } },
    "/sitemap.xml": sitemap("/uk")
  });
  const { code, report } = await run("/uk", "--targets", "/uk/new,/uk/asset");
  assert.equal(code, 1);
  assert.equal(report.linksToRedirects[0].final, origin + "/uk/new");
  assert.equal(report.linksToBroken[0].status, 404);
  assert.equal(report.linksToGone[0].status, 410);
  assert.equal(report.targets[0].depth, 1);
  assert.deepEqual(report.targets[0].problems, ["noindex"]);
  assert.match(report.targets[1].problems.join(" "), /HTML/);
  assert.equal(report.summary.weakPages, 0);
});

test("limits and unreadable sitemap children cannot pass or fabricate orphans", async (t) => {
  const routes = {
    "/": "",
    "/uk": '<a href="/uk/cup">Cup</a><a href="/ru">Other</a>',
    "/uk/cup": "",
    "/ru": "",
    "/sitemap.xml": sitemap("/uk", "/uk/cup")
  };
  const { run, origin } = await fixture(t, routes);
  const capped = await run("/uk", "--max", "1");
  assert.equal(capped.code, 2);
  assert.equal(capped.report.meta.truncated, true);
  assert.equal(capped.report.meta.complete, false);
  assert.ok(
    capped.report.warnings.some((warning) => warning.includes("--max"))
  );
  assert.equal(capped.report.summary.orphans, null);
  assert.deepEqual(capped.report.unverifiedSitemapUrls, [origin + "/uk/cup"]);
  const partial = await run("/uk", "--outside-limit", "0");
  assert.equal(partial.code, 2);
  assert.equal(partial.report.meta.complete, false);
  assert.equal(partial.report.meta.baselineComplete, false);
  assert.match(partial.stdout, /outside-limit/);
  const rejected = await run("/uk", "--baseline", partial.output);
  assert.equal(rejected.code, 2);
  assert.match(rejected.stderr, /incomplete.*baseline/i);
  routes["/sitemap.xml"] =
    "<sitemapindex><sitemap><loc>/missing.xml</loc></sitemap></sitemapindex>";
  const missing = await run("/uk");
  assert.equal(missing.code, 2);
  assert.equal(missing.report.summary.orphans, null);
  assert.match(missing.stdout, /missing\.xml/);
});

test("a partial URL set cannot certify sitemap coverage", async (t) => {
  const { run } = await fixture(t, {
    "/": "",
    "/uk": "",
    "/sitemap.xml":
      "<urlset><url><loc>/uk</loc></url><url><loc></loc></url></urlset>"
  });
  const { code, report } = await run("/uk");
  assert.equal(code, 2);
  assert.equal(report.meta.complete, false);
  assert.equal(report.summary.sitemapUrls, null);
  assert.equal(report.summary.orphans, null);
});

test("missing www and root sitemap warn on other sites without invalidating the graph", async (t) => {
  const args = ["https://elsewhere.test/uk", "--targets", "/uk"];
  const routes = {
    "/": "",
    "/uk": "",
    "http://www.elsewhere.test/": "disconnect",
    "https://www.elsewhere.test/": "disconnect"
  };
  const { run } = await fixture(t, routes);
  const before = await run(...args);
  assert.equal(before.code, 0, before.stderr + before.stdout);
  assert.equal(before.report.meta.complete, false);
  assert.equal(before.report.meta.baselineComplete, true);
  assert.equal(before.report.summary.sitemapUrls, null);
  assert.equal(before.report.summary.orphans, null);
  assert.match(before.report.warnings.join(" "), /sitemap.*404/i);
  assert.match(before.report.warnings.join(" "), /entry.*2/i);
  assert.match(before.stdout, /orphans: unknown/);
  delete routes["http://www.elsewhere.test/"];
  delete routes["https://www.elsewhere.test/"];
  routes["/sitemap.xml"] = sitemap("/uk");
  const after = await run(...args, "--baseline", before.output);
  assert.equal(after.code, 0, after.stderr);
  assert.match(after.stdout, /was 100\.00%/);
});

test("a local store alias requires a sitemap but the comparison needs only the graph and statuses", async (t) => {
  const routes = { "/": "", "/uk": "" };
  const { run } = await fixture(t, routes);
  const args = ["/uk", "--also-host", "hookahstore.com.ua"];
  const before = await run(...args);
  assert.equal(before.code, 2);
  assert.equal(before.report.meta.complete, false);
  assert.match(before.stdout, /sitemap\.xml.*404/);
  routes["/sitemap.xml"] = sitemap("/uk");
  const after = await run(...args, "--baseline", before.output);
  assert.equal(after.code, 0, after.stderr);
  assert.match(after.stdout, /Baseline /);
});

test("blocked checks stay incomplete and missing crawl or status responses prevent comparison", async (t) => {
  const start = "https://elsewhere.test/uk";
  const www = "https://www.elsewhere.test/";
  const routes = {
    "/": "",
    "/uk": '<a href="/uk/cup">Cup</a><a href="/ru">Other</a>',
    "/uk/cup": "",
    "/ru": "",
    "/sitemap.xml": sitemap("/uk", "/uk/cup")
  };
  const { run } = await fixture(t, routes);
  for (const [path, code, comparison] of [
    ["/uk/cup", 1, 2],
    ["/ru", 1, 2],
    ["/sitemap.xml", 2, 0],
    [www, 2, 0]
  ]) {
    const saved = routes[path];
    routes[path] = { status: 403 };
    const before = await run(start);
    routes[path] = saved;
    assert.equal(before.code, code, path);
    assert.equal(before.report.meta.complete, false);
    const after = await run(start, "--baseline", before.output);
    assert.equal(after.code, comparison, path);
    if (comparison === 2) assert.match(after.stderr, /incomplete.*baseline/i);
  }
});

test("store entry redirects and the sitemap recover from a transient failure", async (t) => {
  const store = "https://hookahstore.com.ua";
  const www = "https://www.hookahstore.com.ua/";
  const redirect = { status: 308, headers: { location: store + "/uk" } };
  const { run, requests } = await fixture(t, {
    "/": redirect,
    [www]: [{ status: 429 }, redirect],
    "/uk": "",
    "/sitemap.xml": [{ status: 503 }, sitemap("/uk")]
  });
  const { code, report } = await run(store + "/uk");
  assert.equal(code, 0);
  assert.equal(report.meta.complete, true);
  assert.equal(report.summary.sitemapUrls, 1);
  assert.deepEqual(report.entry.find((e) => e.url === www).hops, [308]);
  assert.equal(requests.filter((url) => url === www).length, 2);
  assert.equal(requests.filter((url) => url.endsWith(".xml")).length, 2);
});

test("public store roots require permanent redirects to HTTPS /uk even when crawling /ru", async (t) => {
  const store = "https://hookahstore.com.ua";
  const routes = {
    "/": { status: 308, headers: { location: store + "/uk" } },
    "/uk": "",
    "/ru": "",
    "/sitemap.xml": sitemap("/ru")
  };
  const { run, requests } = await fixture(t, routes);
  const good = await run(store + "/ru");
  assert.equal(good.code, 0);
  assert.equal(good.report.meta.entryScope, "public");
  assert.equal(good.report.entry.length, 4);
  assert.ok(good.report.entry.every((e) => e.final === store + "/uk"));
  for (const location of [store + "/ru", "http://hookahstore.com.ua/uk"]) {
    routes["/"].headers.location = location;
    assert.equal((await run(store + "/ru")).code, 1);
  }
  routes["/"] = { status: 302, headers: { location: store + "/uk" } };
  assert.equal((await run(store + "/ru")).code, 1);
  routes["/"] = "";
  assert.equal((await run("https://elsewhere.test/ru")).code, 0);
  const www = "https://www.hookahstore.com.ua/";
  routes["/"] = { status: 308, headers: { location: store + "/uk" } };
  routes[www] = "disconnect";
  requests.length = 0;
  const unavailable = await run(store + "/ru");
  assert.equal(unavailable.code, 2);
  assert.equal(unavailable.report.meta.complete, false);
  assert.equal(requests.filter((url) => url === www).length, 2);
});

test("invalid baselines, failed writes and unavailable starts exit with a visible run error", async (t) => {
  const { run, dir } = await fixture(t, {
    "/": "",
    "/uk": "",
    "/sitemap.xml": sitemap("/uk")
  });
  for (const body of ["{", "{}", '{"targets":[],"summary":{}}']) {
    await writeFile(join(dir, "bad.json"), body);
    const invalid = await run("/uk", "--baseline", "bad.json");
    assert.equal(invalid.code, 2);
    assert.match(invalid.stderr, /baseline/i);
  }
  const failed = await run("/uk", "--out", ".");
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /report/i);
  assert.equal((await run("/missing")).code, 2);
});

test("baseline comparison preserves the original file and rejects incomplete or unrelated evidence", async (t) => {
  const { run, dir } = await fixture(t, {
    "/": "",
    "/uk": '<a href="/uk/cup">Cup</a>',
    "/uk/cup": "",
    "/sitemap.xml": sitemap("/uk", "/uk/cup")
  });
  const before = await run("/uk", "--targets", "/uk/cup");
  const overwritten = await run(
    "/uk",
    "--baseline",
    before.output,
    "--out",
    "./" + before.output
  );
  assert.equal(overwritten.code, 2);
  assert.match(overwritten.stderr, /baseline/i);
  assert.deepEqual(
    JSON.parse(await readFile(join(dir, before.output), "utf8")),
    before.report
  );
  const legacy = structuredClone(before.report);
  legacy.meta = { prefix: "/uk", truncated: false };
  delete legacy.summary.statusOnlyUrls;
  delete legacy.summary.statusOnlyChecked;
  await writeFile(join(dir, "legacy.json"), JSON.stringify(legacy));
  assert.equal((await run("/uk", "--baseline", "legacy.json")).code, 0);
  const partial = await run("/uk", "--max", "1");
  assert.equal((await run("/uk", "--baseline", partial.output)).code, 2);
  assert.equal(
    (await run("/uk", "--baseline", before.output, "--targets", "/uk")).code,
    2
  );
});
