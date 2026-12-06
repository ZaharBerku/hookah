import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  PUBLICATIONS_PATH,
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { staticGenerationAsyncStorage } = appRequire(
  "next/dist/client/components/static-generation-async-storage.external"
);

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const SECRET = "test-refresh-secret";
const originalFetch = globalThis.fetch;
const originalError = console.error;
const saved = Object.fromEntries(
  ["VERCEL", "VERCEL_ENV", "VERCEL_DEPLOYMENT_ID", "REVALIDATE_SECRET"].map(
    (key) => [key, process.env[key]]
  )
);
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  delete globalThis[REQUEST_CONTEXT];
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const setUp = ({ purge, strapi } = {}) => {
  process.env.REVALIDATE_SECRET = SECRET;
  const catalog = createCatalogState();
  const publications = [];
  const requests = [];
  globalThis.fetch = withCatalogState(
    catalog,
    async (input) => {
      throw new Error(`unexpected request ${input}`);
    },
    { publications }
  );
  if (strapi) {
    const wrapped = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      return strapi(input, init, wrapped);
    };
  } else {
    const wrapped = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      return wrapped(input, init);
    };
  }
  globalThis.fetch.__nextGetStaticStore = () => staticGenerationAsyncStorage;
  const purged = [];
  const waited = [];
  if (purge !== undefined) {
    globalThis[REQUEST_CONTEXT] = {
      get: () => ({
        waitUntil: (promise) => waited.push(promise),
        ...(purge && {
          purge: {
            invalidateByTag: async (tags) => {
              await purge(tags);
              purged.push(tags);
            }
          }
        })
      })
    };
  }
  const incrementalCache = createIncrementalCache();
  const revalidatedTags = [];
  incrementalCache.revalidateTag = async (tag) => {
    revalidatedTags.push(tag);
  };
  const load = createLoader({});
  const publish = load(join(src, "lib/catalogPublish.ts"));
  const { catalogRead } = load(join(src, "lib/catalogRead.ts"));
  const run = (callback) =>
    staticGenerationAsyncStorage.run(
      {
        incrementalCache,
        urlPathname: "/api/revalidate",
        isStaticGeneration: false
      },
      callback
    );
  return {
    ...publish,
    catalogRead,
    catalog,
    publications,
    requests,
    purged,
    waited,
    incrementalCache,
    revalidatedTags,
    run
  };
};

test("a change scoped to products touches their pages and listing pages only", () => {
  const { pageTagsFor, normalizeChange } = setUp();
  assert.deepEqual(pageTagsFor({ all: true }), ["catalog"]);
  assert.deepEqual(
    pageTagsFor({
      products: [{ odId: 809, compositeId: "808" }, { compositeId: "12-x" }]
    }),
    ["catalog:p:809", "catalog:p:808", "catalog:p:12", "catalog:lists"]
  );
  assert.deepEqual(normalizeChange({ products: [{ compositeId: "legacy" }] }), {
    all: true
  });
  assert.deepEqual(normalizeChange({}), { all: true });
  assert.deepEqual(
    normalizeChange({
      products: Array.from({ length: 201 }, (_, index) => ({ odId: index + 1 }))
    }),
    { all: true }
  );
});

test("a full refresh records a publication with the CMS, stores the confirmed state, then marks pages stale", async () => {
  const world = setUp({ purge: async () => {} });
  const result = await world.run(() =>
    world.publishCatalogChange({ all: true })
  );
  assert.deepEqual(result, {
    mode: "invalidate",
    revision: 2,
    scope: { all: true }
  });
  assert.deepEqual(world.publications, [{ all: true }]);
  const publication = world.requests.find(({ url }) =>
    url.endsWith(PUBLICATIONS_PATH)
  );
  assert.equal(
    new Headers(publication.init.headers).get("authorization"),
    `Bearer ${SECRET}`
  );
  assert.deepEqual(world.purged, [["catalog"]]);
  const stored = [...world.incrementalCache.entries.values()].map(({ value }) =>
    JSON.parse(value.data.body)
  );
  assert.equal(stored.length, 1);
  assert.equal(stored[0].revision, 2);
  assert.ok(world.incrementalCache.resets >= 1);
});

test("a change the CMS already published is not published again, and many tags go in chunks of sixteen", async () => {
  const world = setUp({ purge: async () => {} });
  world.catalog.publish({ all: true });
  const products = Array.from({ length: 20 }, (_, index) => ({
    odId: index + 1
  }));
  const result = await world.run(() =>
    world.publishCatalogChange({ revision: 2, epoch: "test-epoch", products })
  );
  assert.equal(result.revision, 2);
  assert.deepEqual(world.publications, []);
  assert.deepEqual(
    world.purged.map((tags) => tags.length),
    [16, 5]
  );
  assert.equal(world.purged.flat().at(-1), "catalog:lists");
});

test("an older CMS state than the publication fails instead of marking pages stale", async () => {
  const world = setUp({ purge: async () => {} });
  await assert.rejects(
    world.run(() =>
      world.publishCatalogChange({
        revision: 9,
        epoch: "test-epoch",
        all: true
      })
    ),
    (error) => error.code === "STATE_UNAVAILABLE"
  );
  assert.deepEqual(world.purged, []);
});

test("page refreshes match tags from the same preview deployment and stay shared in production", async () => {
  const check = async (environment, deployment) => {
    process.env.VERCEL_ENV = environment;
    process.env.VERCEL_DEPLOYMENT_ID = deployment;
    const world = setUp({ purge: async () => {} });
    const tags = await world.run(async () => {
      await world.catalogRead({
        key: ["product", "12"],
        pageTags: ["catalog:p:12", "catalog:lists"],
        load: async () => "available"
      });
      return staticGenerationAsyncStorage.getStore().tags;
    });
    await world.run(() =>
      world.publishCatalogChange({ revision: 1, all: true })
    );
    await world.run(() =>
      world.publishCatalogChange({ revision: 1, products: [{ odId: 12 }] })
    );
    assert.deepEqual(world.purged.flat(), tags);
    return tags;
  };
  const first = await check("preview", "dpl_first");
  const second = await check("preview", "dpl_second");
  assert.equal(
    first.some((tag) => second.includes(tag)),
    false
  );
  const production = ["catalog", "catalog:p:12", "catalog:lists"];
  assert.deepEqual(await check("production", "dpl_first"), production);
  assert.deepEqual(await check("production", "dpl_second"), production);
});

test("outside Vercel pages are deleted by tag and the result says so", async () => {
  const world = setUp();
  const result = await world.run(() =>
    world.publishCatalogChange({ products: [{ odId: 4 }] })
  );
  assert.equal(result.mode, "delete");
  assert.deepEqual(world.revalidatedTags, ["catalog:p:4", "catalog:lists"]);
});

test("on Vercel a missing or failing purge API fails the refresh instead of deleting warm pages", async () => {
  process.env.VERCEL = "1";
  const missing = setUp({ purge: null });
  await assert.rejects(
    missing.run(() => missing.publishCatalogChange({ all: true })),
    (error) => error.code === "PURGE_UNAVAILABLE"
  );
  assert.deepEqual(missing.revalidatedTags, []);

  const failing = setUp({
    purge: async () => {
      throw new Error("429 Too Many Requests");
    }
  });
  await assert.rejects(
    failing.run(() => failing.publishCatalogChange({ all: true })),
    (error) => error.code === "PURGE_FAILED"
  );
});

test("an unreachable or refusing CMS fails the publication", async () => {
  for (const strapi of [
    async () => {
      throw new TypeError("fetch failed");
    },
    async () => new Response("{}", { status: 401 })
  ]) {
    const world = setUp({ purge: async () => {}, strapi });
    await assert.rejects(
      world.run(() => world.publishCatalogChange({ all: true })),
      (error) => error.code === "PUBLICATION_FAILED"
    );
    assert.deepEqual(world.purged, []);
  }
});

test("an accepted order refreshes its products from the CMS publication in the background, never publishing again", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  const world = setUp({ purge: async () => {} });
  world.catalog.publish({ products: [{ odId: 443 }] });
  const work = world.run(() =>
    world.publishAfterOrder([{ compositeId: "443-cola", odId: 443 }])
  );
  assert.equal(world.waited.length, 1);
  await work;
  assert.deepEqual(world.publications, []);
  assert.deepEqual(world.purged, [["catalog:p:443", "catalog:lists"]]);
  const stored = [...world.incrementalCache.entries.values()].map(({ value }) =>
    JSON.parse(value.data.body)
  );
  assert.deepEqual(
    stored.map(({ revision }) => revision),
    [2]
  );

  for (const products of [[], [{ compositeId: "legacy" }]]) {
    const unscoped = setUp({ purge: async () => {} });
    await unscoped.run(() => unscoped.publishAfterOrder(products));
    assert.deepEqual(unscoped.requests, [], JSON.stringify(products));
    assert.deepEqual(unscoped.purged, []);
    assert.deepEqual(unscoped.waited, []);
  }
  assert.deepEqual(logged, []);

  const failing = setUp({
    purge: async () => {},
    strapi: async () => {
      throw new Error("secret 443-cola");
    }
  });
  await failing.run(() =>
    failing.publishAfterOrder([{ compositeId: "443-cola" }])
  );
  assert.deepEqual(failing.purged, []);
  assert.deepEqual(JSON.parse(JSON.stringify(logged)), [
    ["Catalog publication after an order failed", { code: "STATE_UNAVAILABLE" }]
  ]);
});

const ORDER_PUBLICATIONS_PATH = "/api/storefront/order-publications";

test("the storefront that took an order confirms the revision the CMS gives for that order, never publishing", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  const asked = [];
  const world = setUp({
    purge: async () => {},
    strapi: async (input, init, wrapped) => {
      if (!String(input).endsWith(ORDER_PUBLICATIONS_PATH)) {
        return wrapped(input, init);
      }
      asked.push({
        body: JSON.parse(init.body),
        authorization: init.headers.authorization
      });
      // The CMS publishes the stock move the order left waiting while the storefront asks.
      const state = world.catalog.publish({ products: [{ odId: 443 }] });
      return Response.json({ epoch: state.epoch, revision: state.revision });
    }
  });
  await world.run(() =>
    world.publishAfterOrder([{ compositeId: "443-cola", odId: 443 }], "9")
  );
  assert.deepEqual(asked, [
    { body: { order: 9 }, authorization: `Bearer ${SECRET}` }
  ]);
  assert.deepEqual(world.publications, []);
  assert.deepEqual(world.purged, [["catalog:p:443", "catalog:lists"]]);
  const stored = [...world.incrementalCache.entries.values()].map(({ value }) =>
    JSON.parse(value.data.body)
  );
  assert.deepEqual(
    stored.map(({ revision }) => revision),
    [2]
  );
  assert.deepEqual(logged, []);
});

test("without an answer for the order the storefront confirms the CMS's current state", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  for (const answer of [
    () => new Response("Not Found", { status: 404 }),
    () => Response.json({ error: "BUSY" }, { status: 503 }),
    () => Response.json({ revision: "2" }),
    () => {
      throw new TypeError("fetch failed");
    }
  ]) {
    const world = setUp({
      purge: async () => {},
      strapi: async (input, init, wrapped) =>
        String(input).endsWith(ORDER_PUBLICATIONS_PATH)
          ? answer()
          : wrapped(input, init)
    });
    await world.run(() =>
      world.publishAfterOrder([{ compositeId: "443-cola", odId: 443 }], "9")
    );
    assert.deepEqual(world.publications, []);
    assert.deepEqual(world.purged, [["catalog:p:443", "catalog:lists"]]);
  }
  for (const orderId of [undefined, "", "x9", "0"]) {
    const world = setUp({ purge: async () => {} });
    await world.run(() =>
      world.publishAfterOrder([{ compositeId: "443-cola", odId: 443 }], orderId)
    );
    assert.ok(
      world.requests.every(({ url }) => !url.endsWith(ORDER_PUBLICATIONS_PATH)),
      String(orderId)
    );
    assert.deepEqual(world.purged, [["catalog:p:443", "catalog:lists"]]);
  }
  assert.deepEqual(logged, []);
});
