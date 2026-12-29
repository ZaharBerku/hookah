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
  request,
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

  test("a filter whose last segment looks like a product ID stays a listing", () => {
    const ids = new Set(["21-35-sm", "HK-1"]);
    assert.equal(describePath("/uk/bong/bonhy/21-35-sm", ids).kind, "listings");
    assert.equal(describePath("/uk/bong/bonhy/brand/21-35-sm", ids).kind, "products");
    assert.equal(describePath("/uk/hookah/alpha/type/HK-1", ids).kind, "listings");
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
  missingSample: [],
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
    assert.deepEqual(run.missingSample, ["/c"]);
    assert.ok(run.pauses >= 1);
  });

  test("names each answered path with the start of the request that was answered, and none that failed", async () => {
    const run = newRun();
    const c = clock();
    const starts = { "/a": [], "/b": [], "/c": [] };
    const answers = { "/a": [{ status: 200 }], "/b": [{ status: 502 }, { status: 502 }], "/c": [{ status: 503 }, { status: 404 }] };
    const served = [];
    await runWarm({
      origin: ORIGIN,
      paths: ["/a", "/b", "/c"],
      run,
      concurrency: 1,
      now: c.now,
      wait: c.wait,
      onServed: (path, startedAt) => served.push([path, startedAt]),
      load: async (url) => {
        const path = url.slice(ORIGIN.length);
        starts[path].push(c.now());
        c.advance(700);
        return { cache: "MISS", ...answers[path].shift() };
      },
    });
    assert.equal(starts["/c"].length, 2);
    assert.deepEqual(served, [
      ["/a", starts["/a"][0]],
      ["/c", starts["/c"][1]],
    ]);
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

  test("a long run of failures ends the run as aborted, with every failure counted when it ends", async () => {
    const run = newRun();
    let state = run.state;
    let failedWhenAborted = null;
    Object.defineProperty(run, "state", {
      get: () => state,
      set: (value) => {
        if (value === "aborted") failedWhenAborted = run.failed;
        state = value;
      },
    });
    const { now, wait } = clock();
    const paths = Array.from({ length: 40 }, (_, index) => `/p${index}`);
    await runWarm({ origin: ORIGIN, paths, run, concurrency: 2, now, wait, load: async () => ({ status: 503 }) });
    assert.equal(run.state, "aborted");
    assert.ok(run.requested < paths.length);
    assert.equal(run.controller.signal.aborted, true);
    assert.ok(run.failed > 0);
    assert.equal(failedWhenAborted, run.failed);
    assert.equal(run.failed, run.requested);
    assert.ok(run.failedSample.length > 0);
  });

  test("a failure during a pause extends it", async () => {
    const run = newRun();
    const c = clock();
    const startedAt = [];
    await runWarm({
      origin: ORIGIN,
      paths: ["/first", "/second", "/third"],
      run,
      concurrency: 2,
      now: c.now,
      wait: async (ms) => {
        await c.wait(ms);
        await new Promise((done) => setImmediate(done));
      },
      load: async (url) => {
        startedAt.push(c.now());
        if (url.endsWith("/first")) return { status: 503 };
        if (url.endsWith("/second")) {
          while (c.now() < 14_000) await new Promise((done) => setImmediate(done));
          return { status: 503 };
        }
        return { status: 200, cache: "MISS" };
      },
    });
    const later = startedAt.filter((time) => time > 0);
    assert.ok(later.length > 0);
    assert.ok(Math.min(...later) >= 14_000 + 15_000 - 1000, `next request at ${Math.min(...later)} ms`);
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
  test("answers at once and warms the chosen sitemap pages in the background", async () => {
    const strapi = fakeStrapi();
    const seen = [];
    const result = startWarm(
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
    assert.equal(result.run.state, "running");
    assert.equal(result.run.total, 0);
    await warmIdle(strapi);
    assert.deepEqual(seen.sort(), ["/uk/accessory/bowls/gamma/AC-3", "/uk/hookah/alpha/HK-1", "/uk/tobacco/beta/TB%207"]);
    const status = warmStatus(strapi);
    assert.equal(status.state, "done");
    assert.equal(status.total, 3);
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
    const first = startWarm(strapi, { paths: ["/uk", "/ru", "/uk/hookah"] }, { load });
    assert.equal(first.ok, true);
    assert.equal(first.run.total, 3);
    assert.deepEqual(first.run.selection, { paths: 3 });
    const second = startWarm(strapi, { paths: ["/uk"] }, { load });
    assert.equal(second.error, "RUNNING");
    assert.equal(second.run.id, first.run.id);
    assert.equal(stopWarm(strapi, "another-run").state, "running");
    assert.equal(stopWarm(strapi, first.run.id).state, "stopped");
    await warmIdle(strapi);
    release();
    assert.equal(warmStatus(strapi).state, "stopped");
    assert.ok(warmStatus(strapi).requested < 3);
    assert.equal(startWarm(strapi, { paths: ["/uk"] }, { load: async () => ({ status: 200 }) }).ok, true);
    await warmIdle(strapi);
  });

  test("refuses bad settings and choices without starting", () => {
    assert.equal(startWarm(fakeStrapi({ siteUrl: "" }), {}).error, "NOT_CONFIGURED");
    assert.equal(startWarm(fakeStrapi({ siteUrl: "ftp://x" }), {}).error, "NOT_CONFIGURED");
    const strapi = fakeStrapi();
    assert.deepEqual(startWarm(strapi, { paths: ["https://elsewhere.example/"] }), {
      ok: false,
      error: "BAD_PATHS",
      invalid: ["https://elsewhere.example/"],
    });
    assert.equal(warmStatus(strapi), null);
  });

  test("a sitemap that cannot be read or has no matching pages ends the run as failed", async () => {
    const unreadable = fakeStrapi();
    assert.equal(startWarm(unreadable, {}, { loadSitemap: sitemapResponse("", 500) }).ok, true);
    await warmIdle(unreadable);
    assert.equal(warmStatus(unreadable).state, "failed");
    assert.equal(warmStatus(unreadable).error, "SITEMAP_FAILED");

    const empty = fakeStrapi();
    startWarm(empty, { sections: ["bong"] }, { loadSitemap: sitemapResponse(sitemap(ORIGIN, SITEMAP_PATHS)) });
    await warmIdle(empty);
    assert.equal(warmStatus(empty).state, "failed");
    assert.equal(warmStatus(empty).error, "NOTHING_FOUND");
    assert.ok(warmStatus(empty).finishedAt);
    assert.equal(startWarm(empty, { paths: ["/uk"] }, { load: async () => ({ status: 200 }) }).ok, true);
    await warmIdle(empty);
  });
});

describe("startWarm while the sitemap is read", () => {
  const pendingSitemap = () => {
    let answer;
    const calls = [];
    const signals = [];
    const loadSitemap = (url, signal) =>
      new Promise((resolve, reject) => {
        calls.push(url);
        signals.push(signal);
        answer = resolve;
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    return {
      calls,
      signals,
      loadSitemap,
      answer: (xml) => answer({ ok: true, status: 200, text: async () => xml }),
    };
  };

  test("a second start is refused while the first one reads the sitemap", async () => {
    const strapi = fakeStrapi();
    const reading = pendingSitemap();
    const seen = [];
    const load = async (url) => {
      seen.push(url);
      return { status: 200, cache: "MISS" };
    };
    assert.equal(startWarm(strapi, {}, { loadSitemap: reading.loadSitemap, load }).ok, true);
    assert.equal(startWarm(strapi, {}, { loadSitemap: reading.loadSitemap, load }).error, "RUNNING");
    assert.equal(reading.calls.length, 1);
    reading.answer(sitemap(ORIGIN, ["/uk", "/ru", "/uk"]));
    await warmIdle(strapi);
    assert.equal(warmStatus(strapi).total, 2);
    assert.equal(warmStatus(strapi).requested, 2);
    assert.equal(seen.length, 2);
  });

  test("a stop during the sitemap read ends the run without requests", async () => {
    const strapi = fakeStrapi();
    const reading = pendingSitemap();
    let calls = 0;
    startWarm(strapi, {}, {
      loadSitemap: reading.loadSitemap,
      load: async () => {
        calls += 1;
        return { status: 200 };
      },
    });
    assert.equal(stopWarm(strapi).state, "stopped");
    await warmIdle(strapi);
    assert.equal(warmStatus(strapi).state, "stopped");
    assert.ok(warmStatus(strapi).finishedAt);
    assert.equal(calls, 0);
  });

  test("a failed product read cancels the sitemap download", async () => {
    const strapi = fakeStrapi();
    strapi.db.query = () => ({
      findMany: async () => {
        throw new Error("database is down");
      },
    });
    const reading = pendingSitemap();
    startWarm(strapi, {}, { loadSitemap: reading.loadSitemap });
    await warmIdle(strapi);
    assert.equal(warmStatus(strapi).error, "SITEMAP_FAILED");
    assert.equal(reading.signals[0].aborted, true);
  });
});

describe("request", () => {
  let server;
  let origin;
  const hits = [];

  before(async () => {
    server = createServer((incoming, response) => {
      hits.push(incoming.url);
      if (incoming.url === "/") {
        response.writeHead(308, { location: "/uk" });
        response.end();
      } else if (incoming.url === "/away") {
        response.writeHead(307, { location: "https://elsewhere.example/uk" });
        response.end();
      } else if (incoming.url === "/loop") {
        response.writeHead(302, { location: "/loop" });
        response.end();
      } else if (incoming.url === "/slow") {
        response.writeHead(200, { "x-vercel-cache": "MISS" });
        response.write("<html>");
        setTimeout(() => response.end("</html>"), 300);
      } else {
        response.writeHead(200, { "x-vercel-cache": "HIT" });
        response.end("ok");
      }
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  beforeEach(() => {
    hits.length = 0;
  });
  after(() => new Promise((done) => server.close(done)));

  const signal = () => new AbortController().signal;

  test("follows a redirect on the same site and reports the page it lands on", async () => {
    assert.deepEqual(await request(`${origin}/`, signal()), { status: 200, cache: "HIT" });
    assert.deepEqual(hits, ["/", "/uk"]);
  });

  test("a redirect to another site or an endless redirect is not a warmed page", async () => {
    assert.equal((await request(`${origin}/away`, signal())).status, 307);
    assert.equal((await request(`${origin}/loop`, signal())).status, 302);
    assert.equal(hits.filter((path) => path === "/loop").length, 6);
  });

  test("waits for the whole page, not only its headers", async () => {
    const startedAt = Date.now();
    assert.deepEqual(await request(`${origin}/slow`, signal()), { status: 200, cache: "MISS" });
    assert.ok(Date.now() - startedAt >= 250);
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
        response.end(sitemap(site.origin, ["/uk", "/uk/coal", `/uk/coal/type/brand/${product.compositeId}`]));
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
    await warmIdle(strapi);
    const { body } = await admin("GET", "/storefront/warm");
    assert.equal(body.data.state, "done");
    assert.equal(body.data.total, 1);
    assert.deepEqual(body.data.cache, { MISS: 1 });
    assert.deepEqual(requests, ["/sitemap.xml", `/uk/coal/type/brand/${product.compositeId}`]);
  });

  test("an admin warms chosen addresses and can stop a run", async () => {
    const started = await admin("POST", "/storefront/warm", { paths: [`${site.origin}/uk/coal`, "/uk"] });
    assert.equal(started.body.data.ok, true);
    const other = await admin("DELETE", "/storefront/warm?id=another-run");
    assert.equal(other.body.data.id, started.body.data.run.id);
    const stopped = await admin("DELETE", `/storefront/warm?id=${started.body.data.run.id}`);
    assert.equal(stopped.status, 200);
    assert.ok(["stopped", "done"].includes(stopped.body.data.state));
    await warmIdle(strapi);
    assert.ok(requests.every((path) => ["/uk", "/uk/coal"].includes(path)));
  });
});
