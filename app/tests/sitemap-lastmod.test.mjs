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
  const { default: sitemap, revalidate } = createLoader({
    "@/lib/server": {
      cachedCatalog: async (key, load) => {
        cacheEntries.push(key);
        return load();
      },
      fetchCatalogData: async (query, variables) => {
        calls.push({ query, variables });
        return (fetchData ?? answer)(query, variables);
      }
    }
  })(resolve(src, "app/sitemap.ts"));
  return { sitemap, revalidate, calls, cacheEntries, answer };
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
  assert.equal(lastmodOf(entries, "/uk/accessory/shlangi"), undefined);
  const now = Date.now();
  for (const { lastModified } of entries) {
    if (lastModified) assert.ok(now - lastModified.getTime() > 60_000);
  }
});

test("the sitemap reads Strapi through one data cache entry and regenerates every five minutes", async (t) => {
  const { sitemap, revalidate, calls, cacheEntries } = loadSitemap(t);
  const entries = await sitemap();
  assert.equal(cacheEntries.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(revalidate, 300);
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
    calls.map(({ query, variables }) => [
      query.definitions[0].name.value,
      variables.page
    ]),
    [
      ["GetSitemapProducts", 1],
      ["GetSitemapProducts", 2],
      ["GetSitemapProducts", 3],
      ["GetSitemapTranslations", 1]
    ]
  );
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
  await assert.rejects(sitemap(), /100000 sitemap pages/);
  assert.equal(calls.length, 1);
});
