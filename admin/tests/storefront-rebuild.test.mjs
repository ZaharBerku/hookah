import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  notifyStorefront,
  stopStorefrontNotifier,
  storefrontNotifierIdle,
} = require("../src/storefront/refresh.js");
const {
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
  warmPaths,
} = require("../src/storefront/rebuild.js");

const ORIGIN = "https://shop.example";
const IDS = new Set(["HK-1", "HK-2", "TB 7", "AC-3"]);

const sitemap = (paths) =>
  `<?xml version="1.0"?><urlset>${paths
    .map((path) => `<url><loc>${ORIGIN}${path}</loc></url>`)
    .join("")}</urlset>`;

const PATHS = [
  "/uk",
  "/ru",
  "/uk/about",
  "/uk/hookah",
  "/ru/hookah",
  "/uk/hookah/alpha",
  "/uk/hookah/alpha/amy",
  "/uk/hookah/alpha/HK-1",
  "/ru/hookah/alpha/HK-1",
  "/uk/hookah/alpha/HK-2",
  "/uk/tobacco",
  "/uk/tobacco/beta",
  "/uk/tobacco/beta/TB%207",
  "/uk/accessory/bowls/gamma/AC-3",
  "/uk/blog/how-to",
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("paths of a change", () => {
  const index = indexPaths(PATHS, IDS);

  test("the changed products' pages come first, then the home pages and the listings of their sections", () => {
    assert.deepEqual(pathsOf(index, { compositeIds: ["HK-1"], sections: new Set(["hookah"]) }), [
      "/uk/hookah/alpha/HK-1",
      "/ru/hookah/alpha/HK-1",
      "/uk",
      "/ru",
      "/uk/hookah",
      "/ru/hookah",
      "/uk/hookah/alpha",
      "/uk/hookah/alpha/amy",
    ]);
  });

  test("other products, other sections and pages without products are left alone", () => {
    const paths = pathsOf(index, { compositeIds: ["TB 7"], sections: new Set(["tobacco"]) });
    assert.deepEqual(paths, ["/uk/tobacco/beta/TB%207", "/uk", "/ru", "/uk/tobacco", "/uk/tobacco/beta"]);
  });

  test("a product without a page in the sitemap still rebuilds its section", () => {
    assert.deepEqual(pathsOf(index, { compositeIds: ["NEW-1"], sections: new Set(["tobacco"]) }), [
      "/uk",
      "/ru",
      "/uk/tobacco",
      "/uk/tobacco/beta",
    ]);
  });

  test("a limited change opens only the listings it names, with the pages that belong to them", () => {
    const site = indexPaths(
      [
        "/uk",
        "/uk/accessory",
        "/uk/accessory/bowls",
        "/uk/accessory/bowls/clay",
        "/uk/accessory/bowls/clay/gamma",
        "/uk/accessory/bowls/gamma",
        "/uk/accessory/bowls/delta",
        "/uk/accessory/hoses",
        "/uk/accessory/hoses/gamma",
        "/uk/accessory/bowls/gamma/AC-3",
        "/uk/accessory/hoses/gamma/AC-4",
        "/uk/accessory/bowls/delta/AC-5",
        "/uk/tobacco",
        "/uk/tobacco/beta",
        "/uk/tobacco/beta/kyiv",
        "/uk/tobacco/other",
        "/uk/tobacco/beta/TB%207",
        "/uk/tobacco/other/TB-8",
        "/uk/coal/kyiv",
      ],
      new Set([...IDS, "AC-4", "AC-5", "TB-8"]),
    );
    const paths = (compositeIds, lists) =>
      pathsOf(site, { compositeIds, sections: new Set(["accessory", "tobacco"]), lists: new Set(lists) });
    assert.deepEqual(paths(["AC-3"], ["accessory", "accessory:t:bowls", "accessory:b:gamma"]), [
      "/uk/accessory/bowls/gamma/AC-3",
      "/uk",
      "/uk/accessory",
      "/uk/accessory/bowls",
      "/uk/accessory/bowls/clay",
      "/uk/accessory/bowls/gamma",
      "/uk/accessory/hoses/gamma",
      "/uk/accessory/bowls/clay/gamma",
    ]);
    assert.deepEqual(paths(["TB 7"], ["tobacco", "tobacco:b:beta"]), [
      "/uk/tobacco/beta/TB%207",
      "/uk",
      "/uk/tobacco",
      "/uk/tobacco/beta",
      "/uk/tobacco/beta/kyiv",
    ]);
    assert.deepEqual(paths([], ["coal"]), ["/uk", "/uk/coal/kyiv"]);
    assert.deepEqual(paths(["AC-3"], []), ["/uk/accessory/bowls/gamma/AC-3", "/uk"]);
  });

  test("the list is bounded", () => {
    const many = Array.from({ length: MAX_PATHS + 50 }, (_, number) => `/uk/hookah/brand-${number}`);
    const paths = pathsOf(indexPaths(many, IDS), { compositeIds: [], sections: new Set(["hookah"]) });
    assert.equal(paths.length, MAX_PATHS);
  });
});

describe("readChanged", () => {
  const strapiWith = (rows, seen = []) => ({
    db: {
      query: () => ({
        findMany: async (query) => {
          seen.push(query);
          return rows;
        },
      }),
    },
  });

  test("names the published products, the sections of their categories and the listings of a limited change", async () => {
    const seen = [];
    const strapi = strapiWith(
      [
        { compositeId: "HK-1", category: { name: "hookah" } },
        { compositeId: "HK-1", category: { name: "hookah" } },
        { compositeId: "7-coal", category: { name: "coal" } },
      ],
      seen,
    );
    const changed = await readChanged(strapi, {
      products: [{ odId: 1, compositeId: "HK-1" }, { odId: 7 }],
      lists: ["bong", "bong:b:acme"],
    });
    assert.deepEqual(changed.compositeIds, ["HK-1", "7-coal"]);
    assert.deepEqual([...changed.sections].sort(), ["coal", "hookah"]);
    assert.deepEqual([...changed.lists], ["bong", "bong:b:acme"]);
    assert.deepEqual(seen[0].where.$or, [{ compositeId: { $in: ["HK-1"] } }, { odId: { $in: [1, 7] } }]);
    assert.deepEqual(seen[0].where.publishedAt, { $notNull: true });
  });

  test("a withdrawn product keeps its own id and has no section", async () => {
    const changed = await readChanged(strapiWith([]), { products: [{ compositeId: "HK-9" }] });
    assert.deepEqual(changed.compositeIds, ["HK-9"]);
    assert.equal(changed.sections.size, 0);
    assert.equal(changed.lists, null);
  });
});

describe("rebuildOrigin", () => {
  const strapiWith = (settings) => ({
    config: { get: (key, fallback) => settings[key.replace("storefront.", "")] ?? fallback },
  });

  test("is the site only when the deliveries go to that same site", () => {
    const site = { siteUrl: `${ORIGIN}/`, revalidateUrl: `${ORIGIN}/api/revalidate` };
    assert.equal(rebuildOrigin(strapiWith(site)), ORIGIN);
    assert.equal(rebuildOrigin(strapiWith({ ...site, revalidateUrl: "http://127.0.0.1:4010/api/revalidate" })), null);
    assert.equal(rebuildOrigin(strapiWith({ ...site, revalidateUrl: "" })), null);
    assert.equal(rebuildOrigin(strapiWith({ ...site, siteUrl: "" })), null);
  });
});

describe("createPathResolver", () => {
  const setUp = ({ paths = PATHS, ids = IDS } = {}) => {
    const world = { paths, ids, sitemapReads: 0, time: 1_000_000 };
    world.resolve = createPathResolver({
      origin: ORIGIN,
      loadSitemap: async () => {
        world.sitemapReads += 1;
        return sitemap(world.paths);
      },
      loadCompositeIds: async () => world.ids,
      loadChanged: async (scope) => ({
        compositeIds: scope.products.map(({ compositeId }) => compositeId),
        sections: new Set(scope.sections),
      }),
      now: () => world.time,
      ttlMs: 1000,
      retryMs: 100,
    });
    return world;
  };
  const change = (compositeId, section = "hookah") => ({ products: [{ compositeId }], sections: [section] });

  test("the sitemap is read once and kept until it is too old", async () => {
    const world = setUp();
    assert.equal((await world.resolve(change("HK-1"))).at(0), "/uk/hookah/alpha/HK-1");
    await world.resolve(change("HK-2"));
    assert.equal(world.sitemapReads, 1);
    world.time += 1001;
    await world.resolve(change("HK-2"));
    assert.equal(world.sitemapReads, 2);
  });

  test("a product the kept sitemap does not know makes it read again, no more often than the retry interval", async () => {
    const world = setUp();
    await world.resolve(change("HK-1"));
    world.paths = [...PATHS, "/uk/hookah/alpha/HK-3"];
    world.ids = new Set([...IDS, "HK-3"]);
    assert.ok(!(await world.resolve(change("HK-3"))).includes("/uk/hookah/alpha/HK-3"));
    assert.equal(world.sitemapReads, 1);
    world.time += 101;
    assert.equal((await world.resolve(change("HK-3"))).at(0), "/uk/hookah/alpha/HK-3");
    assert.equal(world.sitemapReads, 2);
  });

  test("a sitemap that cannot be read fails the resolution and is read again next time", async () => {
    let fail = true;
    const resolve = createPathResolver({
      origin: ORIGIN,
      loadSitemap: async () => {
        if (fail) throw new Error("the sitemap answered HTTP 500");
        return sitemap(PATHS);
      },
      loadCompositeIds: async () => IDS,
      loadChanged: async () => ({ compositeIds: ["HK-1"], sections: new Set(["hookah"]) }),
    });
    await assert.rejects(resolve(change("HK-1")), /HTTP 500/);
    fail = false;
    assert.equal((await resolve(change("HK-1"))).at(0), "/uk/hookah/alpha/HK-1");
  });
});

describe("warmPaths", () => {
  test("a stop ends the run at once and requests no further page", async () => {
    const requested = [];
    const site = createServer((request) => requested.push(request.url));
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const logs = [];
    const controller = new AbortController();
    try {
      const running = warmPaths(
        { log: { info: (message) => logs.push(message) } },
        `http://127.0.0.1:${site.address().port}`,
      )(["/a", "/b", "/c", "/d", "/e"], controller.signal);
      await sleep(100);
      const stoppedAt = Date.now();
      controller.abort();
      await running;
      assert.ok(Date.now() - stoppedAt < 500, `${Date.now() - stoppedAt} ms`);
      assert.deepEqual(requested, ["/a", "/b"]);
      assert.deepEqual(logs, []);
    } finally {
      site.closeAllConnections();
      await new Promise((done) => site.close(done));
    }
  });

  test("names each page the site answered, also a missing one, with the time its request started", async () => {
    const site = createServer((request, response) => {
      response.writeHead(request.url === "/gone" ? 404 : 200);
      response.end("ok");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const served = [];
    const startedAt = Date.now();
    try {
      await warmPaths({ log: { info: () => {} } }, `http://127.0.0.1:${site.address().port}`)(
        ["/a", "/gone"],
        new AbortController().signal,
        (path, at) => served.push({ path, at }),
      );
      assert.deepEqual(served.map(({ path }) => path).sort(), ["/a", "/gone"]);
      for (const { at } of served) assert.ok(at >= startedAt && at <= Date.now(), `${at}`);
    } finally {
      site.closeAllConnections();
      await new Promise((done) => site.close(done));
    }
  });
});

describe("the run's log line", () => {
  test("counts pages rendered after a deletion as rebuilt, and those answered from the cache apart", async () => {
    const states = { "/a": "REVALIDATED", "/b": "MISS", "/c": "HIT", "/d": "REVALIDATED", "/e": "STALE" };
    const site = createServer((request, response) => {
      response.writeHead(200, { "x-vercel-cache": states[request.url] });
      response.end("ok");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    const logs = [];
    try {
      await warmPaths(
        { log: { info: (message) => logs.push(message) } },
        `http://127.0.0.1:${site.address().port}`,
      )(Object.keys(states), new AbortController().signal);
      assert.deepEqual(logs, [
        "Storefront pages after a catalog change: 5 of 5 requested, 3 rebuilt, 2 already cached, 0 failed",
      ]);
    } finally {
      site.closeAllConnections();
      await new Promise((done) => site.close(done));
    }
  });
});

describe("createPageRebuilder", () => {
  const product = (odId) => ({ odId, compositeId: `${odId}-item` });
  const page = (odId) => `/uk/hookah/alpha/${odId}-item`;

  const harness = ({ resolveWith, warmWith } = {}) => {
    const timers = [];
    const resolved = [];
    const warmed = [];
    const warmedAt = [];
    const logs = [];
    const clock = { now: 1_000_000 };
    let gate = null;
    const rebuilder = createPageRebuilder({
      now: () => clock.now,
      resolve: async (scope, signal) => {
        resolved.push(scope);
        if (resolveWith) return resolveWith(scope, signal);
        return scope.products.map(({ compositeId }) => `/uk/hookah/alpha/${compositeId}`);
      },
      warm: async (paths, signal, onServed) => {
        warmed.push(paths);
        warmedAt.push(clock.now);
        if (warmWith) await warmWith(paths, signal, onServed);
        else for (const path of paths) onServed(path, clock.now);
        if (gate) await gate.promise;
      },
      log: (message) => logs.push(message),
      setTimer: (callback, delay) => {
        const timer = { callback, delay, at: clock.now + delay, cleared: false, fired: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        timer.cleared = true;
      },
    });
    return {
      rebuilder,
      resolved,
      warmed,
      warmedAt,
      logs,
      timers,
      clock,
      hold() {
        gate = Promise.withResolvers();
      },
      release() {
        gate?.resolve();
        gate = null;
      },
      pending: () => timers.filter((timer) => !timer.cleared && !timer.fired),
      async fire() {
        const [timer] = this.pending();
        assert.ok(timer, "no pending timer");
        timer.fired = true;
        clock.now = Math.max(clock.now, timer.at);
        timer.callback();
        await sleep(5);
      },
      async until(time) {
        while (this.pending().some(({ at }) => at <= time)) await this.fire();
        clock.now = time;
      },
    };
  };

  test("a change is rebuilt once no other has followed it for the quiet time", async () => {
    const h = harness();
    h.rebuilder.request({ products: [product(1)] });
    assert.deepEqual(h.warmed, []);
    assert.deepEqual(
      h.pending().map(({ delay }) => delay),
      [QUIET_MS],
    );
    assert.ok(DELAY_MS > 3000);
    assert.ok(QUIET_MS > 90_000 + DELAY_MS, "the settle pass of a change falls into its quiet time");
    await h.fire();
    assert.deepEqual(h.warmed, [["/uk/hookah/alpha/1-item"]]);
    assert.deepEqual(h.pending(), []);
  });

  test("changes that arrive before the run start one run for all of them, counted from the last", async () => {
    const h = harness();
    h.rebuilder.request({ products: [product(1)] });
    h.rebuilder.request({ products: [product(2)] });
    assert.equal(h.pending().length, 1);
    assert.equal(h.timers.length, 2);
    await h.fire();
    assert.deepEqual(h.resolved, [{ products: [product(1), product(2)] }]);
  });

  test("a series of changes is one run, and its settle passes do not prolong it", async () => {
    const h = harness();
    const start = h.clock.now;
    const change = async (seconds, odId, options) => {
      await h.until(start + seconds * 1000);
      h.rebuilder.request({ products: [product(odId)] }, options);
    };
    await change(0, 1);
    await change(54, 2);
    await change(90, 1, { settle: true });
    await change(105, 3);
    await change(195, 3, { settle: true });
    assert.deepEqual(h.warmed, []);
    await h.until(start + 600_000);
    assert.equal(h.warmed.length, 1);
    assert.deepEqual(h.resolved[0].products, [1, 2, 3].map(product));
    assert.equal(h.timers.findLast(({ fired }) => fired).at, start + 105_000 + QUIET_MS);
  });

  test("changes that never pause are rebuilt after the longest wait", async () => {
    const h = harness();
    const start = h.clock.now;
    for (let at = 0; at <= MAX_WAIT_MS; at += 60_000) {
      await h.until(start + at);
      h.rebuilder.request({ products: [product(1 + at / 60_000)] });
    }
    assert.equal(h.warmed.length, 1);
    assert.equal(h.timers.find(({ fired }) => fired).at, start + MAX_WAIT_MS);
  });

  test("changes closer together than the second deletion cannot postpone the run past the longest wait", async () => {
    const h = harness();
    const start = h.clock.now;
    const step = DELAY_MS - 1000;
    const end = MAX_WAIT_MS + 5 * 60_000;
    for (let at = 0; at <= end; at += step) {
      await h.until(start + at);
      const tooLate = at > MAX_WAIT_MS - DELAY_MS;
      h.rebuilder.request({ products: [product(tooLate ? 4 : 1 + ((at / step) % 3))] });
    }
    const pages = (...odIds) => odIds.map((odId) => `/uk/hookah/alpha/${odId}-item`);
    assert.deepEqual(h.warmed, [pages(1, 2, 3)]);
    assert.deepEqual(h.warmedAt, [start + MAX_WAIT_MS]);
    await h.until(start + end + QUIET_MS);
    assert.deepEqual(h.warmed, [pages(1, 2, 3), pages(4)], "changes too late for a run wait for the next one");
    assert.deepEqual(h.warmedAt, [start + MAX_WAIT_MS, start + end + QUIET_MS]);
  });

  test("a settle pass too late for a run leaves its pages to the run after it, which opens them once", async () => {
    const h = harness();
    const start = h.clock.now;
    const deliver = async (seconds, options) => {
      await h.until(start + seconds * 1000);
      h.rebuilder.request({ products: [product(1)] }, options);
    };
    for (const seconds of [0, 100, 200, 300, 400, 500, 600, 700]) {
      await deliver(seconds);
      await deliver(seconds + 90, { settle: true });
    }
    await deliver(805);
    await deliver(895, { settle: true });
    await h.until(start + MAX_WAIT_MS + QUIET_MS);
    assert.deepEqual(h.warmed, [["/uk/hookah/alpha/1-item"]]);
    assert.deepEqual(h.warmedAt, [start + 895_000 + DELAY_MS]);
  });

  test("a run opens on time the pages that a delivery too late for it does not name", async () => {
    const h = harness();
    const start = h.clock.now;
    for (let at = 0; at < MAX_WAIT_MS - DELAY_MS; at += 60_000) {
      await h.until(start + at);
      h.rebuilder.request({ products: [product(1), product(2)] });
    }
    await h.until(start + MAX_WAIT_MS - 1000);
    h.rebuilder.request({ products: [product(2)] }, { settle: true });
    await h.until(start + MAX_WAIT_MS + QUIET_MS);
    assert.deepEqual(h.warmed, [["/uk/hookah/alpha/1-item"], ["/uk/hookah/alpha/2-item"]]);
    assert.deepEqual(h.warmedAt, [start + MAX_WAIT_MS, start + MAX_WAIT_MS - 1000 + DELAY_MS]);
  });

  test("a run opens all of its pages when those of the delivery after it cannot be resolved", async () => {
    const h = harness({
      resolveWith: (scope) => {
        if (scope.products.length === 1) throw new Error("the sitemap answered HTTP 500");
        return scope.products.map(({ compositeId }) => `/${compositeId}`);
      },
    });
    const start = h.clock.now;
    for (let at = 0; at < MAX_WAIT_MS - DELAY_MS; at += 60_000) {
      await h.until(start + at);
      h.rebuilder.request({ products: [product(1), product(2)] });
    }
    await h.until(start + MAX_WAIT_MS - 1000);
    h.rebuilder.request({ products: [product(2)] }, { settle: true });
    await h.until(start + MAX_WAIT_MS);
    assert.deepEqual(h.warmed, [["/1-item", "/2-item"]]);
    assert.deepEqual(h.logs, []);
    await h.until(start + MAX_WAIT_MS + DELAY_MS);
    assert.match(h.logs.at(-1), /not rebuilt: the sitemap answered HTTP 500/);
  });

  test("deliveries that waited behind a long run are opened once when it ends", async () => {
    const h = harness();
    const start = h.clock.now;
    const deliver = async (seconds, odId, options) => {
      await h.until(start + seconds * 1000);
      h.rebuilder.request({ products: [product(odId)] }, options);
    };
    await deliver(0, 9);
    h.hold();
    await h.until(start + QUIET_MS);
    await deliver(181, 1);
    await deliver(271, 1, { settle: true });
    await deliver(1000, 1);
    await deliver(1090, 1, { settle: true });
    h.clock.now = start + 1_200_000;
    h.release();
    await h.rebuilder.idle();
    await sleep(5);
    await h.until(start + 1_200_000);
    assert.deepEqual(h.warmed, [["/uk/hookah/alpha/9-item"], ["/uk/hookah/alpha/1-item"]]);
    assert.deepEqual(h.pending(), []);
  });

  test("a page requested after the last deletion a waiting delivery brought is not requested again", async () => {
    let start;
    const h = harness({
      warmWith: async (paths, signal, onServed) => {
        if (h.warmed.length > 1) return paths.forEach((path) => onServed(path, h.clock.now));
        onServed(page(9), h.clock.now);
        onServed(page(1), h.clock.now);
        h.clock.now = start + 909_000;
        h.rebuilder.request({ products: [1, 2, 3].map(product) }, { settle: true });
        h.clock.now = start + 945_000;
        onServed(page(2), h.clock.now);
        h.clock.now = start + 1_056_000;
      },
    });
    start = h.clock.now;
    for (let seconds = 0; seconds <= 800; seconds += 100) {
      await h.until(start + seconds * 1000);
      h.rebuilder.request({ products: [product(9)] });
    }
    await h.until(start + 819_000);
    h.rebuilder.request({ products: [1, 2, 3].map(product) });
    await h.until(start + 1_100_000);
    assert.deepEqual(
      h.warmed,
      [[9, 1, 2, 3].map(page), [1, 3].map(page)],
      "the page requested before the settle pass and the one that got no answer are requested again",
    );
    assert.deepEqual(h.warmedAt, [start + MAX_WAIT_MS, start + 1_056_000]);
  });

  test("a delivery that comes while a run reads the waiting pages repeats only a page requested too soon after it", async () => {
    for (const [reading, repeated] of [
      [SETTLED_MS + 2000, []],
      [SETTLED_MS - 2000, ["/2-item"]],
    ]) {
      const h = harness({
        resolveWith: async (scope) => {
          if (h.resolved.length === 2) {
            h.clock.now += 1000;
            h.rebuilder.request({ products: [product(2)] }, { settle: true });
            h.clock.now += reading - 1000;
          }
          return scope.products.map(({ compositeId }) => `/${compositeId}`);
        },
      });
      const start = h.clock.now;
      for (let at = 0; at < MAX_WAIT_MS - DELAY_MS; at += 60_000) {
        await h.until(start + at);
        h.rebuilder.request({ products: [product(1), product(2)] });
      }
      await h.until(start + MAX_WAIT_MS - 1000);
      h.rebuilder.request({ products: [product(7)] });
      await h.until(start + MAX_WAIT_MS + QUIET_MS + 60_000);
      assert.deepEqual(
        h.warmed,
        [["/1-item", "/2-item"], ["/7-item", ...repeated]],
        `the waiting pages were read for ${reading} ms`,
      );
    }
  });

  test("a delivery too late for the next run lets it request again a page requested before that delivery", async () => {
    let start;
    const h = harness({
      warmWith: async (paths, signal, onServed) => {
        if (h.warmed.length > 1) return paths.forEach((path) => onServed(path, h.clock.now));
        h.clock.now = start + 200_000;
        h.rebuilder.request({ products: [product(1)] });
        h.clock.now = start + 300_000;
        paths.forEach((path) => onServed(path, h.clock.now));
        h.clock.now = start + 200_000 + MAX_WAIT_MS - DELAY_MS + 1000;
        h.rebuilder.request({ products: [product(5)] });
      },
    });
    start = h.clock.now;
    h.rebuilder.request({ products: [product(9), product(1)] });
    await h.until(start + 200_000 + MAX_WAIT_MS);
    assert.deepEqual(h.warmed, [[page(9), page(1)], [page(1)]]);
  });

  test("a full refresh lets the next run request again a page requested before it", async () => {
    const h = harness({
      warmWith: async (paths, signal, onServed) => {
        if (h.warmed.length > 1) return paths.forEach((path) => onServed(path, h.clock.now));
        h.clock.now += 1000;
        h.rebuilder.request({ products: [product(1)] }, { settle: true });
        h.clock.now += 9000;
        onServed(page(1), h.clock.now);
        h.clock.now += 1000;
        h.rebuilder.request({ all: true });
      },
    });
    const start = h.clock.now;
    h.rebuilder.request({ products: [product(1)] });
    await h.until(start + QUIET_MS + 60_000);
    assert.deepEqual(h.warmed, [[page(1)], [page(1)]]);
  });

  test("a change too large to rebuild lets the next run request again a page requested before it", async () => {
    const many = (from) => Array.from({ length: 150 }, (_, index) => product(from + index));
    let start;
    const h = harness({
      warmWith: async (paths, signal, onServed) => {
        if (h.warmed.length > 1) return paths.forEach((path) => onServed(path, h.clock.now));
        h.clock.now = start + 200_000;
        h.rebuilder.request({ products: [product(1)] });
        h.clock.now = start + 300_000;
        paths.forEach((path) => onServed(path, h.clock.now));
        h.clock.now = start + 200_000 + MAX_WAIT_MS - DELAY_MS + 1000;
        h.rebuilder.request({ products: [product(5)] });
        h.rebuilder.request({ products: many(1001) });
        h.clock.now += 1000;
        h.rebuilder.request({ products: [product(1), ...many(2001)] });
      },
    });
    start = h.clock.now;
    h.rebuilder.request({ products: [product(9), product(1)] });
    await h.until(start + 200_000 + MAX_WAIT_MS);
    assert.match(h.logs.at(-1), /Too many products changed at once/);
    assert.deepEqual(h.warmed, [[page(9), page(1)], [page(1)]]);
  });

  test("no run starts right before the storefront's second deletion", async () => {
    const h = harness();
    h.rebuilder.request({ products: [product(1)] });
    h.clock.now += QUIET_MS - 1000;
    h.rebuilder.request({ products: [product(1)] }, { settle: true });
    assert.deepEqual(h.pending().map(({ delay }) => delay), [DELAY_MS]);
    await h.fire();
    h.rebuilder.request({ products: [product(2)] }, { settle: true });
    assert.deepEqual(h.pending().map(({ delay }) => delay), [DELAY_MS], "a settle pass alone needs no quiet time");
  });

  test("a full refresh moves a waiting run past its second deletion, and never past the longest wait", async () => {
    const h = harness();
    const start = h.clock.now;
    h.rebuilder.request({ products: [product(1)] });
    await h.until(start + 30_000);
    h.rebuilder.request({ products: [product(2)] });
    await h.until(start + 119_000);
    h.rebuilder.request({ all: true });
    await h.until(start + 209_000);
    h.rebuilder.request({ all: true }, { settle: true });
    await h.until(start + 300_000);
    assert.deepEqual(h.warmedAt, [start + 209_000 + DELAY_MS]);

    const busy = harness();
    const from = busy.clock.now;
    for (let at = 0; at < MAX_WAIT_MS - DELAY_MS; at += 60_000) {
      await busy.until(from + at);
      busy.rebuilder.request({ products: [product(1)] });
    }
    await busy.until(from + MAX_WAIT_MS - 1000);
    busy.rebuilder.request({ all: true });
    await busy.until(from + MAX_WAIT_MS + DELAY_MS);
    assert.deepEqual(busy.warmedAt, [from + MAX_WAIT_MS]);
  });

  test("a change during a run waits for it and then gets a run of its own", async () => {
    const h = harness();
    h.rebuilder.request({ products: [product(1)] });
    h.hold();
    await h.fire();
    h.rebuilder.request({ products: [product(2)] });
    assert.deepEqual(h.pending(), []);
    h.release();
    await h.rebuilder.idle();
    await sleep(5);
    assert.equal(h.pending().length, 1);
    await h.fire();
    assert.deepEqual(h.warmed, [["/uk/hookah/alpha/1-item"], ["/uk/hookah/alpha/2-item"]]);
  });

  test("a full refresh and a change that no longer fits the run are left to the visitors", async () => {
    const h = harness();
    h.rebuilder.request({ all: true });
    assert.deepEqual(h.pending(), []);
    assert.deepEqual(h.logs, []);
    const many = Array.from({ length: 150 }, (_, index) => product(index + 1));
    h.rebuilder.request({ products: many });
    h.rebuilder.request({ products: many.map(({ odId }) => product(odId + 1000)) });
    assert.deepEqual(h.pending().length, 1);
    assert.match(h.logs.at(-1), /Too many products changed at once/);
    await h.fire();
    assert.deepEqual(h.resolved, [{ products: many }], "the changes collected before it are still rebuilt");
    assert.deepEqual(h.pending(), []);
  });

  test("a failed resolution is logged and the next change still runs", async () => {
    let fail = true;
    const h = harness({
      resolveWith: (scope) => {
        if (fail) throw new Error("the sitemap answered HTTP 500");
        return scope.products.map(({ compositeId }) => `/${compositeId}`);
      },
    });
    h.rebuilder.request({ products: [product(1)] });
    await h.fire();
    assert.match(h.logs.at(-1), /not rebuilt: the sitemap answered HTTP 500/);
    fail = false;
    h.rebuilder.request({ products: [product(2)] });
    await h.fire();
    assert.deepEqual(h.warmed, [["/2-item"]]);
  });

  test("nothing to request starts no warm-up", async () => {
    const h = harness({ resolveWith: () => [] });
    h.rebuilder.request({ products: [product(1)] });
    await h.fire();
    assert.deepEqual(h.warmed, []);
  });

  test("stopping cancels the wait, aborts a run and ignores later changes", async () => {
    const h = harness();
    h.rebuilder.request({ products: [product(1)] });
    h.rebuilder.stop();
    assert.deepEqual(h.pending(), []);
    h.rebuilder.request({ products: [product(2)] });
    assert.deepEqual(h.pending(), []);

    let aborted = false;
    const running = harness({
      warmWith: (paths, signal) => signal.addEventListener("abort", () => (aborted = true)),
    });
    running.rebuilder.request({ products: [product(1)] });
    running.hold();
    await running.fire();
    running.rebuilder.stop();
    assert.equal(aborted, true);
    running.release();
    await running.rebuilder.idle();
  });
});

describe("a delivered change on a running CMS", () => {
  let app;
  let strapi;
  let site;
  let product;
  const requests = [];
  const deliveries = [];

  before(async () => {
    site = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      if (request.url === "/api/revalidate") {
        let text = "";
        request.on("data", (chunk) => (text += chunk));
        request.on("end", () => {
          deliveries.push(JSON.parse(text || "{}"));
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: true, revalidatedAt: new Date().toISOString() }));
        });
        return;
      }
      if (request.url === "/sitemap.xml") {
        response.writeHead(200, { "content-type": "application/xml" });
        response.end(
          sitemap(["/uk", "/uk/coal", "/uk/hookah", `/uk/coal/type/brand/${product.compositeId}`]).replaceAll(
            ORIGIN,
            site.origin,
          ),
        );
        return;
      }
      response.writeHead(200, { "x-vercel-cache": "MISS" });
      response.end("ok");
    });
    await new Promise((done) => site.listen(0, "127.0.0.1", done));
    site.origin = `http://127.0.0.1:${site.address().port}`;
    app = await startStrapi({
      name: "storefront_rebuild",
      env: {
        STOREFRONT_SITE_URL: site.origin,
        STOREFRONT_REVALIDATE_URL: `${site.origin}/api/revalidate`,
        STOREFRONT_REVALIDATE_SECRET: "rebuild-test-secret",
      },
    });
    strapi = app.strapi;
    strapi.config.set("storefront.rebuildQuietMs", 500);
    product = await createOrderFixtures(strapi).createProduct({ name: `Rebuild ${randomUUID()}` });
    // Creating the product refreshes everything; that delivery must not merge with the test's own.
    assert.equal(await strapi.db.settleTransactionHooks(5000), true);
    await storefrontNotifierIdle(strapi);
  });
  after(async () => {
    if (strapi) stopStorefrontNotifier(strapi);
    await app?.stop();
    await new Promise((done) => site?.close(done));
  });

  test("the product's sections are read from its category", async () => {
    const changed = await readChanged(strapi, { products: [{ odId: product.odId }] });
    assert.deepEqual(changed.compositeIds, [product.compositeId]);
    assert.deepEqual([...changed.sections], ["coal"]);
  });

  test(
    "its product page, the home page and the section's listings are requested after the delivery",
    { timeout: 30_000 },
    async () => {
      requests.length = 0;
      const result = await notifyStorefront(strapi, {
        products: [{ odId: product.odId, compositeId: product.compositeId }],
        reason: "a test",
      });
      assert.equal(result.ok, true);
      assert.deepEqual(deliveries.at(-1).products, [{ odId: product.odId, compositeId: product.compositeId }]);
      const pages = () => requests.filter((request) => request.startsWith("GET "));
      assert.deepEqual(pages(), []);
      const page = `GET /uk/coal/type/brand/${product.compositeId}`;
      const deadline = Date.now() + DELAY_MS + 10_000;
      while (!requests.includes("GET /uk/coal") && Date.now() < deadline) await sleep(100);
      await sleep(200);
      assert.deepEqual(pages(), ["GET /sitemap.xml", page, "GET /uk", "GET /uk/coal"]);
    },
  );
});
