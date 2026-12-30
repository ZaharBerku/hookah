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
import { createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;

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

const setUp = ({ purge, strapi, sitemapFails = false } = {}) => {
  process.env.REVALIDATE_SECRET = SECRET;
  const sitemap = { invalidations: 0 };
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
  const purged = [];
  const waited = [];
  if (purge !== undefined) {
    globalThis[REQUEST_CONTEXT] = {
      get: () => ({
        waitUntil: (promise) => waited.push(promise),
        ...(purge && {
          purge: {
            dangerouslyDeleteByTag: async (tags) => {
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
  incrementalCache.revalidateTag = async (tags) => {
    revalidatedTags.push(...[tags].flat());
  };
  const load = createLoader({
    "@/lib/sitemapSnapshot": {
      invalidateSitemap: async () => {
        if (sitemapFails) throw new Error("runtime cache unavailable");
        sitemap.invalidations++;
      }
    }
  });
  const publish = load(join(src, "lib/catalogPublish.ts"));
  const { catalogRead } = load(join(src, "lib/catalogRead.ts"));
  const { renderStore } = load(join(src, "lib/nextStore.ts"));
  const stores = [];
  const run = (callback, isStaticGeneration = false) => {
    const store = {
      incrementalCache,
      urlPathname: "/api/revalidate",
      isStaticGeneration
    };
    stores.push(store);
    return runInRender(store, callback);
  };
  return {
    ...publish,
    catalogRead,
    renderStore,
    catalog,
    publications,
    requests,
    purged,
    waited,
    incrementalCache,
    revalidatedTags,
    sitemap,
    stores,
    run
  };
};

test("a change scoped to products touches their pages, their groups' pages and listing pages only", () => {
  const { pageTagsFor, normalizeChange } = setUp();
  assert.deepEqual(pageTagsFor({ all: true }), ["catalog"]);
  assert.deepEqual(
    pageTagsFor({
      products: [
        { odId: 809, compositeId: "808" },
        { compositeId: "12-x" },
        { odId: 3, compositeId: "legacy-fixture-plain" },
        { odId: 4 }
      ],
      groups: ["tobacco:swipe"]
    }),
    [
      "catalog:lists",
      "catalog:c:808",
      "catalog:c:12-x",
      "catalog:c:legacy-fixture-plain",
      "catalog:g:tobacco%3Aswipe"
    ]
  );
  assert.deepEqual(normalizeChange({ products: [{ compositeId: "legacy" }] }), {
    products: [{ compositeId: "legacy" }]
  });
  assert.deepEqual(
    normalizeChange({
      products: [{ odId: 1 }],
      groups: ["tobacco:swipe", "tobacco:swipe", "brand:x", "tobacco:Bad"]
    }),
    { products: [{ odId: 1 }], groups: ["tobacco:swipe"] }
  );
  for (const change of [
    {},
    { products: [{}] },
    { products: [{ compositeId: "" }] }
  ]) {
    assert.deepEqual(normalizeChange(change), { all: true });
  }
  assert.deepEqual(
    normalizeChange({
      products: Array.from({ length: 201 }, (_, index) => ({ odId: index + 1 }))
    }),
    { all: true }
  );
});

test("a change limited to listings touches those and pages showing its products instead of every listing", () => {
  const { pageTagsFor, normalizeChange } = setUp();
  const products = [{ odId: 808, compositeId: "808-a" }];
  const lists = ["hookah", "hookah:b:amy", "hookah:t:shafts"];
  assert.deepEqual(
    pageTagsFor({ products, groups: ["tobacco:swipe"], lists }),
    [
      "catalog:lists:any",
      "catalog:l:hookah",
      "catalog:l:hookah:b:amy",
      "catalog:l:hookah:t:shafts",
      "catalog:c:808-a",
      "catalog:g:tobacco%3Aswipe"
    ]
  );
  assert.deepEqual(
    pageTagsFor({
      products,
      lists: ["coal", "hookah", "hookah:b:amy"],
      stockLists: ["hookah", "hookah:b:amy"],
      stockProducts: [808]
    }),
    [
      "catalog:lists:any",
      "catalog:lists:stock",
      "catalog:lists:promo",
      "catalog:s:hookah",
      "catalog:s:hookah:b:amy",
      "catalog:n:808",
      "catalog:l:coal",
      "catalog:l:hookah",
      "catalog:l:hookah:b:amy",
      "catalog:c:808-a"
    ]
  );
  assert.deepEqual(
    pageTagsFor({
      products,
      lists: ["hookah", "pod", "pod:t:pod-systemy"],
      stockLists: ["pod", "pod:t:pod-systemy"]
    }),
    [
      "catalog:lists:any",
      "catalog:lists:stock",
      "catalog:lists:promo",
      "catalog:s:pod",
      "catalog:s:pod:t:pod-systemy",
      "catalog:l:hookah",
      "catalog:l:pod",
      "catalog:l:pod:t:pod-systemy",
      "catalog:c:808-a"
    ]
  );
  assert.deepEqual(pageTagsFor({ products, lists: [] }), [
    "catalog:lists:any",
    "catalog:c:808-a"
  ]);
  assert.deepEqual(
    normalizeChange({
      products,
      lists: ["hookah:b:amy", "hookah", "hookah"],
      stockLists: ["hookah", "hookah"]
    }),
    { products, lists: ["hookah", "hookah:b:amy"], stockLists: ["hookah"] }
  );
  assert.deepEqual(normalizeChange({ products, lists: [], stockLists: [] }), {
    products,
    lists: []
  });
  for (const unknown of [
    undefined,
    "hookah",
    ["hookah", "Hookah"],
    ["hookah", 7],
    ["hookah:x:amy"],
    [`hookah:b:${"a".repeat(61)}`],
    Array.from({ length: 151 }, (_, index) => `hookah:b:brand-${index}`)
  ]) {
    const change = normalizeChange({
      products,
      lists: unknown,
      stockLists: ["hookah"]
    });
    assert.deepEqual(change, { products }, JSON.stringify(unknown));
    assert.deepEqual(pageTagsFor(change), ["catalog:lists", "catalog:c:808-a"]);
  }
  for (const unknown of [null, "hookah", true, ["Hookah"], [7]]) {
    assert.deepEqual(
      normalizeChange({ products, lists: ["hookah"], stockLists: unknown }),
      { products },
      JSON.stringify(unknown)
    );
  }
  assert.deepEqual(
    normalizeChange({
      products,
      lists: ["hookah"],
      stockLists: ["hookah"],
      stockProducts: [808, 5, 808]
    }),
    {
      products,
      lists: ["hookah"],
      stockLists: ["hookah"],
      stockProducts: [5, 808]
    }
  );
  for (const unknown of [null, 808, ["808"], [0], [1.5], [-3]]) {
    assert.deepEqual(
      normalizeChange({ products, lists: ["hookah"], stockProducts: unknown }),
      { products },
      JSON.stringify(unknown)
    );
  }
  assert.deepEqual(normalizeChange({ all: true, lists: ["hookah"] }), {
    all: true
  });
  const groups = (count) =>
    Array.from({ length: count }, (_, index) => `tobacco:brand-${index}`);
  assert.equal(
    normalizeChange({ products, groups: groups(50) }).all,
    undefined
  );
  assert.deepEqual(normalizeChange({ products, groups: groups(51) }), {
    all: true
  });
});

test("a limited change delivered by the CMS deletes only its listings", async () => {
  const world = setUp({ purge: async () => {} });
  world.catalog.publish({ all: true });
  const result = await world.run(() =>
    world.publishCatalogChange({
      revision: 2,
      epoch: "test-epoch",
      products: [{ odId: 5, compositeId: "5-a" }],
      lists: ["coal", "coal:b:ember", "hookah"],
      stockLists: ["coal"]
    })
  );
  assert.deepEqual(result.scope.lists, ["coal", "coal:b:ember", "hookah"]);
  assert.deepEqual(result.scope.stockLists, ["coal"]);
  assert.deepEqual(world.purged, [
    [
      "catalog:lists:any",
      "catalog:lists:stock",
      "catalog:lists:promo",
      "catalog:s:coal",
      "catalog:l:coal",
      "catalog:l:coal:b:ember",
      "catalog:l:hookah",
      "catalog:c:5-a"
    ]
  ]);
});

test("a full refresh records a publication with the CMS, stores the confirmed state, then deletes pages", async () => {
  const world = setUp({ purge: async () => {} });
  const result = await world.run(() =>
    world.publishCatalogChange({ all: true })
  );
  assert.deepEqual(result, { revision: 2, scope: { all: true } });
  assert.deepEqual(world.publications, [{ all: true }]);
  const publication = world.requests.find(({ url }) =>
    url.endsWith(PUBLICATIONS_PATH)
  );
  assert.equal(
    new Headers(publication.init.headers).get("authorization"),
    `Bearer ${SECRET}`
  );
  assert.deepEqual(world.purged, [["catalog"]]);
  assert.equal(world.sitemap.invalidations, 1);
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
    odId: index + 1,
    compositeId: `${index + 1}-p`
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
  assert.equal(world.purged.flat()[0], "catalog:lists");
  assert.equal(world.purged.flat().at(-1), "catalog:c:20-p");
  assert.equal(world.sitemap.invalidations, 1);
});

test("a settle pass deletes pages again but leaves the sitemap", async () => {
  const world = setUp({ purge: async () => {} });
  world.catalog.publish({ all: true });
  await world.run(() =>
    world.publishCatalogChange({
      revision: 2,
      epoch: "test-epoch",
      all: true,
      settle: true
    })
  );
  assert.deepEqual(world.purged, [["catalog"]]);
  assert.equal(world.sitemap.invalidations, 0);
});

test("a sitemap that cannot be marked stale fails the refresh so the CMS delivers it again", async () => {
  const world = setUp({ purge: async () => {}, sitemapFails: true });
  await assert.rejects(
    world.run(() => world.publishCatalogChange({ all: true })),
    (error) => error.code === "SITEMAP_FAILED"
  );
});

test("a delivered publication the CMS state does not cover fails instead of deleting pages", async () => {
  for (const request of [
    { revision: 9, epoch: "test-epoch", all: true },
    { revision: 1, epoch: "another-history", all: true }
  ]) {
    const world = setUp({ purge: async () => {} });
    await assert.rejects(
      world.run(() => world.publishCatalogChange(request)),
      (error) => error.code === "STATE_MISMATCH",
      JSON.stringify(request)
    );
    assert.deepEqual(world.purged, []);
  }
  const legacy = setUp({
    purge: async () => {},
    strapi: async (input, init, wrapped) =>
      new URL(String(input)).pathname === "/api/storefront/catalog-state"
        ? new Response("Not Found", { status: 404 })
        : wrapped(input, init)
  });
  console.error = () => {};
  for (const revision of [3, 0]) {
    await assert.rejects(
      legacy.run(() =>
        legacy.publishCatalogChange({
          revision,
          epoch: "test-epoch",
          all: true
        })
      ),
      (error) => error.code === "STATE_MISMATCH"
    );
  }
  assert.deepEqual(legacy.purged, []);
});

test("a shared state copy that cannot be read back fails the refresh", async () => {
  const world = setUp({ purge: async () => {} });
  world.incrementalCache.set = async () => {};
  await assert.rejects(
    world.run(() => world.publishCatalogChange({ all: true })),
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
        pageTags: ["catalog:c:12-x", "catalog:lists"],
        load: async () => "available"
      });
      return world.renderStore().tags;
    });
    await world.run(() =>
      world.publishCatalogChange({ revision: 1, all: true })
    );
    await world.run(() =>
      world.publishCatalogChange({
        revision: 1,
        products: [{ odId: 12, compositeId: "12-x" }]
      })
    );
    await world.run(() =>
      world.publishCatalogChange({
        revision: 1,
        products: [{ odId: 12, compositeId: "12-x" }],
        lists: ["hookah"],
        stockLists: ["hookah"]
      })
    );
    const purged = new Set(world.purged.flat());
    assert.deepEqual(
      tags.filter((tag) => !purged.has(tag)),
      []
    );
    if (environment === "preview") {
      for (const tag of purged)
        assert.ok(tag.startsWith(`${deployment}:`), tag);
    }
    return tags;
  };
  const first = await check("preview", "dpl_first");
  const second = await check("preview", "dpl_second");
  assert.equal(
    first.some((tag) => second.includes(tag)),
    false
  );
  const production = [
    "catalog",
    "catalog:c:12-x",
    "catalog:lists",
    "catalog:lists:stock"
  ];
  assert.deepEqual(await check("production", "dpl_first"), production);
  assert.deepEqual(await check("production", "dpl_second"), production);
});

test("a preview deployment's own refresh never publishes with the shared CMS", async () => {
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_DEPLOYMENT_ID = "dpl_isolated";
  const world = setUp({ purge: async () => {} });
  const before = world.catalog.get();
  const result = await world.run(() =>
    world.publishCatalogChange({ products: [{ odId: 4, compositeId: "4-x" }] })
  );
  assert.deepEqual(result, {
    revision: before.revision,
    scope: { all: true }
  });
  assert.deepEqual(world.publications, []);
  assert.deepEqual(world.catalog.get(), before);
  assert.deepEqual(world.purged, [["dpl_isolated:catalog"]]);
});

test("outside Vercel pages are deleted by tag through the data cache", async () => {
  const world = setUp();
  await world.run(() =>
    world.publishCatalogChange({ products: [{ odId: 4, compositeId: "4-x" }] })
  );
  assert.deepEqual(world.revalidatedTags, ["catalog:lists", "catalog:c:4-x"]);
});

test("pages are deleted before the call returns, from a render too, and never left for the end of the request", async () => {
  const world = setUp();
  await world.run(() => world.publishCatalogChange({ all: true }));
  assert.deepEqual(world.revalidatedTags, ["catalog"]);
  await world.run(() => world.publishCatalogChange({ all: true }), true);
  assert.deepEqual(world.revalidatedTags, ["catalog", "catalog"]);
  for (const store of world.stores) {
    assert.equal(store.revalidatedTags, undefined);
    assert.equal(store.pendingRevalidates, undefined);
  }
});

test("a failing data cache fails the deletion instead of reporting it done", async () => {
  const world = setUp();
  world.incrementalCache.revalidateTag = async () => {
    throw new Error("disk full");
  };
  await assert.rejects(
    world.run(() => world.publishCatalogChange({ all: true }))
  );
});

test("on Vercel a missing or failing purge API fails the refresh", async () => {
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
  assert.deepEqual(world.purged, [["catalog:lists", "catalog:c:443-cola"]]);
  assert.equal(world.sitemap.invalidations, 1);
  const stored = [...world.incrementalCache.entries.values()].map(({ value }) =>
    JSON.parse(value.data.body)
  );
  assert.deepEqual(
    stored.map(({ revision }) => revision),
    [2]
  );

  const unscoped = setUp({ purge: async () => {} });
  await unscoped.run(() => unscoped.publishAfterOrder([]));
  assert.deepEqual(unscoped.requests, []);
  assert.deepEqual(unscoped.purged, []);
  assert.deepEqual(unscoped.waited, []);

  const legacy = setUp({ purge: async () => {} });
  await legacy.run(() => legacy.publishAfterOrder([{ compositeId: "legacy" }]));
  assert.deepEqual(legacy.publications, []);
  assert.deepEqual(legacy.purged, [["catalog:lists", "catalog:c:legacy"]]);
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
  assert.deepEqual(JSON.parse(JSON.stringify(logged.at(-1))), [
    "Catalog publication after an order failed",
    { code: "STATE_UNAVAILABLE" }
  ]);
  assert.doesNotMatch(JSON.stringify(logged), /443-cola/);
});

const ORDER_PUBLICATIONS_PATH = "/api/storefront/order-publications";

test("a protected checkout refreshes the receipt product even without a notification", async () => {
  const { NextRequest } = await import("next/server.js");
  const item = {
    item_id: "443-cola",
    item_name: "Cola",
    quantity: 1,
    price: 100
  };
  const asked = [];
  const world = setUp({
    purge: async () => {},
    strapi: async (input, init, wrapped) => {
      if (!String(input).endsWith(ORDER_PUBLICATIONS_PATH))
        return wrapped(input, init);
      asked.push(JSON.parse(init.body));
      const { epoch, revision } = world.catalog.get();
      return Response.json({ epoch, revision });
    }
  });
  const load = createLoader({
    "@/lib/strapi": {
      orderPortalEnabled: () => true,
      strapiOrderPortal: async () =>
        Response.json({
          ok: true,
          status: "Processing",
          revision: 1,
          replayed: false,
          ref: "R".repeat(43),
          receipt: {
            transaction_id: "9",
            value: 100,
            currency: "UAH",
            items: [item]
          }
        })
    }
  });
  const { submitCheckout } = load(join(src, "lib/checkoutV2.ts"));
  const request = new NextRequest("https://shop.test/api/sendOrder", {
    method: "POST",
    headers: {
      origin: "https://shop.test",
      "content-type": "application/json",
      "x-customer-action": "1",
      cookie: "__Host-order=" + "G".repeat(43)
    }
  });
  const response = await world.run(() =>
    submitCheckout(
      request,
      {
        version: 2,
        contactMode: "call",
        expectedTotal: 100,
        items: [{ compositeId: item.item_id, quantity: 1 }],
        idempotencyKey: "v2." + "K".repeat(43)
      },
      "127.0.0.1",
      { onOrderAccepted: world.publishAfterOrder }
    )
  );
  assert.equal(response.status, 200);
  await world.waited[0];
  assert.deepEqual(asked, [{ order: 9 }]);
  assert.deepEqual(world.purged, [["catalog:lists", "catalog:c:443-cola"]]);
  assert.deepEqual(world.publications, []);
});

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
  assert.deepEqual(world.purged, [["catalog:lists", "catalog:c:443-cola"]]);
  const stored = [...world.incrementalCache.entries.values()].map(({ value }) =>
    JSON.parse(value.data.body)
  );
  assert.deepEqual(
    stored.map(({ revision }) => revision),
    [2]
  );
  assert.deepEqual(logged, []);
});

test("an accepted order refreshes only the listings the CMS names for it", async () => {
  for (const accepted of [
    { compositeId: "443-cola", odId: 443 },
    { compositeId: "443-cola" }
  ]) {
    const world = setUp({
      purge: async () => {},
      strapi: async (input, init, wrapped) => {
        if (!String(input).endsWith(ORDER_PUBLICATIONS_PATH)) {
          return wrapped(input, init);
        }
        const state = world.catalog.publish({ products: [{ odId: 443 }] });
        return Response.json({
          epoch: state.epoch,
          revision: state.revision,
          products: [{ odId: 443, compositeId: "443-cola" }],
          lists: ["coal", "coal:b:ember"],
          stockLists: ["coal", "coal:b:ember"],
          stockProducts: [443]
        });
      }
    });
    await world.run(() => world.publishAfterOrder([accepted], "9"));
    assert.equal(world.purged.length, 1);
    assert.deepEqual([...world.purged[0]].sort(), [
      "catalog:c:443-cola",
      "catalog:l:coal",
      "catalog:l:coal:b:ember",
      "catalog:lists:any",
      "catalog:lists:promo",
      "catalog:lists:stock",
      "catalog:n:443",
      "catalog:s:coal",
      "catalog:s:coal:b:ember"
    ]);
  }
});

test("listings named for an order count only while the CMS read them for every product the storefront accepted", async () => {
  const cola = { compositeId: "443-cola", odId: 443 };
  for (const [products, accepted] of [
    [[cola], [cola, { compositeId: "512-mint", odId: 512 }]],
    [[cola], [cola, { compositeId: "443-legacy" }]],
    [[cola], [{ compositeId: "443-legacy" }]],
    [[{ odId: 443 }], [cola]],
    [[null, "443-cola"], [cola]],
    ["443-cola", [cola]],
    [undefined, [cola]]
  ]) {
    const world = setUp({
      purge: async () => {},
      strapi: async (input, init, wrapped) => {
        if (!String(input).endsWith(ORDER_PUBLICATIONS_PATH)) {
          return wrapped(input, init);
        }
        const state = world.catalog.publish({ products: [{ odId: 443 }] });
        return Response.json({
          epoch: state.epoch,
          revision: state.revision,
          products,
          lists: ["coal", "coal:b:ember"],
          stockLists: ["coal", "coal:b:ember"],
          stockProducts: [443]
        });
      }
    });
    await world.run(() => world.publishAfterOrder(accepted, "9"));
    assert.deepEqual(
      world.purged,
      [
        [
          "catalog:lists",
          ...accepted.map(({ compositeId }) => `catalog:c:${compositeId}`)
        ]
      ],
      JSON.stringify([products, accepted])
    );
  }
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
    assert.deepEqual(world.purged, [["catalog:lists", "catalog:c:443-cola"]]);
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
    assert.deepEqual(world.purged, [["catalog:lists", "catalog:c:443-cola"]]);
  }
  assert.deepEqual(logged, []);
});
