import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";

import { STATE_PATH, createCatalogState } from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { staticGenerationAsyncStorage } = appRequire(
  "next/dist/client/components/static-generation-async-storage.external"
);
const { IncrementalCache } = appRequire(
  "next/dist/server/lib/incremental-cache"
);
const { gql } = appRequire("@apollo/client");

const QUERY = gql`
  query Brands($locale: I18NLocaleCode, $slug: String) {
    brands(locale: $locale, slug: $slug) {
      name
    }
  }
`;
const PRODUCT = gql`
  query Product($locale: I18NLocaleCode, $compositeId: String) {
    products(locale: $locale, compositeId: $compositeId) {
      name
    }
  }
`;

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const originalFetch = globalThis.fetch;
const originalError = console.error;
const originalNow = Date.now;
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  Date.now = originalNow;
  delete globalThis[REQUEST_CONTEXT];
});
after(() => {
  globalThis.fetch = originalFetch;
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A shared Vercel data cache behind Next's own FetchCache client, a CMS with a
// publication state, and storefront workers that each load their own modules.
const createWorld = () => {
  const remote = new Map();
  const catalog = createCatalogState();
  const strapi = { calls: [], answer: () => ({ name: "v1" }), gate: null };
  const background = [];
  const purged = [];
  let stateDown = false;
  globalThis[REQUEST_CONTEXT] = {
    get: () => ({
      waitUntil: (promise) => background.push(promise),
      purge: {
        invalidateByTag: async (tags) => {
          purged.push(tags);
        }
      }
    })
  };

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === "suspense.test") {
      const key = url.pathname.slice("/v1/suspense-cache/".length);
      if ((init.method ?? "GET") === "GET") {
        const entry = remote.get(key);
        return entry
          ? new Response(entry.body, {
              headers: { "x-vercel-cache-state": "fresh", age: "0" }
            })
          : new Response(null, { status: 404 });
      }
      remote.set(key, {
        body: init.body,
        tags: init.headers["x-vercel-cache-tags"]
      });
      return new Response(null, { status: 200 });
    }
    if (url.pathname === STATE_PATH) {
      if (stateDown) throw new TypeError("fetch failed");
      return Response.json(catalog.get());
    }
    const body = JSON.parse(init.body);
    const call = {
      operation: body.operationName,
      variables: body.variables,
      revision: new Headers(init.headers).get("x-catalog-revision"),
      signal: init.signal
    };
    strapi.calls.push(call);
    if (strapi.gate) await strapi.gate.promise;
    init.signal?.throwIfAborted();
    const answer = strapi.answer(call);
    if (answer instanceof Error) throw answer;
    return Response.json({
      data: {
        brands: [answer],
        products: { data: answer ? [{ attributes: answer }] : [] }
      }
    });
  };

  const newCache = () => {
    const cache = new IncrementalCache({
      dev: false,
      appDir: true,
      pagesDir: false,
      minimalMode: true,
      fetchCache: true,
      requestHeaders: { "x-vercel-sc-host": "suspense.test" },
      requestProtocol: "https",
      maxMemoryCacheSize: 50 * 1024 * 1024,
      flushToDisk: false,
      getPrerenderManifest: () => ({
        version: 4,
        routes: {},
        dynamicRoutes: {},
        notFoundRoutes: [],
        preview: { previewModeId: "preview" }
      }),
      fetchCacheKeyPrefix: "",
      allowedRevalidateHeaderKeys: [],
      experimental: {}
    });
    cache.resetRequestCache();
    return cache;
  };

  const worker = () => {
    const load = createLoader({
      "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
    });
    const server = load(join(src, "lib/server.tsx"));
    const reader = load(join(src, "lib/catalogRead.ts"));
    const state = load(join(src, "lib/catalogState.ts"));
    const request = async (fn, { isr = false } = {}) => {
      const store = {
        incrementalCache: newCache(),
        urlPathname: "/uk/page",
        isStaticGeneration: isr,
        nextFetchId: 1
      };
      const value = await staticGenerationAsyncStorage.run(store, fn);
      return { value, store };
    };
    return { server, reader, state, request };
  };

  const dataEntries = () =>
    [...remote.values()].filter(({ body }) => {
      const parsed = JSON.parse(body);
      return parsed.data?.body?.startsWith('{"v":3');
    });

  return {
    remote,
    catalog,
    strapi,
    background,
    purged,
    worker,
    dataEntries,
    newCache,
    setStateDown: (down) => {
      stateDown = down;
    },
    hold() {
      strapi.gate = Promise.withResolvers();
    },
    release() {
      strapi.gate?.resolve();
      strapi.gate = null;
    },
    async settled() {
      while (background.length) await Promise.allSettled(background.splice(0));
    },
    // A worker learns of a publication the way it does in production: the
    // refresh route stores the confirmed state for workers that start cold.
    async publish(change, ...workers) {
      const next = catalog.publish(change);
      const writer = workers[0] ?? worker();
      await writer.state.writeSharedState(newCache(), next);
      for (const each of workers) each.state.resetCatalogStateForTests();
      return next;
    }
  };
};

const brands = (worker, options = {}) =>
  worker.request(
    () =>
      worker.server.getCachedQuery({
        params: { locale: "uk" },
        query: QUERY,
        variables: { slug: "molfar" },
        ...options
      }),
    options
  );

test("answers are stored per publication and served to every worker from the data cache", async () => {
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  assert.deepEqual((await brands(b)).value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 1);
  assert.equal(world.strapi.calls[0].revision, "1:t1");
  assert.deepEqual(world.strapi.calls[0].variables, {
    locale: "uk",
    slug: "molfar"
  });
  const [entry] = world.dataEntries();
  assert.equal(world.dataEntries().length, 1);
  assert.equal(entry.tags, "");
  assert.deepEqual(JSON.parse(JSON.parse(entry.body).data.body).publication, [
    1,
    "t1"
  ]);
});

test("after a publication a request gets the previous answer at once while one load refreshes it", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  world.strapi.answer = () => ({ name: "v2" });
  await world.publish({ products: [{ odId: 5 }] }, a);
  world.hold();
  const started = performance.now();
  const reads = await Promise.all(Array.from({ length: 20 }, () => brands(a)));
  assert.ok(performance.now() - started < 500);
  for (const { value } of reads)
    assert.deepEqual(value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 2);
  assert.match(world.strapi.calls[1].revision, /^2:t2/);
  world.release();
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 2);
});

test("a cached page render waits briefly for the new answer, then keeps the previous one for at most a minute", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  world.strapi.answer = () => ({ name: "v2" });
  world.catalog.publish({ all: true });
  world.hold();
  const started = performance.now();
  const degraded = await brands(a, { isr: true });
  const waited = performance.now() - started;
  assert.ok(waited >= 1100 && waited < 3000, `waited ${waited}`);
  assert.deepEqual(degraded.value.data.brands, [{ name: "v1" }]);
  assert.equal(degraded.store.revalidate, 60);
  world.release();
  await world.settled();
  const fresh = await brands(a, { isr: true });
  assert.deepEqual(fresh.value.data.brands, [{ name: "v2" }]);
  assert.equal(fresh.store.revalidate, undefined);
  assert.equal(world.strapi.calls.length, 2);
  assert.deepEqual(world.purged, []);
});

test("a page stored with the previous answer is marked stale again once the new answer is stored", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = () =>
    a.request(
      () =>
        a.server.getCachedQuery({
          params: { locale: "uk" },
          query: PRODUCT,
          variables: { compositeId: "443-cola" },
          ...a.server.productReadSettings("443-cola")
        }),
      { isr: true }
    );
  world.strapi.answer = () => ({ name: "Cola" });
  await render();
  world.catalog.publish({ products: [{ odId: 443 }] });
  world.strapi.answer = () => ({ name: "Cola, new price" });
  world.hold();
  const degraded = await render();
  assert.equal(degraded.store.revalidate, 60);
  assert.deepEqual(world.purged, []);
  const released = Date.now();
  world.release();
  await world.settled();
  assert.ok(Date.now() - released >= 1900);
  assert.deepEqual(world.purged, [["catalog:p:443"]]);
  const healed = await render();
  assert.deepEqual(healed.value.data.products.data[0].attributes, {
    name: "Cola, new price"
  });
  assert.equal(healed.store.revalidate, undefined);
});

test("a page stored after a failed load retries it once and is marked stale when it succeeds", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  const render = () =>
    a.request(
      () =>
        a.server.getCachedQuery({
          params: { locale: "uk" },
          query: PRODUCT,
          variables: { compositeId: "443-cola" },
          ...a.server.productReadSettings("443-cola")
        }),
      { isr: true }
    );
  world.strapi.answer = () => ({ name: "Cola" });
  await render();
  world.catalog.publish({ products: [{ odId: 443 }] });
  world.strapi.answer = () => new TypeError("fetch failed");
  const degraded = await render();
  assert.equal(degraded.store.revalidate, 60);
  assert.deepEqual(degraded.value.data.products.data[0].attributes, {
    name: "Cola"
  });
  world.strapi.answer = () => ({ name: "Cola, new price" });
  await world.settled();
  assert.deepEqual(world.purged, [["catalog:p:443"]]);
  const healed = await render();
  assert.deepEqual(healed.value.data.products.data[0].attributes, {
    name: "Cola, new price"
  });
});

test("a cached page render takes the new answer when the source answers in time", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  world.strapi.answer = () => ({ name: "v2" });
  world.catalog.publish({ products: [{ odId: 9 }] });
  const render = await brands(a, { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "v2" }]);
  assert.equal(render.store.revalidate, undefined);
  assert.ok(render.store.tags.includes("catalog"));
});

test("a first read waits for the source, and a failure is thrown, never stored and retried next time", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => new TypeError("fetch failed");
  await assert.rejects(brands(a));
  await assert.rejects(brands(a, { isr: true }));
  assert.equal(world.dataEntries().length, 0);
  world.strapi.answer = () => ({ name: "v1" });
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 3);
});

test("a failed refresh keeps the previous answer and a worker retries it at most every thirty seconds", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.publish({ all: true }, a);
  world.strapi.answer = () => new TypeError("fetch failed");
  for (let read = 0; read < 5; read++) {
    assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
    await world.settled();
  }
  assert.equal(world.strapi.calls.length, 2);
  const now = originalNow();
  Date.now = () => now + 31_000;
  world.strapi.answer = () => ({ name: "v2" });
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
});

test("a load started before a publication neither joins nor outlives a read of the newer publication", async () => {
  const world = createWorld();
  const a = world.worker();
  world.hold();
  const early = brands(a);
  await sleep(20);
  await world.publish({ all: true }, a);
  world.strapi.answer = () => ({ name: "withdrawn" });
  const gate = world.strapi.gate;
  world.strapi.gate = null;
  const late = await brands(a);
  assert.deepEqual(late.value.data.brands, [{ name: "withdrawn" }]);
  assert.deepEqual(
    world.strapi.calls.map(({ revision }) => revision.split(":")[0]),
    ["1", "2"]
  );
  gate.resolve();
  assert.deepEqual((await early).value.data.brands, [{ name: "withdrawn" }]);
  await world.settled();
  const fresh = world.worker();
  assert.deepEqual((await brands(fresh)).value.data.brands, [
    { name: "withdrawn" }
  ]);
  assert.equal(world.dataEntries().length, 1);
});

test("an answer from before a publication that finishes after it is not kept as a fallback", async () => {
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  world.hold();
  world.strapi.answer = () => ({ name: "listed" });
  const early = brands(a);
  await sleep(20);
  const gate = world.strapi.gate;
  world.strapi.gate = null;
  world.strapi.answer = () => ({ name: "withdrawn" });
  await world.publish({ products: [{ odId: 7 }] }, b);
  assert.deepEqual((await brands(b)).value.data.brands, [
    { name: "withdrawn" }
  ]);
  gate.resolve();
  await early;
  await world.settled();
  for (let read = 0; read < 3; read++) {
    assert.deepEqual((await brands(b)).value.data.brands, [
      { name: "withdrawn" }
    ]);
  }
  assert.equal(world.dataEntries().length, 1);
});

test("a lost state copy or an evicted answer is a first read, never an old answer passed as current", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  world.remote.clear();
  world.setStateDown(true);
  const cold = world.worker();
  await assert.rejects(brands(cold));
  assert.equal(world.strapi.calls.length, 1);
  world.setStateDown(false);
  world.strapi.answer = () => ({ name: "reloaded" });
  assert.deepEqual((await brands(cold)).value.data.brands, [
    { name: "reloaded" }
  ]);
  assert.equal(world.strapi.calls.length, 2);
});

test("a cold worker uses the shared state copy while the CMS is down and keeps serving stored answers", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.publish({ products: [{ odId: 3 }] }, a);
  await brands(a);
  await world.settled();
  world.setStateDown(true);
  world.strapi.answer = () => new TypeError("fetch failed");
  const cold = world.worker();
  assert.deepEqual((await brands(cold)).value.data.brands, [{ name: "v1" }]);
  const render = await brands(world.worker(), { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "v1" }]);
  assert.equal(render.store.revalidate, 60);
});

test("a recreated or restored publication state never matches answers stored under earlier tokens", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  const lost = world.catalog.get();
  world.catalog.set({
    ...lost,
    epoch: "recreated",
    origin: [1, "fresh"],
    all: [[1, "fresh"]]
  });
  a.state.resetCatalogStateForTests();
  world.strapi.answer = () => ({ name: "after loss" });
  const render = await brands(a, { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "after loss" }]);
  assert.equal(world.strapi.calls.length, 2);
});

test("an answer stored before publications existed is a fallback until the first full publication", async () => {
  const world = createWorld();
  const { print } = appRequire("graphql");
  const variables = { locale: "uk", slug: "molfar" };
  const legacyKey = await world
    .newCache()
    .fetchCacheKey(
      `strapi-catalog-${JSON.stringify([
        "catalog-v2",
        "http://127.0.0.1:1337",
        print(QUERY),
        JSON.stringify(variables)
      ])}-[]`
    );
  const seedLegacy = () => {
    world.remote.clear();
    world.remote.set(legacyKey, {
      body: JSON.stringify({
        kind: "FETCH",
        data: {
          headers: {},
          body: JSON.stringify({ brands: [{ name: "legacy" }] }),
          status: 200,
          url: ""
        },
        revalidate: 31_536_000
      })
    });
  };
  const a = world.worker();
  seedLegacy();
  world.hold();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "legacy" }]);
  world.release();
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);

  seedLegacy();
  const b = world.worker();
  await world.publish({ products: [{ odId: 1 }] }, b);
  world.hold();
  assert.deepEqual((await brands(b)).value.data.brands, [{ name: "legacy" }]);
  world.release();
  await world.settled();

  seedLegacy();
  const c = world.worker();
  await world.publish({ all: true }, c);
  world.strapi.answer = () => ({ name: "published" });
  assert.deepEqual((await brands(c)).value.data.brands, [
    { name: "published" }
  ]);
});

test("a CMS without publication state keeps serving the catalog stored before publications", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  const calls = world.strapi.calls.length;
  const { STATE_PATH: path } = await import("./support/catalog-state.mjs");
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    String(input).endsWith(path)
      ? new Response("Not Found", { status: 404 })
      : previous(input, init);
  console.error = () => {};
  const b = world.worker();
  const { print } = appRequire("graphql");
  const legacyKey = await world
    .newCache()
    .fetchCacheKey(
      `strapi-catalog-${JSON.stringify([
        "catalog-v2",
        "http://127.0.0.1:1337",
        print(QUERY),
        JSON.stringify({ locale: "uk", slug: "molfar" })
      ])}-[]`
    );
  world.remote.set(legacyKey, {
    body: JSON.stringify({
      kind: "FETCH",
      data: {
        headers: {},
        body: JSON.stringify({ brands: [{ name: "legacy" }] }),
        status: 200,
        url: ""
      },
      revalidate: 31_536_000
    })
  });
  world.hold();
  const render = await brands(b, { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "legacy" }]);
  world.release();
  await world.settled();
  assert.equal(world.strapi.calls.length, calls + 1);
  assert.match(world.strapi.calls.at(-1).revision, /^0:legacy$/);
});

test("the last caller to leave a first read stops its request to the source", async () => {
  const world = createWorld();
  const a = world.worker();
  world.hold();
  const controller = new AbortController();
  const reading = brands(a, { signal: controller.signal });
  await sleep(20);
  controller.abort(new Error("caller left"));
  await assert.rejects(reading, /caller left/);
  await sleep(10);
  assert.equal(world.strapi.calls[0].signal.aborted, true);
  world.release();
});

test("page renders are tagged by product number and lists; data entries carry no tags", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = await a.request(
    () =>
      a.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId: "443-cola" },
        ...a.server.productReadSettings("443-cola")
      }),
    { isr: true }
  );
  assert.deepEqual(render.store.tags, ["catalog", "catalog:p:443"]);
  for (const { tags } of world.dataEntries()) assert.equal(tags, "");
  const listing = await brands(a, {
    isr: true,
    pageTags: [a.reader.LISTS_PAGE_TAG]
  });
  assert.deepEqual(listing.store.tags, ["catalog", "catalog:lists"]);
});

test("a product answer missing for an unknown id is not stored, but a removal of a known product is", async () => {
  const world = createWorld();
  const a = world.worker();
  const product = (id) =>
    a.request(() =>
      a.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId: id },
        ...a.server.productReadSettings(id)
      })
    );
  world.strapi.answer = () => undefined;
  for (let index = 0; index < 5; index++) await product(`443-probe-${index}`);
  assert.equal(world.dataEntries().length, 0);
  world.strapi.answer = () => ({ name: "Cola" });
  await product("443-cola");
  assert.equal(world.dataEntries().length, 1);
  await world.publish({ products: [{ odId: 443 }] }, a);
  world.strapi.answer = () => undefined;
  await product("443-cola");
  await world.settled();
  assert.equal(world.dataEntries().length, 2);
  assert.deepEqual((await product("443-cola")).value.data.products, {
    data: []
  });
});

test("a render that straddles a publication of its data is stored for a second at most", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = (change) =>
    a.request(
      async () => {
        await a.server.getCachedQuery({
          params: { locale: "uk" },
          query: PRODUCT,
          variables: { compositeId: "443-cola" },
          ...a.server.productReadSettings("443-cola")
        });
        if (change) world.catalog.publish(change);
        await sleep(150);
        await a.reader.confirmCatalogRender();
      },
      { isr: true }
    );
  assert.equal((await render()).store.revalidate, undefined);
  assert.equal(
    (await render({ products: [{ odId: 444 }] })).store.revalidate,
    undefined
  );
  assert.equal(
    (await render({ products: [{ odId: 443 }] })).store.revalidate,
    1
  );
});

test("workers refreshing one answer each send one request per publication with the same identity", async () => {
  const world = createWorld();
  const workers = [world.worker(), world.worker()];
  for (const worker of workers) await brands(worker);
  await world.publish({ all: true }, ...workers);
  world.hold();
  const reads = workers.flatMap((worker) => [brands(worker), brands(worker)]);
  await sleep(50);
  world.release();
  await Promise.all(reads);
  await world.settled();
  const refreshes = world.strapi.calls.slice(1);
  assert.equal(refreshes.length, 2);
  assert.equal(refreshes[0].revision, refreshes[1].revision);
  assert.deepEqual(refreshes[0].variables, refreshes[1].variables);
});

test("an answer too large for the data cache is returned but not stored", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  const size = Math.floor(2.1 * 1024 * 1024);
  world.strapi.answer = () => ({ name: "x".repeat(size) });
  const { value } = await brands(a);
  assert.equal(value.data.brands[0].name.length, size);
  assert.equal(world.dataEntries().length, 0);
});
