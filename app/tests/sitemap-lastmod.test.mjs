import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";

const dated = (attributes, updatedAt) => ({
  data: { attributes: { ...attributes, updatedAt } }
});
const product = ({
  id,
  category,
  type,
  brand,
  updatedAt,
  ruUpdatedAt,
  brandUpdatedAt = "2026-01-01T00:00:00.000Z"
}) => ({
  attributes: {
    compositeId: id,
    updatedAt,
    category: dated({ name: category }, "2025-06-01T00:00:00.000Z"),
    type: type ? dated({ slugType: type }, "2025-07-01T00:00:00.000Z") : null,
    brand: dated({ slug: brand }, brandUpdatedAt)
  },
  ruUpdatedAt
});

const PRODUCTS = [
  product({
    id: "1-yahya-a",
    category: "hookah",
    brand: "yahya",
    updatedAt: "2026-03-01T10:00:00.000Z",
    ruUpdatedAt: "2026-04-01T10:00:00.000Z"
  }),
  product({
    id: "2-yahya-b",
    category: "hookah",
    brand: "yahya",
    updatedAt: "2026-05-01T10:00:00.000Z"
  }),
  product({
    id: "3-karma-shaft",
    category: "hookah",
    brand: "karma",
    updatedAt: "2026-02-01T10:00:00.000Z",
    brandUpdatedAt: "2026-02-15T00:00:00.000Z"
  }),
  product({
    id: "4-unity-coal",
    category: "coal",
    type: "kokosove",
    brand: "unity",
    updatedAt: "2026-06-01T10:00:00.000Z"
  }),
  product({ id: "5-orphan", category: "coal", brand: "unity", updatedAt: "x" })
];

const loadSitemap = (t, { pageSize = 250, fetchData } = {}) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
  const calls = [];
  const cacheEntries = [];
  const pageOf = (rows, page) => ({
    products: {
      data: rows.slice((page - 1) * pageSize, page * pageSize),
      meta: { pagination: { pageCount: Math.ceil(rows.length / pageSize) } }
    }
  });
  const answer = async (query, variables) => {
    const name = query.definitions[0].name.value;
    const rows =
      name === "GetSitemapTranslations"
        ? PRODUCTS.filter((p) => p.ruUpdatedAt).map((p) => ({
            attributes: {
              compositeId: p.attributes.compositeId,
              updatedAt: p.ruUpdatedAt
            }
          }))
        : PRODUCTS.map(({ attributes }) => ({ attributes }));
    return pageOf(rows, variables.page);
  };
  const { default: sitemap, dynamic } = createLoader({
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        cacheEntries.push(key);
        return load(new AbortController().signal);
      },
      fetchCatalogData: async (query, variables) => {
        calls.push({ query, variables });
        return (fetchData ?? answer)(query, variables);
      }
    }
  })(resolve(src, "app/sitemap.ts"));
  return { sitemap, dynamic, calls, cacheEntries, answer };
};

const lastmodOf = (entries, url) => {
  const entry = entries.find((item) => item.url === `${BASE}${url}`);
  assert.ok(entry, url);
  return entry.lastModified?.toISOString();
};

test("product URLs carry their own Strapi updatedAt per locale", async (t) => {
  const { sitemap } = loadSitemap(t);
  const entries = await sitemap();
  assert.equal(
    lastmodOf(entries, "/uk/hookah/yahya/1-yahya-a"),
    "2026-03-01T10:00:00.000Z"
  );
  assert.equal(
    lastmodOf(entries, "/ru/hookah/yahya/1-yahya-a"),
    "2026-04-01T10:00:00.000Z"
  );
  assert.equal(
    lastmodOf(entries, "/ru/hookah/yahya/2-yahya-b"),
    "2026-05-01T10:00:00.000Z"
  );
});

test("listing URLs take the latest change of their products or owner", async (t) => {
  const { sitemap } = loadSitemap(t);
  const entries = await sitemap();
  assert.equal(lastmodOf(entries, "/uk"), "2026-06-01T10:00:00.000Z");
  assert.equal(lastmodOf(entries, "/uk/hookah"), "2026-05-01T10:00:00.000Z");
  assert.equal(
    lastmodOf(entries, "/ru/hookah/yahya"),
    "2026-05-01T10:00:00.000Z"
  );
  assert.equal(
    lastmodOf(entries, "/uk/hookah/karma"),
    "2026-02-15T00:00:00.000Z"
  );
  assert.equal(
    lastmodOf(entries, "/uk/coal/kokosove/unity"),
    "2026-06-01T10:00:00.000Z"
  );
});

test("URLs without a known date have no lastmod instead of the current time", async (t) => {
  const { sitemap } = loadSitemap(t);
  const entries = await sitemap();
  assert.equal(lastmodOf(entries, "/uk/tobacco"), undefined);
  assert.equal(lastmodOf(entries, "/uk/tobacco/molfar"), undefined);
  assert.ok(!entries.some(({ url }) => url === `${BASE}/uk/accessory/shlangi`));
  const now = Date.now();
  for (const { lastModified } of entries) {
    if (lastModified) assert.ok(now - lastModified.getTime() > 60_000);
  }
});

test("the sitemap renders per request from one catalog data cache entry", async (t) => {
  const { sitemap, dynamic, calls, cacheEntries } = loadSitemap(t);
  const entries = await sitemap();
  assert.equal(cacheEntries.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(dynamic, "force-dynamic");
  assert.equal(
    entries.filter(({ url }) => url.includes("/1-yahya-a")).length,
    2
  );
});

test("the sitemap pages through products and gives the same entries", async (t) => {
  const whole = await loadSitemap(t).sitemap();
  const { sitemap, calls, cacheEntries } = loadSitemap(t, { pageSize: 2 });
  assert.deepEqual(await sitemap(), whole);
  assert.equal(cacheEntries.length, 1);
  assert.deepEqual(
    calls
      .map(({ query, variables }) => [
        query.definitions[0].name.value,
        variables.page
      ])
      .sort(),
    [
      ["GetSitemapProducts", 1],
      ["GetSitemapProducts", 2],
      ["GetSitemapProducts", 3],
      ["GetSitemapTranslations", 1]
    ]
  );
  const firstPages = calls.slice(0, 2).map(({ variables }) => variables.page);
  assert.deepEqual(firstPages, [1, 1]);
});

test("a failed page fails the sitemap instead of shortening it", async (t) => {
  let answer;
  const loaded = loadSitemap(t, {
    pageSize: 2,
    fetchData: async (query, variables) => {
      if (variables.page === 2) throw new Error("Strapi is down");
      return answer(query, variables);
    }
  });
  answer = loaded.answer;
  await assert.rejects(loaded.sitemap(), /Strapi is down/);
});

test("the sitemap stops when Strapi reports an absurd page count", async (t) => {
  const { sitemap, calls } = loadSitemap(t, {
    fetchData: async () => ({
      products: { data: [], meta: { pagination: { pageCount: 100000 } } }
    })
  });
  await assert.rejects(sitemap(), /100000 product pages/);
  assert.ok(calls.length <= 2);
  assert.ok(calls.every(({ variables }) => variables.page === 1));
});

test("an empty Strapi answer fails the sitemap without being cached", async (t) => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const { appRequire } = await import("./support/load-tsx.mjs");
  const { staticGenerationAsyncStorage } = appRequire(
    "next/dist/client/components/static-generation-async-storage.external"
  );
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });

  let rows = [];
  const requests = [];
  const { createCatalogState, withCatalogState } = await import(
    "./support/catalog-state.mjs"
  );
  globalThis.fetch = withCatalogState(
    createCatalogState(),
    async (url, init) => {
      const { operationName } = JSON.parse(init.body);
      requests.push(operationName);
      const data = operationName === "GetSitemapProducts" ? rows : [];
      return new Response(
        JSON.stringify({
          data: {
            products: { data: data, meta: { pagination: { pageCount: 1 } } }
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
  );
  const entries = new Map();
  const stored = () =>
    [...entries.keys()].filter((key) => JSON.parse(key)[0] === "catalog-v4")
      .length;
  const incrementalCache = {
    isOnDemandRevalidate: false,
    fetchCacheKey: async (key) => key,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, { value, isStale: false });
    }
  };
  const { default: sitemap } = createLoader({
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
  })(resolve(src, "app/sitemap.ts"));
  const render = () =>
    staticGenerationAsyncStorage.run(
      { incrementalCache, urlPathname: "/sitemap.xml", nextFetchId: 1 },
      sitemap
    );

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await assert.rejects(render(), /no products for the sitemap/);
    assert.equal(stored(), 0);
    assert.equal(requests.length, attempt * 2);
  }

  rows = PRODUCTS.map(({ attributes }) => ({ attributes }));
  const healthy = await render();
  assert.ok(healthy.some(({ url }) => url.includes("/1-yahya-a")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(stored(), 1);
  const requestsAfterHealthy = requests.length;
  assert.deepEqual(await render(), healthy);
  assert.equal(requests.length, requestsAfterHealthy);
});

test("the sitemap derives populated subtype and brand paths even without dates", async (t) => {
  const products = [
    product({
      id: "1",
      category: "accessory",
      type: "kolbi",
      brand: "2x2-hookah"
    }),
    product({
      id: "2",
      category: "accessory",
      type: "chasha",
      brand: "2x2-hookah"
    }),
    product({
      id: "3",
      category: "accessory",
      type: "chasha",
      brand: "2x2-hookah"
    }),
    product({ id: "4", category: "coal", type: "kokosove", brand: "unity" })
  ];
  for (const { attributes } of products) {
    for (const relation of [
      attributes.category,
      attributes.type,
      attributes.brand
    ]) {
      delete relation.data.attributes.updatedAt;
    }
  }
  const { sitemap } = loadSitemap(t, {
    fetchData: async (query) => ({
      products: {
        data:
          query.definitions[0].name.value === "GetSitemapProducts"
            ? products
            : [],
        meta: { pagination: { pageCount: 1 } }
      }
    })
  });
  const entries = await sitemap();
  for (const locale of ["uk", "ru"]) {
    for (const path of [
      "accessory/kolbi",
      "accessory/kolbi/2x2-hookah",
      "accessory/chasha",
      "accessory/chasha/2x2-hookah",
      "coal/kokosove",
      "coal/kokosove/unity"
    ]) {
      const matches = entries.filter(
        ({ url }) => url === `${BASE}/${locale}/${path}`
      );
      assert.equal(matches.length, 1, path);
      assert.equal(matches[0].lastModified, undefined);
    }
    assert.ok(
      !entries.some(
        ({ url }) => url === `${BASE}/${locale}/accessory/mundshtuki`
      )
    );
  }
});

test("subtype sitemap uses only catalog messages to guard listing paths", async (t) => {
  const products = [
    product({
      id: "1",
      category: "accessory",
      type: "kolbi",
      brand: "2x2-hookah"
    }),
    product({
      id: "2",
      category: "accessory",
      type: "chasha",
      brand: "2x2-hookah"
    }),
    product({
      id: "3",
      category: "accessory",
      type: "does-not-exist",
      brand: "2x2-hookah"
    }),
    product({ id: "4", category: "coal", type: "list", brand: "unity" }),
    product({ id: "5", category: "coal", type: "kokosove", brand: "unity" }),
    product({
      id: "6",
      category: "accessory",
      type: "mundshtuki",
      brand: "yahya"
    }),
    product({ id: "7", category: "coal", type: "gorihove", brand: "gresco" })
  ];
  const { sitemap, calls } = loadSitemap(t, {
    fetchData: async (query) => ({
      products: {
        data:
          query.definitions[0].name.value === "GetSitemapProducts"
            ? products
            : [],
        meta: { pagination: { pageCount: 1 } }
      }
    })
  });
  const entries = await sitemap();
  const paths = entries.map(({ url }) => new URL(url).pathname);
  for (const locale of ["uk", "ru"]) {
    assert.ok(paths.includes(`/${locale}/accessory/kolbi/2x2-hookah`));
    assert.ok(paths.includes(`/${locale}/accessory/chasha`));
    assert.ok(paths.includes(`/${locale}/accessory/chasha/2x2-hookah`));
    assert.ok(paths.includes(`/${locale}/accessory/mundshtuki`));
    assert.ok(paths.includes(`/${locale}/accessory/mundshtuki/yahya`));
    assert.ok(paths.includes(`/${locale}/coal/gorihove`));
    assert.ok(paths.includes(`/${locale}/coal/gorihove/gresco`));
    for (const path of [
      "accessory/does-not-exist",
      "accessory/does-not-exist/2x2-hookah",
      "coal/list",
      "coal/list/unity"
    ]) {
      assert.ok(!paths.includes(`/${locale}/${path}`), path);
    }
    assert.ok(paths.includes(`/${locale}/coal/kokosove/unity`));
  }
  const productQuery = calls.find(
    ({ query }) => query.definitions[0].name.value === "GetSitemapProducts"
  ).query;
  const productsSelection =
    productQuery.definitions[0].selectionSet.selections[0].selectionSet.selections.find(
      ({ name }) => name.value === "data"
    ).selectionSet.selections[0].selectionSet.selections;
  const brandSelection = productsSelection.find(
    ({ name }) => name.value === "brand"
  ).selectionSet.selections[0].selectionSet.selections[0].selectionSet
    .selections;
  assert.ok(
    !brandSelection.some(({ name }) => name.value === "types_connection")
  );
  assert.equal(calls.length, 2);
});

test("sitemap preserves newer hookah brands and accessory products independently of written brand messages", async (t) => {
  const rows = [
    product({ id: "1-totem", category: "hookah", brand: "totem" }),
    product({ id: "2-hornet", category: "hookah", brand: "hornet" }),
    product({
      id: "3-catalog-only",
      category: "hookah",
      brand: "catalog-only-brand"
    }),
    product({
      id: "4-hose",
      category: "accessory",
      type: "shlangi",
      brand: "hornet"
    }),
    product({
      id: "5-seal",
      category: "accessory",
      type: "ushhilnyuvachi",
      brand: "yahya"
    }),
    product({
      id: "6-glass",
      category: "accessory",
      type: "kolbi",
      brand: "2x2-hookah"
    }),
    product({
      id: "7-bowl",
      category: "accessory",
      type: "chasha",
      brand: "2x2-hookah"
    })
  ];
  const { sitemap } = loadSitemap(t, {
    fetchData: async (query) => ({
      products: {
        data:
          query.definitions[0].name.value === "GetSitemapProducts" ? rows : [],
        meta: {
          pagination: {
            pageCount: 1,
            total:
              query.definitions[0].name.value === "GetSitemapProducts"
                ? rows.length
                : 0
          }
        }
      }
    })
  });
  const paths = new Set(
    (await sitemap()).map(({ url }) => new URL(url).pathname)
  );
  for (const locale of ["uk", "ru"]) {
    for (const path of [
      "hookah/totem",
      "hookah/totem/1-totem",
      "hookah/hornet",
      "hookah/hornet/2-hornet",
      "hookah/catalog-only-brand/3-catalog-only",
      "accessory/shlangi",
      "accessory/shlangi/hornet",
      "accessory/shlangi/hornet/4-hose",
      "accessory/ushhilnyuvachi",
      "accessory/ushhilnyuvachi/yahya",
      "accessory/ushhilnyuvachi/yahya/5-seal",
      "accessory/kolbi/2x2-hookah",
      "accessory/chasha/2x2-hookah"
    ])
      assert.ok(paths.has(`/${locale}/${path}`), path);
    assert.ok(!paths.has(`/${locale}/accessory/mundshtuki`));
  }
});
