import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";
import { createOrderFixtures } from "./order-fixtures.mjs";
import { adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  MAX_PATHS,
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
} = require("../src/storefront/warm.js");

const ORIGIN = "https://shop.example";
const IDS = new Set(["HK-1", "TB 7", "AC-3"]);

const sitemap = (origin, paths) =>
  `<?xml version="1.0"?><urlset>${paths
    .map((path) => `<url><loc>${origin}${path.replaceAll("&", "&amp;")}</loc></url>`)
    .join("")}</urlset>`;

const SITEMAP_PATHS = [
  "/uk",
  "/ru",
  "/uk/hookah",
  "/uk/hookah/alpha",
  "/uk/hookah/alpha/HK-1",
  "/ru/hookah/alpha/HK-1",
  "/uk/tobacco/beta/TB%207",
  "/uk/accessory/bowls/gamma/AC-3",
  "/uk/pod/pod-systemy/kyiv",
  "/uk/hookah?page=2",
  "/uk/blog/how-to-pack",
  "/uk/delivery-payment",
];

describe("reading the sitemap", () => {
  test("keeps the site's own addresses with their query and drops others", () => {
    const xml = sitemap(ORIGIN, ["/uk/hookah?page=2&sort=new", "/uk"]) +
      "<url><loc>https://elsewhere.example/uk</loc></url><url><loc>not a url</loc></url>";
    assert.deepEqual(sitemapPaths(xml, ORIGIN), ["/uk/hookah?page=2&sort=new", "/uk"]);
  });

  test("tells products from listings by the product's composite ID, per section and language", () => {
    const described = Object.fromEntries(SITEMAP_PATHS.map((path) => [path, describePath(path, IDS)]));
    assert.deepEqual(described["/uk/hookah/alpha/HK-1"], { locale: "uk", section: "hookah", kind: "products" });
    assert.deepEqual(described["/ru/hookah/alpha/HK-1"], { locale: "ru", section: "hookah", kind: "products" });
    assert.deepEqual(described["/uk/tobacco/beta/TB%207"], { locale: "uk", section: "tobacco", kind: "products" });
    assert.deepEqual(described["/uk/accessory/bowls/gamma/AC-3"], {
      locale: "uk",
      section: "accessory",
      kind: "products",
    });
    assert.deepEqual(described["/uk/hookah/alpha"], { locale: "uk", section: "hookah", kind: "listings" });
    assert.deepEqual(described["/uk/pod/pod-systemy/kyiv"], { locale: "uk", section: "pod", kind: "listings" });
    assert.deepEqual(described["/uk/hookah?page=2"], { locale: "uk", section: "hookah", kind: "listings" });
    assert.deepEqual(described["/uk/blog/how-to-pack"], { locale: "uk", section: "blog", kind: "listings" });
    assert.deepEqual(described["/ru"], { locale: "ru", section: "other", kind: "listings" });
    assert.deepEqual(described["/uk/delivery-payment"], { locale: "uk", section: "other", kind: "listings" });
  });

  test("filters by kind, section and language together", () => {
    assert.deepEqual(
      filterSitemap(SITEMAP_PATHS, { kinds: ["products"], sections: ["hookah"], locales: ["uk"] }, IDS),
      ["/uk/hookah/alpha/HK-1"]
    );
    assert.deepEqual(
      filterSitemap(SITEMAP_PATHS, { kinds: ["listings"], sections: ["hookah", "other"], locales: ["uk"] }, IDS),
      ["/uk", "/uk/hookah", "/uk/hookah/alpha", "/uk/hookah?page=2", "/uk/delivery-payment"]
    );
  });

  test("warms shallow pages first and each page once", () => {
    assert.deepEqual(warmOrder(["/uk/hookah/alpha", "/uk", "/uk/hookah", "/uk"]), [
      "/uk",
      "/uk/hookah",
      "/uk/hookah/alpha",
    ]);
  });
});

describe("parseSelection", () => {
  test("an empty choice means every kind, section and language", () => {
    assert.deepEqual(parseSelection({}, ORIGIN).selection, {
      kinds: ["listings", "products"],
      sections: ["hookah", "tobacco", "coal", "accessory", "pod", "bong", "blog", "other"],
      locales: ["uk", "ru"],
    });
  });

  test("unknown values are refused and empty lists ask for a choice", () => {
    assert.equal(parseSelection({ sections: ["hookah", "cars"] }, ORIGIN).error, "BAD_SELECTION");
    assert.equal(parseSelection({ kinds: "products" }, ORIGIN).error, "BAD_SELECTION");
    assert.equal(parseSelection({ locales: [] }, ORIGIN).error, "NOTHING_SELECTED");
  });

  test("addresses are full URLs of the site or paths, deduplicated", () => {
    assert.deepEqual(
      parseSelection({ paths: [`${ORIGIN}/uk/hookah?page=2`, " /uk/hookah?page=2 ", "", "/ru"] }, ORIGIN).selection,
      { paths: ["/uk/hookah?page=2", "/ru"] }
    );
  });

  test("addresses of another site or plain text are listed back", () => {
    const result = parseSelection(
      { paths: ["/uk", "https://elsewhere.example/uk", "uk/hookah", "javascript:alert(1)", "//elsewhere.example/x"] },
      ORIGIN
    );
    assert.equal(result.error, "BAD_PATHS");
    assert.deepEqual(result.invalid, [
      "https://elsewhere.example/uk",
      "uk/hookah",
      "javascript:alert(1)",
      "//elsewhere.example/x",
    ]);
  });

  test("blank or oversized address lists are refused", () => {
    assert.equal(parseSelection({ paths: [" ", ""] }, ORIGIN).error, "NOTHING_SELECTED");
    assert.equal(parseSelection({ paths: "/uk" }, ORIGIN).error, "BAD_PATHS");
    const many = Array.from({ length: MAX_PATHS + 1 }, (_, index) => `/uk/${index}`);
    assert.deepEqual(parseSelection({ paths: many }, ORIGIN), { error: "TOO_MANY_PATHS", limit: MAX_PATHS });
  });
});

const clock = () => {
  let time = 0;
  return {
    now: () => time,
    wait: async (ms) => {
      time += ms;
    },
    advance: (ms) => {
      time += ms;
    },
  };
};

const newRun = () => ({
  state: "running",
  requested: 0,
  failed: 0,
  missing: 0,
  pauses: 0,
  cache: {},
  failedSample: [],
  controller: new AbortController(),
});

describe("runWarm", () => {
  test("counts cache states, retries a failure once and keeps 404s apart", async () => {
    const run = newRun();
    const seen = [];
    const answers = { "/a": [{ status: 200, cache: "HIT" }], "/b": [{ status: 502 }, { status: 502 }], "/c": [{ status: 404 }] };
    const { now, wait } = clock();
    await runWarm({
      origin: ORIGIN,
      paths: ["/a", "/b", "/c"],
      run,
      concurrency: 1,
      now,
      wait,
      load: async (url) => {
        seen.push(url);
        const path = url.slice(ORIGIN.length);
        return { cache: "MISS", ...answers[path].shift() };
      },
    });
    assert.deepEqual(seen, [`${ORIGIN}/a`, `${ORIGIN}/b`, `${ORIGIN}/c`, `${ORIGIN}/b`]);
    assert.equal(run.state, "done");
    assert.equal(run.requested, 3);
    assert.equal(run.failed, 1);
    assert.equal(run.missing, 1);
    assert.deepEqual(run.cache, { HIT: 1, MISS: 1 });
    assert.deepEqual(run.failedSample, [{ path: "/b", status: 502 }]);
    assert.ok(run.pauses >= 1);
  });

  test("a slow answer pauses every worker before the next request", async () => {
    const run = newRun();
    const c = clock();
    const startedAt = [];
    await runWarm({
      origin: ORIGIN,
      paths: ["/slow", "/next"],
      run,
      concurrency: 1,
      now: c.now,
      wait: c.wait,
      load: async (url) => {
        startedAt.push(c.now());
        if (url.endsWith("/slow")) c.advance(9000);
        return { status: 200, cache: "MISS" };
      },
    });
    assert.equal(run.pauses, 1);
    assert.ok(startedAt[1] - startedAt[0] >= 9000 + 15_000);
  });

  test("a long run of failures ends the run as aborted", async () => {
    const run = newRun();
    const { now, wait } = clock();
    const paths = Array.from({ length: 40 }, (_, index) => `/p${index}`);
    await runWarm({ origin: ORIGIN, paths, run, concurrency: 2, now, wait, load: async () => ({ status: 503 }) });
    assert.equal(run.state, "aborted");
    assert.ok(run.requested < paths.length);
  });

  test("a stopped run sends no further requests", async () => {
    const run = newRun();
    let calls = 0;
    await runWarm({
      origin: ORIGIN,
      paths: ["/a", "/b", "/c"],
      run,
      concurrency: 1,
      load: async () => {
        calls += 1;
        run.state = "stopped";
        return { status: 200, cache: "MISS" };
      },
    });
    assert.equal(calls, 1);
    assert.equal(run.state, "stopped");
  });
});

const fakeStrapi = ({ siteUrl = ORIGIN, ids = [...IDS] } = {}) => ({
  config: { get: (key, fallback) => (key === "storefront.siteUrl" ? siteUrl : fallback) },
  db: { query: () => ({ findMany: async () => ids.map((compositeId) => ({ compositeId })) }) },
  log: { info: () => {}, warn: () => {} },
});

const sitemapResponse = (body, status = 200) => async () => ({
  ok: status === 200,
  status,
  text: async () => body,
});

describe("startWarm", () => {
  test("warms the chosen sitemap pages in the background and reports progress", async () => {
    const strapi = fakeStrapi();
    const seen = [];
    const result = await startWarm(
      strapi,
      { kinds: ["products"], locales: ["uk"] },
      {
        loadSitemap: sitemapResponse(sitemap(ORIGIN, SITEMAP_PATHS)),
        load: async (url) => {
          seen.push(url.slice(ORIGIN.length));
          return { status: 200, cache: "MISS" };
        },
      }
    );
    assert.equal(result.ok, true);
    assert.equal(result.run.total, 3);
    assert.equal(result.run.state, "running");
    await warmIdle(strapi);
    assert.deepEqual(seen.sort(), ["/uk/accessory/bowls/gamma/AC-3", "/uk/hookah/alpha/HK-1", "/uk/tobacco/beta/TB%207"]);
    const status = warmStatus(strapi);
    assert.equal(status.state, "done");
    assert.equal(status.requested, 3);
    assert.ok(status.finishedAt);
    assert.equal("controller" in status, false);
  });

  test("one run at a time, and a stop ends the current one", async () => {
    const strapi = fakeStrapi();
    let release;
    const gate = new Promise((done) => {
      release = done;
    });
    const load = async (_url, signal) => {
      await Promise.race([gate, new Promise((done) => signal.addEventListener("abort", done))]);
      return { status: 200, cache: "MISS" };
    };
    const first = await startWarm(strapi, { paths: ["/uk", "/ru", "/uk/hookah"] }, { load });
    assert.equal(first.ok, true);
    assert.deepEqual(first.run.selection, { paths: 3 });
    const second = await startWarm(strapi, { paths: ["/uk"] }, { load });
    assert.equal(second.error, "RUNNING");
    assert.equal(second.run.id, first.run.id);
    assert.equal(stopWarm(strapi).state, "stopped");
    await warmIdle(strapi);
    release();
    assert.equal(warmStatus(strapi).state, "stopped");
    assert.ok(warmStatus(strapi).requested < 3);
    assert.equal((await startWarm(strapi, { paths: ["/uk"] }, { load: async () => ({ status: 200 }) })).ok, true);
    await warmIdle(strapi);
  });

  test("reports settings, sitemap and empty choices without starting", async () => {
    assert.equal((await startWarm(fakeStrapi({ siteUrl: "" }), {})).error, "NOT_CONFIGURED");
    assert.equal((await startWarm(fakeStrapi({ siteUrl: "ftp://x" }), {})).error, "NOT_CONFIGURED");
    const failing = fakeStrapi();
    assert.equal(
      (await startWarm(failing, {}, { loadSitemap: sitemapResponse("", 500) })).error,
      "SITEMAP_FAILED"
    );
    assert.equal(warmStatus(failing), null);
    assert.equal(
      (await startWarm(fakeStrapi(), { sections: ["bong"] }, { loadSitemap: sitemapResponse(sitemap(ORIGIN, SITEMAP_PATHS)) }))
        .error,
      "NOTHING_FOUND"
    );
    const bad = await startWarm(fakeStrapi(), { paths: ["https://elsewhere.example/"] });
    assert.deepEqual(bad, { ok: false, error: "BAD_PATHS", invalid: ["https://elsewhere.example/"] });
  });
});

describe("cache warm-up in a running Strapi", () => {
  let site;
  let app;
  let strapi;
  let admin;
  let product;
  const requests = [];

  before(async () => {
    site = createServer((request, response) => {
      requests.push(request.url);
      if (request.url === "/sitemap.xml") {
        response.writeHead(200, { "content-type": "application/xml" });
        response.end(sitemap(site.origin, ["/uk", "/uk/coal", `/uk/coal/brand/${product.compositeId}`]));
        return;
      }
      response.writeHead(200, { "x-vercel-cache": "MISS" });
      response.end("ok");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    site.origin = `http://127.0.0.1:${site.address().port}`;
    app = await startStrapi({ name: "storefront_warm", listen: true, env: { STOREFRONT_SITE_URL: site.origin } });
    strapi = app.strapi;
    product = await createOrderFixtures(strapi).createProduct({ name: `Warm ${randomUUID()}` });
    admin = await adminClient(strapi, app.url);
  });
  beforeEach(() => {
    requests.length = 0;
  });
  after(async () => {
    if (strapi) stopWarm(strapi);
    await app?.stop();
    await new Promise((done) => site?.close(done));
  });

  test("refuses requests without an admin session or the product permission", async () => {
    for (const method of ["GET", "POST", "DELETE"]) {
      assert.equal((await fetch(`${app.url}/storefront/warm`, { method })).status, 401, method);
    }
    const role = await strapi.service("admin::role").create({ name: `no-products-${randomUUID()}`, description: "" });
    const limited = await adminClient(strapi, app.url, { role: role.id });
    assert.equal((await limited("POST", "/storefront/warm", {})).status, 403);
    assert.equal(requests.length, 0);
  });

  test("an admin warms only products and reads the result", async () => {
    const started = await admin("POST", "/storefront/warm", { kinds: ["products"] });
    assert.equal(started.status, 200);
    assert.equal(started.body.data.ok, true);
    assert.equal(started.body.data.run.total, 1);
    await warmIdle(strapi);
    const { body } = await admin("GET", "/storefront/warm");
    assert.equal(body.data.state, "done");
    assert.deepEqual(body.data.cache, { MISS: 1 });
    assert.deepEqual(requests, ["/sitemap.xml", `/uk/coal/brand/${product.compositeId}`]);
  });

  test("an admin warms chosen addresses and can stop a run", async () => {
    const started = await admin("POST", "/storefront/warm", { paths: [`${site.origin}/uk/coal`, "/uk"] });
    assert.equal(started.body.data.ok, true);
    const stopped = await admin("DELETE", "/storefront/warm");
    assert.equal(stopped.status, 200);
    assert.ok(["stopped", "done"].includes(stopped.body.data.state));
    await warmIdle(strapi);
    assert.ok(requests.every((path) => ["/uk", "/uk/coal"].includes(path)));
  });
});
