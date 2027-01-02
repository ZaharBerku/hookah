import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";

import {
  STATE_PATH,
  createCatalogState,
  stateResponse
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound, runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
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
const originalEnv = { ...process.env };
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  Date.now = originalNow;
  delete globalThis[REQUEST_CONTEXT];
  for (const key of ["VERCEL_ENV", "VERCEL_DEPLOYMENT_ID"]) {
    if (key in originalEnv) process.env[key] = originalEnv[key];
    else delete process.env[key];
  }
});
after(() => {
  globalThis.fetch = originalFetch;
});

// The Vercel data cache client that Next 14 shipped and Next 16 leaves to the platform: one memory
// per process, cleared for each request, in front of the remote cache the world serves.
class SuspenseCache {
  static memory = new Map();

  resetRequestCache() {
    SuspenseCache.memory.clear();
  }

  async revalidateTag() {}

  async get(key, ctx) {
    if (ctx?.kind !== "FETCH") return null;
    const remembered = SuspenseCache.memory.get(key);
    if (remembered) return remembered;
    try {
      const response = await fetch(
        `https://suspense.test/v1/suspense-cache/${key}`,
        {
          method: "GET",
          headers: { "x-vercel-cache-tags": ctx.tags?.join(",") || "" }
        }
      );
      if (!response.ok) return null;
      const value = await response.json();
      if (value?.kind !== "FETCH") return null;
      const fresh = response.headers.get("x-vercel-cache-state") === "fresh";
      const age = Number(response.headers.get("age") || 0);
      const entry = {
        value,
        lastModified: fresh
          ? Date.now() - age * 1000
          : Date.now() - 31_536_000_000
      };
      SuspenseCache.memory.set(key, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async set(key, data, ctx) {
    if (!ctx.fetchCache) return;
    SuspenseCache.memory.set(key, { value: data, lastModified: Date.now() });
    try {
      await fetch(`https://suspense.test/v1/suspense-cache/${key}`, {
        method: "POST",
        headers: { "x-vercel-cache-tags": ctx.tags?.join(",") || "" },
        body: JSON.stringify({ ...data, tags: undefined })
      });
    } catch {
      return;
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition) => {
  for (let attempt = 0; !condition(); attempt++) {
    assert.ok(attempt < 200, "the condition did not hold within two seconds");
    await sleep(10);
  }
};
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const cola = { odId: 443, compositeId: "443-cola" };

// A shared Vercel data cache behind Next's own FetchCache client, a CMS with a
// publication state and its own clock, and storefront workers that each load their own modules.
const createWorld = () => {
  const remote = new Map();
  const catalog = createCatalogState();
  const strapi = {
    calls: [],
    answer: () => ({ name: "v1" }),
    raw: null,
    gate: null
  };
  const background = [];
  const purged = [];
  const stateCalls = [];
  let stateDown = false;
  let stateBusy = 0;
  let stateGate = null;
  let hangWrites = false;
  let hangReads = false;
  globalThis[REQUEST_CONTEXT] = {
    get: () => ({
      waitUntil: (promise) => background.push(promise),
      purge: {
        dangerouslyDeleteByTag: async (tags) => {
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
        if (hangReads && !key.includes("state")) await new Promise(() => {});
        const entry = remote.get(key);
        return entry
          ? new Response(entry.body, {
              headers: { "x-vercel-cache-state": "fresh", age: "0" }
            })
          : new Response(null, { status: 404 });
      }
      if (hangWrites && init.headers["x-vercel-cache-tags"] === "") {
        const body = JSON.parse(init.body);
        if (body.data?.body?.startsWith('{"v":4')) await new Promise(() => {});
      }
      remote.set(key, {
        body: init.body,
        tags: init.headers["x-vercel-cache-tags"]
      });
      return new Response(null, { status: 200 });
    }
    if (url.pathname === STATE_PATH) {
      if (stateBusy > 0) {
        stateBusy--;
        stateCalls.push({ status: 503 });
        return Response.json({ error: "BUSY" }, { status: 503 });
      }
      if (stateDown) {
        stateCalls.push({ status: "failed" });
        throw new TypeError("fetch failed");
      }
      const response = stateResponse(catalog, init);
      stateCalls.push({ status: response.status });
      if (stateGate) {
        const gate = stateGate;
        stateGate = null;
        await new Promise((resolve, reject) => {
          gate.promise.then(resolve);
          init.signal?.addEventListener(
            "abort",
            () => reject(init.signal.reason),
            {
              once: true
            }
          );
        });
      }
      return response;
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
    if (strapi.raw) return Response.json(await strapi.raw(call));
    const answer = strapi.answer(call);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer;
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
      minimalMode: true,
      requestHeaders: {},
      maxMemoryCacheSize: 50 * 1024 * 1024,
      flushToDisk: false,
      previewProps: { previewModeId: "preview" },
      prerenderManifest: {
        version: 4,
        routes: {},
        dynamicRoutes: {},
        notFoundRoutes: [],
        preview: { previewModeId: "preview" }
      },
      fetchCacheKeyPrefix: "",
      allowedRevalidateHeaderKeys: [],
      CurCacheHandler: SuspenseCache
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
    const list = load(join(src, "lib/productList.ts"));
    const route = load(join(src, "lib/productRoute.ts"));
    const compatible = load(join(src, "lib/compatibleParts.ts"));
    const companions = load(join(src, "lib/companionProducts.ts"));
    const request = async (fn, { isr = false } = {}) => {
      const store = {
        incrementalCache: newCache(),
        urlPathname: "/uk/page",
        isStaticGeneration: isr,
        nextFetchId: 1
      };
      const value = await runInRender(store, fn);
      return { value, store };
    };
    // A render that ends in an error still shows what it set on its store.
    const attempt = async (fn, { isr = true, prerender = false } = {}) => {
      const store = {
        incrementalCache: newCache(),
        urlPathname: "/uk/page",
        isStaticGeneration: isr,
        isPrerendering: prerender,
        nextFetchId: 1
      };
      try {
        return {
          value: await runInRender(store, fn),
          store
        };
      } catch (error) {
        return { error, store };
      }
    };
    return {
      server,
      reader,
      state,
      list,
      route,
      compatible,
      companions,
      request,
      attempt
    };
  };

  // Parts of a large answer are not JSON on their own.
  const entries = () =>
    [...remote.entries()].flatMap(([key, { body, tags }]) => {
      let stored;
      try {
        stored = JSON.parse(JSON.parse(body).data?.body ?? "null");
      } catch {
        return [];
      }
      return stored?.v === 4 ? [{ key, tags, entry: stored }] : [];
    });

  return {
    remote,
    catalog,
    strapi,
    background,
    purged,
    stateCalls,
    worker,
    entries,
    dataEntries: entries,
    newCache,
    setStateDown: (down) => {
      stateDown = down;
    },
    busyState(times) {
      stateBusy = times;
    },
    holdState() {
      stateGate = Promise.withResolvers();
      return stateGate;
    },
    hangWrites(hang = true) {
      hangWrites = hang;
    },
    hangReads(hang = true) {
      hangReads = hang;
    },
    // Next keeps one memory copy per process; a cleared copy makes the eviction visible to every worker.
    evict(predicate) {
      for (const { key, entry } of entries()) {
        if (predicate(entry)) remote.delete(key);
      }
      newCache();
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

const productRead = (worker, compositeId, { isr = false, signal } = {}) =>
  worker.request(
    () =>
      worker.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId },
        ...worker.server.productReadSettings("uk", compositeId),
        ...(signal && { signal })
      }),
    { isr }
  );

const busy = () =>
  Response.json(
    { errors: [{ message: "Catalog temporarily unavailable" }] },
    { status: 503 }
  );

const productOf = (result) =>
  result.value.data.products.data[0]?.attributes ?? null;

const msOf = (state) => Date.parse(state.publishedAt);

test("a read is stored once per key and served to every worker from the data cache", async () => {
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  await world.settled();
  assert.deepEqual((await brands(b)).value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 1);
  const state = world.catalog.get();
  assert.equal(world.strapi.calls[0].revision, `1:${msOf(state)}`);
  assert.deepEqual(world.strapi.calls[0].variables, {
    locale: "uk",
    slug: "molfar"
  });
  const [stored] = world.entries();
  assert.equal(world.entries().length, 1);
  assert.equal(stored.tags, "");
  assert.deepEqual(stored.entry.publication, [1, msOf(state)]);
});

test("after a publication the first requests already get the new answer from one shared load", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  world.strapi.answer = () => ({ name: "v2" });
  const published = await world.publish({ products: [{ odId: 5 }] }, a);
  const reads = await Promise.all(Array.from({ length: 20 }, () => brands(a)));
  for (const { value } of reads)
    assert.deepEqual(value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 2);
  assert.equal(world.strapi.calls[1].revision, `2:${msOf(published)}`);
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 2);
  assert.equal(world.entries().length, 1);
});

test("a request whose new answer stays late gets the previous one and marks no page", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  world.strapi.answer = () => ({ name: "v2" });
  await world.publish({ products: [{ odId: 5 }] }, a);
  world.hold();
  const started = performance.now();
  const reads = await Promise.all(Array.from({ length: 20 }, () => brands(a)));
  const waited = performance.now() - started;
  assert.ok(waited >= 1900 && waited < 3500, `waited ${waited}`);
  for (const { value } of reads)
    assert.deepEqual(value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 2);
  world.release();
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 2);
  assert.deepEqual(world.purged, []);
});

test("a reader that leaves while the new answer loads does not stop it for the next one", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  world.strapi.answer = () => ({ name: "v2" });
  await world.publish({ products: [{ odId: 5 }] }, a);
  world.hold();
  const controller = new AbortController();
  const reading = brands(a, { signal: controller.signal });
  await sleep(50);
  controller.abort(new Error("caller left"));
  await assert.rejects(reading, /caller left/);
  assert.equal(world.strapi.calls[1].signal.aborted, false);
  world.release();
  await world.settled();
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 2);
});

test("a cached page render waits for the new answer, then keeps the previous one for at most a minute", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  world.strapi.answer = () => ({ name: "v2" });
  world.catalog.publish({ all: true });
  world.hold();
  const started = performance.now();
  const degraded = await brands(a, { isr: true });
  const waited = performance.now() - started;
  assert.ok(waited >= 1900 && waited < 3500, `waited ${waited}`);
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

test("a page stored with the previous answer is deleted once the new answer is stored", async () => {
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola", { isr: true });
  await world.settled();
  world.catalog.publish({ products: [cola] });
  world.strapi.answer = () => ({ name: "Cola, new price" });
  world.hold();
  const degraded = await productRead(a, "443-cola", { isr: true });
  assert.equal(degraded.store.revalidate, 60);
  assert.deepEqual(world.purged, []);
  const released = Date.now();
  world.release();
  await world.settled();
  assert.ok(Date.now() - released >= 1900);
  assert.deepEqual(world.purged, [["catalog:c:443-cola"]]);
  const healed = await productRead(a, "443-cola", { isr: true });
  assert.deepEqual(productOf(healed), { name: "Cola, new price" });
  assert.equal(healed.store.revalidate, undefined);
});

test("a page stored after a failed load retries it once and is deleted when it succeeds", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola", { isr: true });
  await world.settled();
  world.catalog.publish({ products: [cola] });
  world.strapi.answer = () => new TypeError("fetch failed");
  const degraded = await productRead(a, "443-cola", { isr: true });
  assert.equal(degraded.store.revalidate, 60);
  assert.deepEqual(productOf(degraded), { name: "Cola" });
  world.strapi.answer = () => ({ name: "Cola, new price" });
  await world.settled();
  assert.deepEqual(world.purged, [["catalog:c:443-cola"]]);
  const healed = await productRead(a, "443-cola", { isr: true });
  assert.deepEqual(productOf(healed), { name: "Cola, new price" });
});

test("a cached page render takes the new answer when the source answers in time", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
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
  assert.equal(world.entries().length, 0);
  world.strapi.answer = () => ({ name: "v1" });
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  assert.equal(world.strapi.calls.length, 3);
});

test("a failed refresh keeps the previous answer and a worker retries it at most every thirty seconds", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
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
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v2" }]);
  assert.equal(world.strapi.calls.length, 3);
});

test("the last successful answer outlives several publications without a read in between", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola 250" });
  await productRead(a, "443-cola");
  await brands(a);
  await world.settled();
  await world.publish({ products: [cola] }, a);
  await world.publish({ products: [cola] }, a);
  await world.publish({ all: true }, a);
  await world.publish({ products: [{ odId: 65, compositeId: "65-tonic" }] }, a);
  world.strapi.answer = () => new TypeError("fetch failed");
  for (const worker of [a, world.worker()]) {
    assert.deepEqual(productOf(await productRead(worker, "443-cola")), {
      name: "Cola 250"
    });
    assert.deepEqual((await brands(worker)).value.data.brands, [
      { name: "Cola 250" }
    ]);
    const render = await productRead(worker, "443-cola", { isr: true });
    assert.deepEqual(productOf(render), { name: "Cola 250" });
    assert.equal(render.store.revalidate, 60);
    await world.settled();
  }
  world.strapi.answer = () => ({ name: "Cola 275" });
  const healed = await productRead(world.worker(), "443-cola", { isr: true });
  assert.deepEqual(productOf(healed), { name: "Cola 275" });
});

test("a positive answer loaded before a withdrawal is never served after it, even when it lands last", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await world.settled();
  const repriced = await world.publish({ products: [cola] }, a);
  const early = `${repriced.revision}:${msOf(repriced)}`;
  world.strapi.answer = (call) =>
    call.revision === early ? { name: "Cola" } : undefined;
  world.hold();
  assert.deepEqual(productOf(await productRead(a, "443-cola")), {
    name: "Cola"
  });
  const gate = world.strapi.gate;
  world.strapi.gate = null;

  const b = world.worker();
  const withdrawn = await world.publish(
    { products: [cola], withdraw: ["uk:443-cola"] },
    b
  );
  assert.equal(productOf(await productRead(b, "443-cola")), null);
  await until(() =>
    world
      .entries()
      .some(({ entry }) => entry.publication[0] === withdrawn.revision)
  );
  world.evict(() => true);
  gate.resolve();
  await world.settled();
  assert.deepEqual(
    world.entries().map(({ entry }) => entry.publication),
    [[repriced.revision, msOf(repriced)]]
  );

  world.strapi.answer = () => new TypeError("fetch failed");
  for (const worker of [a, b, world.worker()]) {
    await assert.rejects(productRead(worker, "443-cola", { isr: true }));
    await assert.rejects(productRead(worker, "443-cola"));
  }
  world.strapi.answer = () => undefined;
  assert.equal(productOf(await productRead(world.worker(), "443-cola")), null);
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
  assert.equal(world.entries().length, 1);
});

test("an answer from before a publication that finishes after it does not replace the newer one", async () => {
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
    assert.deepEqual((await brands(world.worker())).value.data.brands, [
      { name: "withdrawn" }
    ]);
  }
  assert.equal(world.entries().length, 1);
});

test("a lost state copy or an evicted answer is a first read, never an old answer passed as current", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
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

test("a worker whose state requests fail takes a newer state another worker shared", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await productRead(b, "443-cola");
  await world.settled();
  world.strapi.answer = () => new TypeError("fetch failed");
  await world.publish({ products: [cola], withdraw: ["uk:443-cola"] }, a);
  world.setStateDown(true);
  const now = originalNow();
  Date.now = () => now + 1500;
  await productRead(b, "443-cola");
  await world.settled();
  for (let read = 0; read < 2; read++) {
    await assert.rejects(productRead(b, "443-cola"));
    await assert.rejects(productRead(b, "443-cola", { isr: true }));
  }
  assert.ok(
    world.stateCalls.filter(({ status }) => status === "failed").length <= 2
  );
});

test("a worker that stayed idle for a few seconds checks the publication state before answering", async () => {
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await productRead(b, "443-cola");
  await world.settled();
  world.strapi.answer = () => undefined;
  await world.publish({ products: [cola], withdraw: ["uk:443-cola"] }, a);
  const now = originalNow();
  Date.now = () => now + 5000;
  assert.equal(productOf(await productRead(b, "443-cola")), null);
});

test("an idle worker whose state request hangs answers within a bound from the state it has", async () => {
  console.error = () => {};
  const world = createWorld();
  const b = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(b, "443-cola");
  await world.settled();
  const gate = world.holdState();
  const now = originalNow();
  Date.now = () => now + 5000;
  const started = performance.now();
  const { value } = await b.request(() =>
    b.reader.catalogReadResult({
      key: ["idle-bound"],
      load: async () => "loaded"
    })
  );
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(value, {
    value: "loaded",
    current: true,
    state: world.catalog.get(),
    confirmed: false
  });
  gate.resolve();
});

test("a product path answered from before a publication is reported as not current", async () => {
  const world = createWorld();
  const old = ["hookah", "karma", "1-moved"];
  const moved = ["hookah", "other", "1-moved"];
  let path = old;
  world.strapi.raw = () => {
    const route = { compositeId: "1-moved", number: 1, path };
    return { data: { productRoute: { exact: route, byNumber: route } } };
  };
  const a = world.worker();
  const lookup = async () =>
    (await a.request(() => a.route.findProductRoute("uk", "1-moved"))).value;
  assert.deepEqual(await lookup(), { path: old, current: true });
  await world.settled();
  path = moved;
  world.hold();
  await world.publish({ all: true }, a);
  assert.deepEqual(await lookup(), { path: old, current: false });
  world.release();
  await world.settled();
  assert.deepEqual(await lookup(), { path: moved, current: true });
});

test("a fresh product path lookup checks the publication state a worker has not seen yet", async () => {
  const world = createWorld();
  const old = ["hookah", "karma", "1-moved"];
  let path = old;
  world.strapi.raw = () => {
    const route = { compositeId: "1-moved", number: 1, path };
    return { data: { productRoute: { exact: route, byNumber: route } } };
  };
  const a = world.worker();
  const lookup = async (options) =>
    (await a.request(() => a.route.findProductRoute("uk", "1-moved", options)))
      .value;
  assert.deepEqual(await lookup(), { path: old, current: true });
  await world.settled();
  path = ["hookah", "other", "1-moved"];
  world.hold();
  await world.publish({ all: true });
  assert.deepEqual(await lookup(), { path: old, current: true });
  assert.deepEqual(await lookup({ fresh: true }), {
    path: old,
    current: false
  });
  world.release();
  await world.settled();
});

test("a warm worker waits for slow publication confirmation before reporting a retirement", async (t) => {
  const world = createWorld();
  const worker = world.worker();
  await brands(worker);
  await world.settled();
  const id = "621-kalyan-karma-3-0-clear-walnut";
  world.strapi.raw = ({ operation }) =>
    operation === "GetProductRoute"
      ? { data: { productRoute: { exact: null, byNumber: null } } }
      : { data: { brand: { meta: { pagination: { total: 49 } } } } };
  const gate = world.holdState();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = worker.request(() =>
    worker.route.findProductRoute("uk", id, {
      fresh: true,
      verifyRetirement: true
    })
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(550);
  gate.resolve();
  assert.deepEqual((await pending).value, { current: true, retired: true });
  assert.deepEqual(
    world.strapi.calls.slice(1).map(({ operation }) => operation),
    ["GetProductRoute", "GetRetiredBrandTotal"]
  );
});

const retiredId = "621-kalyan-karma-3-0-clear-walnut";
const checkRetirement = async (worker) =>
  (
    await worker.request(() =>
      worker.route.findProductRoute("uk", retiredId, {
        fresh: true,
        verifyRetirement: true
      })
    )
  ).value;
const missingRoute = {
  data: { productRoute: { exact: null, byNumber: null } }
};
const brandCount = (total) => ({
  data: { brand: { meta: { pagination: { total } } } }
});

test("retirement counts from overlapping publications never share an Apollo request", async () => {
  const world = createWorld();
  const worker = world.worker();
  const gate = Promise.withResolvers();
  let first = true;
  world.strapi.raw = async ({ operation }) => {
    if (operation === "GetProductRoute") return missingRoute;
    if (first) {
      first = false;
      await gate.promise;
      return brandCount(49);
    }
    return brandCount(0);
  };
  const pending = checkRetirement(worker);
  await until(() => !first);
  world.catalog.publish({ all: true });
  const overlap = checkRetirement(worker);
  await until(() => world.strapi.calls.length >= 3);
  gate.resolve();
  const answers = await Promise.all([pending, overlap]);
  await world.settled();
  answers.push(await checkRetirement(worker));
  assert.deepEqual(
    answers.map((answer) => answer.retired),
    [undefined, undefined, undefined]
  );
  assert.deepEqual(
    world.strapi.calls
      .filter(({ operation }) => operation === "GetRetiredBrandTotal")
      .map(({ revision }) => revision?.split(":")[0]),
    ["1", "2"]
  );
});

test("a retirement requires the original publication after a positive brand count", async () => {
  console.error = () => {};
  for (const change of ["relisted", "offline", "restored"]) {
    const world = createWorld();
    const worker = world.worker();
    const older = world.catalog.get();
    world.catalog.publish({ all: true });
    const byNumber = {
      number: 621,
      compositeId: "621-new",
      path: ["hookah", "karma", "621-new"]
    };
    let listed = false;
    world.strapi.raw = ({ operation }) => {
      if (operation === "GetProductRoute") {
        return listed
          ? { data: { productRoute: { exact: null, byNumber } } }
          : missingRoute;
      }
      if (change === "offline") world.setStateDown(true);
      if (change === "restored") world.catalog.set(older);
      if (change === "relisted") {
        listed = true;
        world.catalog.publish({ products: [{ odId: 621 }] });
      }
      return brandCount(1);
    };
    assert.equal((await checkRetirement(worker)).retired, undefined, change);
    if (listed) {
      assert.deepEqual(await checkRetirement(worker), {
        path: byNumber.path,
        current: true
      });
    }
  }
});

test("a change to another product invalidates the retirement count but keeps the path", async () => {
  const world = createWorld();
  const worker = world.worker();
  let total = 49;
  world.strapi.raw = ({ operation }) =>
    operation === "GetProductRoute" ? missingRoute : brandCount(total);
  for (let i = 0; i < 2; i++) {
    assert.equal((await checkRetirement(worker)).retired, true);
    await world.settled();
  }
  total = 0;
  world.catalog.publish({ products: [{ odId: 626 }] });
  assert.equal((await checkRetirement(worker)).retired, undefined);
  assert.deepEqual(
    world.strapi.calls.map(({ operation }) => operation),
    ["GetProductRoute", "GetRetiredBrandTotal", "GetRetiredBrandTotal"]
  );
});

test("a fresh lookup while the CMS state is unreachable answers from the state the worker has", async () => {
  console.error = () => {};
  const world = createWorld();
  const path = ["hookah", "karma", "1-moved"];
  world.strapi.raw = () => {
    const route = { compositeId: "1-moved", number: 1, path };
    return { data: { productRoute: { exact: null, byNumber: route } } };
  };
  const a = world.worker();
  const lookup = async () =>
    (
      await a.request(() =>
        a.route.findProductRoute("uk", "1-previous", { fresh: true })
      )
    ).value;
  assert.deepEqual(await lookup(), { path, current: true });
  await world.settled();
  world.setStateDown(true);
  world.strapi.raw = () => ({ errors: [{ message: "down" }] });
  const now = originalNow();
  Date.now = () => now + 5000;
  assert.deepEqual(await lookup(), { path, current: true });
});

test("a product moved under the same segment is redirected permanently only once the CMS confirms the state", async () => {
  console.error = () => {};
  const world = createWorld();
  const old = ["hookah", "karma", "1-moved"];
  const moved = ["hookah", "other", "1-moved"];
  let path = old;
  world.strapi.raw = () => {
    const route = { compositeId: "1-moved", number: 1, path };
    return { data: { productRoute: { exact: route, byNumber: route } } };
  };
  const a = world.worker();
  const lookup = async (options) =>
    (await a.request(() => a.route.findProductRoute("uk", "1-moved", options)))
      .value;
  assert.deepEqual(await lookup({ fresh: true }), { path: old, current: true });
  await world.settled();
  path = moved;
  world.catalog.publish({ products: [{ odId: 1, compositeId: "1-moved" }] });
  const gate = world.holdState();
  assert.deepEqual(await lookup({ fresh: true }), {
    path: old,
    current: false
  });
  gate.resolve();
  await world.settled();
  await lookup({ fresh: true });
  await world.settled();
  assert.deepEqual(await lookup({ fresh: true }), {
    path: moved,
    current: true
  });
});

test("a warmed old address keeps its permanent redirect while the CMS state does not answer", async () => {
  console.error = () => {};
  const world = createWorld();
  const path = ["hookah", "karma", "1-current"];
  world.strapi.raw = () => {
    const route = { compositeId: "1-current", number: 1, path };
    return { data: { productRoute: { exact: null, byNumber: route } } };
  };
  const a = world.worker();
  const lookup = async (id, options) =>
    (await a.request(() => a.route.findProductRoute("uk", id, options))).value;
  for (const id of ["1", "1-previous"]) {
    assert.deepEqual(await lookup(id, { fresh: true }), {
      path,
      current: true
    });
  }
  await world.settled();
  world.setStateDown(true);
  world.strapi.raw = () => ({ errors: [{ message: "down" }] });
  for (const id of ["1", "1-previous"]) {
    assert.deepEqual(await lookup(id), { path, current: true });
    assert.deepEqual(await lookup(id, { fresh: true }), {
      path,
      current: true
    });
  }
});

const movedRoute = (path) => () => {
  const route = { compositeId: "1-moved", number: 1, path };
  return { data: { productRoute: { exact: null, byNumber: route } } };
};

test("a redirect's first lookup on a worker idle for a few seconds answers at once from the state it has", async () => {
  const world = createWorld();
  const path = ["hookah", "karma", "1-moved"];
  world.strapi.raw = movedRoute(path);
  const a = world.worker();
  const lookup = async () =>
    (await a.request(() => a.route.findProductRoute("uk", "1-previous"))).value;
  assert.deepEqual(await lookup(), { path, current: true });
  await world.settled();
  const gate = world.holdState();
  const now = originalNow();
  Date.now = () => now + 5000;
  const started = performance.now();
  assert.deepEqual(await lookup(), { path, current: true });
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 250, `${elapsed} ms`);
  gate.resolve();
  await world.settled();
});

test("a redirect's lookup after a publication of its product answers at once with the last path", async () => {
  const world = createWorld();
  const path = ["hookah", "karma", "1-moved"];
  world.strapi.raw = movedRoute(path);
  const a = world.worker();
  const lookup = async () =>
    (await a.request(() => a.route.findProductRoute("uk", "1-previous"))).value;
  assert.deepEqual(await lookup(), { path, current: true });
  await world.settled();
  await world.publish({ products: [{ odId: 1, compositeId: "1-moved" }] }, a);
  world.hold();
  const started = performance.now();
  const answer = await lookup();
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 250, `${elapsed} ms`);
  assert.deepEqual(answer.path, path);
  world.release();
  await world.settled();
  assert.deepEqual(await lookup(), { path, current: true });
});

test("on an idle worker the fresh check of a withdrawn product's old address finds no path", async () => {
  const world = createWorld();
  let route = ["hookah", "karma", "1-moved"];
  world.strapi.raw = () => movedRoute(route)();
  const a = world.worker();
  const b = world.worker();
  const lookup = async (worker, options) =>
    (
      await worker.request(() =>
        worker.route.findProductRoute("uk", "1-previous", options)
      )
    ).value;
  await lookup(a);
  await lookup(b);
  await world.settled();
  route = null;
  world.strapi.raw = () => ({
    data: { productRoute: { exact: null, byNumber: null } }
  });
  await world.publish(
    {
      products: [{ odId: 1, compositeId: "1-moved" }],
      withdraw: ["uk:1-moved"]
    },
    a
  );
  assert.deepEqual(await lookup(a, { fresh: true }), {
    path: undefined,
    current: true
  });
  await world.settled();
  const now = originalNow();
  Date.now = () => now + 5000;
  assert.deepEqual(await lookup(b, { fresh: true }), {
    path: undefined,
    current: true
  });
});

test("a fresh lookup waits at most half a second for a CMS state that hangs, then answers from the state it has", async () => {
  console.error = () => {};
  const world = createWorld();
  const path = ["hookah", "karma", "1-moved"];
  world.strapi.raw = movedRoute(path);
  const a = world.worker();
  const lookup = async (options) =>
    (
      await a.request(() =>
        a.route.findProductRoute("uk", "1-previous", options)
      )
    ).value;
  assert.deepEqual(await lookup(), { path, current: true });
  await world.settled();
  const gate = world.holdState();
  const started = performance.now();
  assert.deepEqual(await lookup({ fresh: true }), { path, current: true });
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 450 && elapsed < 1000, `${elapsed} ms`);
  gate.resolve();
  await world.settled();
});

test("a product page keeps its last compatible parts and companions, even empty ones, while the source hangs after a publication", async () => {
  console.error = () => {};
  const world = createWorld();
  world.strapi.raw = ({ operation }) =>
    operation === "GetCompatibleParts"
      ? { data: { compatibleParts: [] } }
      : { data: { companionProducts: [] } };
  const a = world.worker();
  const sections = () =>
    a.request(
      () =>
        Promise.all([
          a.compatible.loadCompatibleParts("1-hookah", "uk", { onPage: true }),
          a.companions.loadCompanionProducts("1-hookah", "uk", {
            onPage: true
          })
        ]),
      { isr: true }
    );
  assert.deepEqual((await sections()).value, [[], []]);
  await world.settled();
  await world.publish({ all: true }, a);
  world.hold();
  const started = performance.now();
  const { value } = await sections();
  const elapsed = performance.now() - started;
  world.release();
  await world.settled();
  assert.deepEqual(value, [[], []]);
  assert.ok(elapsed < 3500, `${elapsed} ms`);
});

const productPageWorld = () => {
  const world = createWorld();
  world.strapi.raw = ({ operation }) =>
    operation === "GetCompatibleParts"
      ? { data: { compatibleParts: [] } }
      : operation === "GetCompanionProducts"
        ? { data: { companionProducts: [] } }
        : { data: { products: { data: [{ attributes: { name: "Cola" } }] } } };
  // The product, then its sections, as the product page reads them.
  const render = (worker) =>
    worker.request(
      async () => {
        const product = await worker.server.getCachedQuery({
          params: { locale: "uk" },
          query: PRODUCT,
          variables: { compositeId: "443-cola" },
          ...worker.server.productReadSettings("uk", "443-cola")
        });
        const sections = await Promise.all([
          worker.compatible.loadCompatibleParts("443-cola", "uk", {
            onPage: true
          }),
          worker.companions.loadCompanionProducts("443-cola", "uk", {
            onPage: true
          })
        ]);
        return { product: product.data.products.data[0].attributes, sections };
      },
      { isr: true }
    );
  return { world, render };
};

test("a product page render waits once for its new answers, then keeps the previous ones of later reads", async () => {
  console.error = () => {};
  const { world, render } = productPageWorld();
  const a = world.worker();
  await render(a);
  await world.settled();
  await world.publish({ all: true }, a);
  world.hold();
  const started = performance.now();
  const { value, store } = await render(a);
  const elapsed = performance.now() - started;
  world.release();
  await world.settled();
  assert.ok(elapsed >= 1900 && elapsed < 2700, `${elapsed} ms`);
  assert.deepEqual(value, { product: { name: "Cola" }, sections: [[], []] });
  assert.equal(store.revalidate, 60);
});

test("a product page whose sections kept their previous answers is deleted once they are stored", async () => {
  console.error = () => {};
  const { world, render } = productPageWorld();
  const a = world.worker();
  await render(a);
  await world.settled();
  await world.publish(
    { products: [{ odId: 600, compositeId: "600-coco" }] },
    a
  );
  world.hold();
  const { store } = await render(a);
  assert.equal(store.revalidate, 60);
  assert.deepEqual(world.purged, []);
  world.release();
  await world.settled();
  assert.deepEqual(world.purged, [["catalog:c:443-cola"]]);
});

test("a listing shown from its previous answer is deleted alone once the new answer is stored", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  const pageTags = [a.reader.LISTS_PAGE_TAG, "catalog:l:hookah"];
  const listing = () => brands(a, { isr: true, pageTags });
  await listing();
  await world.settled();
  await world.publish({ all: true }, a);
  world.strapi.answer = () => ({ name: "v2" });
  world.hold();
  const { value, store } = await listing();
  world.release();
  await world.settled();
  assert.deepEqual(value.data.brands, [{ name: "v1" }]);
  assert.equal(store.revalidate, 60);
  assert.equal(world.purged.length, 1, JSON.stringify(world.purged));
  const [[own, ...others]] = world.purged;
  assert.match(own, /^catalog:r:/);
  assert.deepEqual(others, []);
  assert.ok(store.tags.includes(own));
  assert.deepEqual((await listing()).value.data.brands, [{ name: "v2" }]);
});

test("an answer stored after a page was marked stale marks it stale again", async () => {
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola", { isr: true });
  await world.settled();
  for (const price of ["new price", "newer price"]) {
    world.catalog.publish({ products: [cola] });
    world.strapi.answer = () => ({ name: `Cola, ${price}` });
    world.hold();
    await productRead(a, "443-cola", { isr: true });
    world.release();
    await world.settled();
  }
  assert.deepEqual(world.purged, [
    ["catalog:c:443-cola"],
    ["catalog:c:443-cola"]
  ]);
});

const hookahCard = (index) => ({
  attributes: {
    name: `Hookah ${index}`,
    compositeId: `${index}-hookah`,
    category: { data: { attributes: { name: "hookah" } } },
    brand: { data: { attributes: { name: "Karma", slug: "karma" } } }
  }
});

// A hookah list split into products in stock and, after them, shafts and sold-out products.
const splitListWorld = ({ headTotal, tailTotal }) => {
  const world = createWorld();
  world.strapi.raw = ({ operation, variables }) => {
    if (operation !== "GetProductsRange" && operation !== "GetProductsOrder") {
      return { data: { brands: [], products: { data: [] } } };
    }
    const head = JSON.stringify(variables.filters).includes('"not"');
    const ids = JSON.stringify(variables.filters).match(
      /"compositeId":\{"in":(\[[^\]]*\])/
    );
    if (ids) {
      const cards = JSON.parse(ids[1]).map((id) =>
        hookahCard(parseInt(id, 10))
      );
      return {
        data: {
          products: {
            data: cards,
            meta: { pagination: { total: cards.length } }
          },
          counted: { meta: { pagination: { total: cards.length } } }
        }
      };
    }
    const total = head ? headTotal : tailTotal;
    const count = Math.max(
      0,
      Math.min(variables.limit, total - variables.start)
    );
    return {
      data: {
        products: {
          data: Array.from({ length: count }, (_, index) =>
            hookahCard(variables.start + index)
          ),
          meta: { pagination: { total } }
        },
        counted: {
          meta: { pagination: { total: head ? tailTotal : headTotal } }
        }
      }
    };
  };
  return world;
};

const visitList = async (world, worker, input) => {
  const before = world.strapi.calls.length;
  const { value } = await worker.request(() =>
    worker.list.getInitialProductList(input)
  );
  await world.settled();
  return {
    products: value?.products?.length ?? null,
    sourceReads: world.strapi.calls.length - before
  };
};

test("a split list page past its in-stock part is stored and served while the source fails", async () => {
  console.error = () => {};
  const world = splitListWorld({ headTotal: 48, tailTotal: 96 });
  const third = {
    locale: "uk",
    category: "hookah",
    searchParams: { page: "3" }
  };
  assert.deepEqual(await visitList(world, world.worker(), third), {
    products: 48,
    sourceReads: 2
  });
  assert.deepEqual(await visitList(world, world.worker(), third), {
    products: 48,
    sourceReads: 0
  });
  world.strapi.raw = null;
  world.strapi.answer = () => new TypeError("fetch failed");
  await world.publish({ products: [cola] });
  assert.deepEqual(
    (await visitList(world, world.worker(), third)).products,
    48
  );
});

test("a memoized overrun is checked again immediately after a publication", async () => {
  const world = createWorld();
  const worker = world.worker();
  let total = 48;
  world.strapi.raw = () => ({
    data: {
      products: {
        data: total === 49 ? [hookahCard(49)] : [],
        meta: {
          pagination: {
            page: 2,
            pageSize: 48,
            pageCount: total === 49 ? 2 : 1,
            total
          }
        }
      }
    }
  });
  const read = () =>
    worker.attempt(
      () =>
        worker.list.getInitialProductList({
          locale: "uk",
          category: "coal",
          searchParams: { page: "2" }
        }),
      { isr: false }
    );
  assert.ok(isNotFound((await read()).error));
  await world.settled();
  assert.ok(isNotFound((await read()).error));
  assert.equal(world.strapi.calls.length, 1);
  world.catalog.publish({ products: [cola] });
  total = 49;
  assert.deepEqual((await read()).value?.products, [hookahCard(49)]);
  const reads = world.stateCalls.length;
  assert.equal((await read()).value.products.length, 1);
  assert.equal(world.stateCalls.length, reads);
  assert.equal(world.strapi.calls.length, 2);
});

test("a late state check can confirm a listing overrun after the short idle wait", async () => {
  const world = splitListWorld({ headTotal: 40, tailTotal: 0 });
  const worker = world.worker();
  await brands(worker);
  await world.settled();
  Date.now = () => originalNow() + 5000;
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await send(input, init);
    if (new URL(String(input)).pathname === STATE_PATH) await sleep(700);
    return response;
  };
  const { error } = await worker.attempt(
    () =>
      worker.list.getInitialProductList({
        locale: "uk",
        category: "hookah",
        brandSlug: "karma",
        searchParams: { page: "2" }
      }),
    { isr: false }
  );
  assert.ok(isNotFound(error), String(error));
  assert.equal(world.strapi.calls.length, 2);
});

test("a listing overrun joins the same refresh after the short fallback wait", async (t) => {
  const world = splitListWorld({ headTotal: 48, tailTotal: 0 });
  const worker = world.worker();
  const read = () =>
    worker.attempt(
      () =>
        worker.list.getInitialProductList({
          locale: "uk",
          category: "hookah",
          searchParams: { page: "2" }
        }),
      { isr: false }
    );
  assert.ok(isNotFound((await read()).error));
  await world.settled();
  await world.publish({ all: true }, worker);
  await brands(worker);
  await world.settled();
  world.hold();
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = read();
  await new Promise((resolve) => setImmediate(resolve));
  elapsed = 2100;
  t.mock.timers.tick(elapsed);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(500);
  world.release();
  assert.ok(isNotFound((await pending).error));
  const orders = world.strapi.calls.filter(
    ({ operation }) => operation === "GetProductsOrder"
  );
  assert.equal(orders.length, 2);
  assert.notEqual(orders[0].revision, orders[1].revision);
});

test("a brand with only shafts or sold-out products is stored; an empty list or a page past the end is not", async () => {
  console.error = () => {};
  const soldOut = splitListWorld({ headTotal: 0, tailTotal: 5 });
  const brand = {
    locale: "uk",
    category: "hookah",
    brandSlug: "karma",
    searchParams: {}
  };
  await visitList(soldOut, soldOut.worker(), brand);
  assert.deepEqual(await visitList(soldOut, soldOut.worker(), brand), {
    products: 5,
    sourceReads: 0
  });
  soldOut.strapi.raw = null;
  soldOut.strapi.answer = () => new TypeError("fetch failed");
  await soldOut.publish({ products: [cola] });
  assert.equal((await visitList(soldOut, soldOut.worker(), brand)).products, 5);

  const empty = splitListWorld({ headTotal: 0, tailTotal: 0 });
  await visitList(empty, empty.worker(), {
    ...brand,
    brandSlug: "no-such-brand"
  });
  assert.equal(empty.entries().length, 0);

  for (const [totals, page] of [
    [{ headTotal: 2, tailTotal: 2 }, "9"],
    [{ headTotal: 96, tailTotal: 2 }, "4"]
  ]) {
    const short = splitListWorld(totals);
    const a = short.worker();
    const past = await a.attempt(
      () =>
        a.list.getInitialProductList({
          ...brand,
          searchParams: { page }
        }),
      { isr: false }
    );
    await short.settled();
    assert.ok(isNotFound(past.error), page);
    assert.equal(short.entries().length, 0, page);
    assert.equal(short.strapi.calls.length, 1, page);
  }
});

test("a product URL that never existed reads the source at most once a minute per worker", async () => {
  const world = createWorld();
  world.strapi.raw = () => ({
    data: { productRoute: { exact: null, byNumber: null } }
  });
  const a = world.worker();
  const lookup = async () => {
    const before = world.strapi.calls.length;
    const { value } = await a.request(() =>
      a.route.findProductRoute("uk", "900000-never")
    );
    await world.settled();
    return [
      value.path ?? null,
      value.current,
      world.strapi.calls.length - before
    ];
  };
  assert.deepEqual(await lookup(), [null, true, 1]);
  assert.deepEqual(await lookup(), [null, true, 0]);
  assert.deepEqual(await lookup(), [null, true, 0]);
  assert.equal(world.entries().length, 0);

  await world.publish({ products: [{ odId: 900000 }] }, a);
  assert.equal((await lookup())[2], 1);
  assert.equal((await lookup())[2], 0);

  const now = originalNow();
  Date.now = () => now + 61_000;
  assert.equal((await lookup())[2], 1);
});

test("lists filtered from the URL rarely displace each other in their bounded slots", async () => {
  const world = createWorld();
  world.strapi.raw = () => ({
    data: {
      products: {
        data: [
          {
            attributes: {
              name: "Tobacco",
              compositeId: "1-tobacco",
              category: { data: { attributes: { name: "tobacco" } } },
              brand: { data: { attributes: { name: "Swipe", slug: "swipe" } } }
            }
          }
        ],
        meta: { pagination: { page: 1, pageSize: 24, pageCount: 1, total: 1 } }
      }
    }
  });
  const a = world.worker();
  const filters = [];
  for (const locale of ["uk", "ru"]) {
    for (let brand = 0; brand < 30; brand++) {
      for (const range of [
        "0,200",
        "200,400",
        "400,700",
        "700,1200",
        "1200,5000"
      ]) {
        filters.push({ locale, brand: `brand-${brand}`, range });
      }
    }
  }
  const visit = async () => {
    for (const { locale, brand, range } of filters) {
      await a.request(() =>
        a.list.getInitialProductList({
          locale,
          category: "tobacco",
          searchParams: { "brand.slug.in": brand, "price.between": range }
        })
      );
    }
    await world.settled();
  };
  await visit();
  const before = world.strapi.calls.length;
  await visit();
  const reloads = world.strapi.calls.length - before;
  assert.ok(reloads <= 22, `${reloads} of ${filters.length} lists read again`);
});

test("a delayed write of an older state copy never hides a newer one", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await world.settled();
  const older = world.catalog.publish({ all: true });
  const newer = world.catalog.publish({
    products: [cola],
    withdraw: ["uk:443-cola"]
  });
  await a.state.writeSharedState(world.newCache(), newer);
  await a.state.writeSharedState(world.newCache(), older);
  world.setStateDown(true);
  world.strapi.answer = () => new TypeError("fetch failed");
  const cold = world.worker();
  await assert.rejects(productRead(cold, "443-cola"));
  await assert.rejects(productRead(world.worker(), "443-cola", { isr: true }));
});

test("a worker never goes back to a restored older state, and follows the publications after it", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a, { isr: true });
  const saved = world.catalog.get();
  world.strapi.answer = () => ({ name: "v2" });
  const lost = world.catalog.publish({ all: true });
  assert.deepEqual((await brands(a, { isr: true })).value.data.brands, [
    { name: "v2" }
  ]);
  await world.settled();
  world.catalog.set(saved);
  world.strapi.answer = () => ({ name: "v1 again" });
  for (const worker of [a, world.worker()]) {
    assert.deepEqual((await brands(worker)).value.data.brands, [
      { name: "v2" }
    ]);
  }
  assert.equal(world.strapi.calls.length, 2);
  await sleep(5);
  const after = world.catalog.publish({ all: true });
  assert.equal(after.revision, lost.revision);
  assert.ok(msOf(after) > msOf(lost));
  world.strapi.answer = () => ({ name: "v3" });
  assert.deepEqual((await brands(a, { isr: true })).value.data.brands, [
    { name: "v3" }
  ]);
});

test("an answer stored before publications existed stays current until a publication touches it", async () => {
  const world = createWorld();
  const { print } = appRequire("graphql");
  const variables = { locale: "uk", slug: "molfar" };
  const legacyKey = await world
    .newCache()
    .generateCacheKey(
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
  for (let read = 0; read < 3; read++) {
    assert.deepEqual((await brands(a)).value.data.brands, [{ name: "legacy" }]);
  }
  await world.settled();
  assert.equal(world.strapi.calls.length, 0);

  const b = world.worker();
  await world.publish({ products: [{ odId: 1 }] }, b);
  world.hold();
  assert.deepEqual((await brands(b)).value.data.brands, [{ name: "legacy" }]);
  world.release();
  await world.settled();
  assert.deepEqual((await brands(b)).value.data.brands, [{ name: "v1" }]);

  seedLegacy();
  const c = world.worker();
  await world.publish({ all: true }, c);
  world.strapi.answer = () => ({ name: "published" });
  const render = await brands(c, { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "published" }]);
});

test("a CMS without publication state keeps serving the catalog stored before publications", async () => {
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  const calls = world.strapi.calls.length;
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    new URL(String(input)).pathname === STATE_PATH
      ? new Response("Not Found", { status: 404 })
      : previous(input, init);
  console.error = () => {};
  const b = world.worker();
  const { print } = appRequire("graphql");
  const legacyKey = await world
    .newCache()
    .generateCacheKey(
      `strapi-catalog-${JSON.stringify([
        "catalog-v2",
        "http://127.0.0.1:1337",
        print(QUERY),
        JSON.stringify({ locale: "uk", slug: "other" })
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
  const render = await brands(b, { isr: true, variables: { slug: "other" } });
  assert.deepEqual(render.value.data.brands, [{ name: "legacy" }]);
  assert.deepEqual((await brands(b, { isr: true })).value.data.brands, [
    { name: "v1" }
  ]);
  assert.equal(world.strapi.calls.length, calls);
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

test(
  "a data cache read that hangs counts as missing, and the reader's cancellation ends it at once",
  { timeout: 20_000 },
  async () => {
    console.error = () => {};
    const world = createWorld();
    const a = world.worker();
    await brands(a);
    await world.settled();
    world.hangReads();
    const controller = new AbortController();
    const started = performance.now();
    const reading = brands(world.worker(), { signal: controller.signal });
    setTimeout(() => controller.abort(new Error("caller left")), 75);
    await assert.rejects(reading, /caller left/);
    const cancelled = performance.now() - started;
    assert.ok(cancelled < 1200, `cancelled after ${cancelled}`);
    const slow = performance.now();
    assert.deepEqual((await brands(world.worker())).value.data.brands, [
      { name: "v1" }
    ]);
    assert.ok(
      performance.now() - slow < 5000,
      `waited ${performance.now() - slow}`
    );
    world.hangReads(false);
  }
);

test(
  "a data cache write that hangs does not hold the reader",
  { timeout: 20_000 },
  async () => {
    console.error = () => {};
    const world = createWorld();
    const a = world.worker();
    world.hangWrites();
    const started = performance.now();
    assert.deepEqual((await brands(a, { isr: true })).value.data.brands, [
      { name: "v1" }
    ]);
    assert.ok(
      performance.now() - started < 4000,
      `waited ${performance.now() - started}`
    );
    world.hangWrites(false);
  }
);

test("pages are tagged by their product's composite ID and lists; data entries carry no tags", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = await productRead(a, "443-cola", { isr: true });
  await world.settled();
  assert.equal(world.entries().length, 1);
  assert.deepEqual(render.store.tags, ["catalog", "catalog:c:443-cola"]);
  for (const { tags } of world.entries()) assert.equal(tags, "");
  const listing = await brands(a, {
    isr: true,
    pageTags: [a.reader.LISTS_PAGE_TAG]
  });
  assert.deepEqual(listing.store.tags, [
    "catalog",
    "catalog:lists",
    "catalog:lists:stock"
  ]);
  const named = await brands(a, {
    isr: true,
    pageTags: a.reader.listPageTags({ category: "hookah", brandSlug: "amy" })
  });
  assert.deepEqual(named.store.tags, [
    "catalog",
    "catalog:lists",
    "catalog:l:hookah:b:amy"
  ]);
});

test("an empty answer is stored only for a key known before or an identity the CMS withdrew", async () => {
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => undefined;
  for (let index = 0; index < 5; index++) {
    await productRead(a, `443-probe-${index}`);
  }
  await world.settled();
  assert.equal(world.entries().length, 0);
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await world.settled();
  assert.equal(world.entries().length, 1);
  await world.publish({ products: [cola] }, a);
  world.strapi.answer = () => undefined;
  await productRead(a, "443-cola");
  await world.settled();
  assert.equal(world.entries().length, 1);
  assert.equal(productOf(await productRead(a, "443-cola")), null);
  await world.publish(
    {
      products: [{ odId: 444, compositeId: "444-gone" }],
      withdraw: ["uk:444-gone"]
    },
    a
  );
  assert.equal(productOf(await productRead(a, "444-gone")), null);
  await world.settled();
  assert.equal(world.entries().length, 2);
});

test("a scoped publication refreshes only the products it names, by exact composite ID", async () => {
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = ({ variables }) => ({ name: variables.compositeId });
  for (const id of ["1-cola", "65-tonic", "legacy-fixture-plain"]) {
    await productRead(a, id, { isr: true });
  }
  await world.settled();
  const calls = world.strapi.calls.length;
  await world.publish({ products: [{ odId: 65, compositeId: "65-tonic" }] }, a);
  for (const id of ["1-cola", "legacy-fixture-plain"]) {
    await productRead(a, id, { isr: true });
  }
  assert.equal(world.strapi.calls.length, calls);
  await world.publish(
    { products: [{ odId: 3, compositeId: "legacy-fixture-plain" }] },
    a
  );
  world.strapi.answer = () => ({ name: "Plain, sold out" });
  assert.deepEqual(
    productOf(await productRead(a, "legacy-fixture-plain", { isr: true })),
    { name: "Plain, sold out" }
  );
  assert.equal(world.strapi.calls.length, calls + 1);
});

test("a page whose render straddles a publication of its data is kept a minute at most and deleted once stored", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = (change) =>
    a.attempt(async () => {
      await a.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId: "443-cola" },
        ...a.server.productReadSettings("uk", "443-cola")
      });
      if (change) world.catalog.publish(change);
      await sleep(150);
      await a.reader.confirmCatalogRender();
    });
  assert.equal((await render()).error, undefined);
  const unrelated = await render({
    products: [{ odId: 444, compositeId: "444-x" }]
  });
  assert.equal(unrelated.error, undefined);
  assert.equal(unrelated.store.revalidate, undefined);
  const unchanged = await render({ products: [cola] });
  assert.equal(unchanged.error, undefined);
  assert.equal(unchanged.store.revalidate, undefined);
  world.strapi.answer = () => ({ name: "Cola, new price" });
  const straddled = await render({ products: [cola] });
  assert.equal(straddled.error, undefined);
  assert.equal(straddled.store.revalidate, 60);
  assert.deepEqual(world.purged, []);
  await world.settled();
  const [[tag]] = world.purged;
  assert.match(tag, /^catalog:r:/);
  // Deleted again later, for a page stored after the first deletion.
  assert.deepEqual(world.purged, [[tag], [tag]]);
  assert.ok(straddled.store.tags.includes(tag));
});

test("a page that also reads a list is stored when a publication during its render leaves its data as it was", async () => {
  const world = createWorld();
  const a = world.worker();
  const render = (change, answer) =>
    a.attempt(async () => {
      await a.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId: "443-cola" },
        ...a.server.productReadSettings("uk", "443-cola")
      });
      await a.server.getCachedQuery({
        params: { locale: "uk" },
        query: QUERY,
        variables: { slug: "molfar" }
      });
      world.catalog.publish(change);
      if (answer) world.strapi.answer = answer;
      await sleep(120);
      await a.reader.confirmCatalogRender();
    });
  const order = await render({
    products: [{ odId: 444, compositeId: "444-x" }]
  });
  assert.equal(order.error, undefined);
  assert.equal(order.store.revalidate, undefined);
  const full = await render({ all: true });
  assert.equal(full.error, undefined);
  const changed = await render({ all: true }, () => ({ name: "v2" }));
  assert.equal(changed.error, undefined);
  assert.equal(changed.store.revalidate, 60);
});

test("a build never fails on a publication during a prerender; the page is replaced within a minute", async () => {
  const world = createWorld();
  const a = world.worker();
  const build = await a.attempt(
    async () => {
      await a.server.getCachedQuery({
        params: { locale: "uk" },
        query: QUERY,
        variables: { slug: "molfar" }
      });
      world.catalog.publish({ all: true });
      world.strapi.answer = () => ({ name: "v2" });
      await sleep(120);
      await a.reader.confirmCatalogRender();
    },
    { prerender: true }
  );
  assert.equal(build.error, undefined);
  assert.equal(build.store.revalidate, 60);
});

test("a missing product is stored as such for minutes unless the CMS withdrew it, and a minute at most across a publication", async () => {
  const world = createWorld();
  const a = world.worker();
  const notFound = (id, during) =>
    a.attempt(async () => {
      await a.server.getCachedQuery({
        params: { locale: "uk" },
        query: PRODUCT,
        variables: { compositeId: id },
        ...a.server.productReadSettings("uk", id)
      });
      if (during) world.catalog.publish(during);
      await a.reader.catalogNotFound(`uk:${id}`);
    });
  world.strapi.answer = () => undefined;
  const unknown = await notFound("443-never");
  assert.ok(isNotFound(unknown.error));
  assert.equal(unknown.store.revalidate, 300);

  await world.publish(
    {
      products: [{ odId: 444, compositeId: "444-gone" }],
      withdraw: ["uk:444-gone"]
    },
    a
  );
  const withdrawn = await notFound("444-gone");
  assert.ok(isNotFound(withdrawn.error));
  assert.equal(withdrawn.store.revalidate, undefined);

  const stillMissing = await notFound("445-new", { all: true });
  assert.ok(isNotFound(stillMissing.error));
  assert.equal(stillMissing.store.revalidate, 300);
  const appeared = await a.attempt(async () => {
    await a.server.getCachedQuery({
      params: { locale: "uk" },
      query: PRODUCT,
      variables: { compositeId: "446-new" },
      ...a.server.productReadSettings("uk", "446-new")
    });
    world.catalog.publish({
      products: [{ odId: 446, compositeId: "446-new" }]
    });
    world.strapi.answer = () => ({ name: "New" });
    await a.reader.catalogNotFound("uk:446-new");
  });
  assert.ok(isNotFound(appeared.error));
  assert.equal(appeared.store.revalidate, 60);
});

test("workers refreshing one answer each send one request per publication with the same identity", async () => {
  const world = createWorld();
  const workers = [world.worker(), world.worker()];
  for (const worker of workers) {
    await brands(worker);
    await world.settled();
  }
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

test("an answer of three megabytes is stored in parts within the cache item limit and read by another worker", async () => {
  const world = createWorld();
  const a = world.worker();
  const name = 'say "é" twice\\ ✓ '.repeat(200_000);
  world.strapi.answer = () => ({ name });
  assert.equal((await brands(a)).value.data.brands[0].name.length, name.length);
  await world.settled();
  for (const { body } of world.remote.values()) {
    assert.ok(body.length <= 2 * 1024 * 1024, `item of ${body.length}`);
    assert.ok(
      Buffer.byteLength(body) <= 1_100_000,
      `item of ${Buffer.byteLength(body)} bytes`
    );
  }
  assert.ok(world.remote.size > 3);
  assert.equal((await brands(world.worker())).value.data.brands[0].name, name);
  assert.equal(world.strapi.calls.length, 1);
});

test("reloads of a large answer take turns between two sets of parts instead of adding more", async () => {
  const world = createWorld();
  const a = world.worker();
  let version = 0;
  world.strapi.answer = () => ({ name: `${version}`.padEnd(1_600_000, "x") });
  await brands(a);
  await world.settled();
  const held = () =>
    [...world.remote.values()].reduce(
      (sum, { body }) => sum + Buffer.byteLength(body),
      0
    );
  const first = held();
  for (version = 1; version <= 4; version++) {
    await world.publish(
      {
        products: [{ odId: 900 + version, compositeId: `${900 + version}-x` }]
      },
      a
    );
    await brands(a);
    await world.settled();
  }
  assert.ok(held() < 2.2 * first, `${held()} bytes after four reloads`);
  const latest = (await brands(world.worker())).value.data.brands[0].name;
  assert.equal(latest[0], "4");
  assert.equal(world.strapi.calls.length, 5);
});

test("parts left from another write are never joined into an answer", async () => {
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "a".repeat(1_600_000) });
  await brands(a);
  await world.settled();
  const header = world
    .entries()
    .find(({ entry }) => entry.parts && entry.publication);
  const stored = JSON.parse(world.remote.get(header.key).body);
  const swapped = JSON.parse(stored.data.body);
  swapped.parts = { ...swapped.parts, token: "another-write" };
  stored.data.body = JSON.stringify(swapped);
  world.remote.set(header.key, {
    ...world.remote.get(header.key),
    body: JSON.stringify(stored)
  });
  world.newCache();
  world.strapi.answer = () => ({ name: "loaded again" });
  assert.equal(
    (await brands(world.worker())).value.data.brands[0].name,
    "loaded again"
  );
});

test("an answer beyond the part limit is returned, not stored, and its reload waits for the retry interval", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  await world.publish({ all: true }, a);
  const name = "x".repeat(17 * 1024 * 1024);
  world.strapi.answer = () => ({ name });
  assert.deepEqual((await brands(a)).value.data.brands, [{ name }]);
  await world.settled();
  for (let read = 0; read < 3; read++) {
    assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
    await world.settled();
  }
  assert.equal(world.strapi.calls.length, 2);
});

test("a partial answer is an error: nothing is stored and the previous answer stays", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await world.settled();
  const published = await world.publish({ products: [cola] }, a);
  world.strapi.raw = () => ({ data: { products: null } });
  assert.deepEqual(productOf(await productRead(a, "443-cola")), {
    name: "Cola"
  });
  await world.settled();
  const render = await productRead(world.worker(), "443-cola", { isr: true });
  assert.deepEqual(productOf(render), { name: "Cola" });
  assert.equal(render.store.revalidate, 60);
  assert.ok(
    world.entries().every(({ entry }) => entry.publication[1] < msOf(published))
  );
  world.strapi.raw = null;
});

test("after a publication the previous answer is served while the source fails for an hour on the CMS clock", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(a, "443-cola");
  await world.settled();
  await world.publish({ products: [cola] }, a);
  world.strapi.answer = () => new TypeError("fetch failed");

  Date.now = () => originalNow() + 14 * DAY;
  assert.deepEqual(productOf(await productRead(a, "443-cola", { isr: true })), {
    name: "Cola"
  });
  assert.deepEqual(productOf(await productRead(a, "443-cola")), {
    name: "Cola"
  });
  await world.settled();
  Date.now = originalNow;

  world.catalog.advance(61 * MINUTE);
  const b = world.worker();
  await assert.rejects(productRead(b, "443-cola", { isr: true }));
  await assert.rejects(productRead(b, "443-cola"));
  world.strapi.answer = () => ({ name: "Cola, recovered" });
  assert.deepEqual(productOf(await productRead(b, "443-cola")), {
    name: "Cola, recovered"
  });
});

test("a later publication does not give an answer outdated for over an hour another hour", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  world.strapi.answer = () => ({ name: "Cola 250" });
  await productRead(a, "443-cola");
  await world.settled();
  await world.publish({ products: [cola] }, a);
  world.strapi.answer = () => new TypeError("fetch failed");
  assert.deepEqual(productOf(await productRead(a, "443-cola")), {
    name: "Cola 250"
  });
  await world.settled();
  world.catalog.advance(61 * MINUTE);
  await world.publish({ products: [cola] });
  const b = world.worker();
  await assert.rejects(productRead(b, "443-cola", { isr: true }));
  await assert.rejects(productRead(b, "443-cola"));
  world.catalog.advance(59 * MINUTE);
  await assert.rejects(productRead(world.worker(), "443-cola", { isr: true }));
});

test("publications that follow do not extend the hour a list answer is served while its source fails", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a);
  await world.settled();
  await world.publish({ products: [cola] }, a);
  world.strapi.answer = () => new TypeError("fetch failed");
  assert.deepEqual((await brands(a)).value.data.brands, [{ name: "v1" }]);
  await world.settled();
  const served = [];
  for (let step = 1; step <= 4; step++) {
    world.catalog.advance(25 * MINUTE);
    const worker = world.worker();
    await world.publish(
      { products: [{ odId: 900 + step, compositeId: `${900 + step}-other` }] },
      worker
    );
    try {
      served.push(
        (await brands(worker, { isr: true })).value.data.brands[0].name
      );
    } catch {
      served.push("failed");
    }
    await world.settled();
  }
  assert.deepEqual(served, ["v1", "v1", "failed", "failed"]);
});

test("a worker reads the shared state copy once to learn that another worker already stored it", async () => {
  const world = createWorld();
  const a = world.worker();
  const b = world.worker();
  await brands(a);
  await world.settled();
  const cache = world.newCache();
  const slots = new Set();
  for (let slot = 0; slot < 4; slot++) {
    slots.add(
      await cache.generateCacheKey(
        JSON.stringify(["catalog-state-v2", "http://127.0.0.1:1337", slot])
      )
    );
  }
  await world.publish({ all: true }, a);
  await brands(b);
  await world.settled();
  const inner = globalThis.fetch;
  let slotReads = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (
      url.host === "suspense.test" &&
      (init.method ?? "GET") === "GET" &&
      slots.has(url.pathname.slice("/v1/suspense-cache/".length))
    ) {
      slotReads++;
    }
    return inner(input, init);
  };
  const now = originalNow();
  for (let second = 1; second <= 10; second++) {
    Date.now = () => now + second * 1500;
    await brands(b);
    await world.settled();
  }
  assert.ok(slotReads <= 1, `${slotReads} reads of the shared copy`);
});

test("state requests back off while the CMS state fails and reuse an unchanged state", async () => {
  console.error = () => {};
  const world = createWorld();
  const a = world.worker();
  await brands(a, { isr: true });
  const before = world.stateCalls.length;
  world.setStateDown(true);
  for (let read = 0; read < 10; read++) {
    const render = await brands(a, { isr: true });
    assert.equal(render.store.revalidate, 60);
  }
  assert.ok(
    world.stateCalls.length - before <= 2,
    `${world.stateCalls.length - before} requests`
  );
  world.setStateDown(false);
  const now = originalNow();
  Date.now = () => now + 31_000;
  const render = await brands(a, { isr: true });
  assert.equal(render.store.revalidate, undefined);
  assert.equal(world.stateCalls.at(-1).status, 304);
});

test("an unchanged state answer is matched to the request that asked for it", async () => {
  const errors = [];
  console.error = (...args) => errors.push(args.join(" "));
  const world = createWorld();
  const a = world.worker();
  await productRead(a, "443-cola", { isr: true });
  await world.settled();
  const gate = world.holdState();
  const render = productRead(a, "443-cola", { isr: true });
  await sleep(20);
  const published = world.catalog.publish({
    products: [{ odId: 65, compositeId: "65-tonic" }]
  });
  await a.state.confirmPublishedState(world.newCache(), {
    epoch: published.epoch,
    revision: published.revision
  });
  gate.resolve();
  const { store } = await render;
  assert.equal(store.revalidate, undefined);
  assert.deepEqual(errors, []);
});

test("a preview's own full refresh outdates what it stored before, also after later CMS publications", async () => {
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_DEPLOYMENT_ID = "dpl_preview_one";
  const world = createWorld();
  const preview = world.worker();
  world.strapi.answer = () => ({ name: "Cola" });
  await productRead(preview, "443-cola", { isr: true });
  await world.settled();
  await preview.state.publishPreviewOverlay(world.newCache());
  await sleep(5);
  await world.publish(
    { products: [{ odId: 65, compositeId: "65-tonic" }] },
    preview
  );
  world.strapi.answer = () => ({ name: "Cola, edited" });
  assert.deepEqual(
    productOf(await productRead(preview, "443-cola", { isr: true })),
    { name: "Cola, edited" }
  );
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_DEPLOYMENT_ID;
  const production = world.worker();
  world.strapi.answer = () => ({ name: "Cola, production" });
  assert.deepEqual(productOf(await productRead(production, "443-cola")), {
    name: "Cola, production"
  });
});

test("a busy CMS is asked again within the read budget instead of failing a first read", async () => {
  const world = createWorld();
  const a = world.worker();
  world.busyState(1);
  let answered = 0;
  world.strapi.answer = () => (answered++ < 2 ? busy() : { name: "v1" });
  const render = await brands(a, { isr: true });
  assert.deepEqual(render.value.data.brands, [{ name: "v1" }]);
  assert.equal(render.store.revalidate, undefined);
  assert.equal(world.strapi.calls.length, 3);
  assert.deepEqual(
    world.stateCalls.slice(0, 2).map(({ status }) => status),
    [503, 200]
  );
});

test(
  "a list outdated for over an hour stands in, kept a minute, while the CMS stays busy; a product or a first read does not",
  { timeout: 30_000 },
  async (t) => {
    // The transport's 20 s read budget, shortened so the source stays busy past it quickly.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms) =>
      timeout(ms === 20_000 ? 1500 : ms)
    );
    const warnings = [];
    const originalWarn = console.warn;
    const originalError = console.error;
    console.warn = (...args) => warnings.push(args.join(" "));
    console.error = () => {};
    try {
      const world = createWorld();
      const a = world.worker();
      await brands(a);
      world.strapi.answer = () => ({ name: "Cola" });
      await productRead(a, "443-cola");
      await world.settled();
      await world.publish({ products: [cola] }, a);
      world.catalog.advance(61 * MINUTE);
      world.strapi.answer = () => busy();
      const b = world.worker();
      const calls = world.strapi.calls.length;
      const [render, dynamic, product, first] = await Promise.allSettled([
        brands(b, { isr: true }),
        brands(b),
        productRead(b, "443-cola", { isr: true }),
        brands(b, { isr: true, variables: { slug: "never-read" } })
      ]);
      assert.deepEqual(render.value.value.data.brands, [{ name: "v1" }]);
      assert.equal(render.value.store.revalidate, 60);
      assert.deepEqual(dynamic.value.value.data.brands, [{ name: "v1" }]);
      assert.equal(product.status, "rejected");
      assert.equal(first.status, "rejected");
      assert.equal(world.entries().length, 2);
      // Three loads, each asked the source again within its budget and warned once.
      assert.ok(world.strapi.calls.length - calls >= 6);
      assert.equal(
        warnings.filter((line) => line.includes("busy")).length,
        3,
        warnings.join("\n")
      );

      world.strapi.answer = () => ({ name: "v2" });
      await world.settled();
      const healed = await brands(world.worker(), { isr: true });
      assert.deepEqual(healed.value.data.brands, [{ name: "v2" }]);
      assert.equal(healed.store.revalidate, undefined);
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
    }
  }
);

test(
  "a list page served a last-resort stand-in is not marked stale when the CMS recovers",
  { timeout: 30_000 },
  async (t) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms) =>
      timeout(ms === 20_000 ? 1500 : ms)
    );
    t.mock.method(console, "warn", () => {});
    t.mock.method(console, "error", () => {});
    const world = createWorld();
    const a = world.worker();
    await brands(a);
    await world.settled();
    await world.publish({ products: [cola] }, a);
    world.catalog.advance(61 * MINUTE);
    world.strapi.answer = () => busy();
    const b = world.worker();
    const render = await brands(b, {
      isr: true,
      pageTags: [b.reader.LISTS_PAGE_TAG]
    });
    assert.deepEqual(render.value.data.brands, [{ name: "v1" }]);
    assert.equal(render.store.revalidate, 60);
    world.strapi.answer = () => ({ name: "v2" });
    await world.settled();
    assert.ok(
      !world.purged.some((tags) => tags.includes("catalog:lists")),
      JSON.stringify(world.purged)
    );
  }
);
