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
    const url = req.headers["x-fixture-origin"] + req.url;
    requests.push(url);
    const route = routes[req.url] ?? { status: 404 };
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
      return send("${origin}" + url.pathname + url.search, {
        ...options,
        redirect: "manual",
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

test("a matching path on a foreign canonical origin fails the target check", async (t) => {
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
  assert.match(partial.stdout, /outside-limit/);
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

test("public store roots require permanent redirects to HTTPS /uk even when crawling /ru", async (t) => {
  const store = "https://hookahstore.com.ua";
  const routes = {
    "/": { status: 308, headers: { location: store + "/uk" } },
    "/uk": "",
    "/ru": "",
    "/sitemap.xml": sitemap("/ru")
  };
  const { run } = await fixture(t, routes);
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
  routes["/"] = "disconnect";
  const unavailable = await run(store + "/ru");
  assert.equal(unavailable.code, 2);
  assert.equal(unavailable.report.meta.complete, false);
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
  const partial = await run("/uk", "--max", "1");
  assert.equal((await run("/uk", "--baseline", partial.output)).code, 2);
  assert.equal(
    (await run("/uk", "--baseline", before.output, "--targets", "/uk")).code,
    2
  );
});
