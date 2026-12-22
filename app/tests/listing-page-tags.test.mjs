import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;

const card = (compositeId) => ({
  id: compositeId,
  attributes: {
    compositeId,
    category: { data: { attributes: { name: "hookah" } } },
    brand: { data: { attributes: { slug: "amy" } } }
  }
});

const listOf = (rows) => ({
  data: rows,
  meta: {
    pagination: {
      page: 1,
      pageSize: 24,
      pageCount: rows.length ? 1 : 0,
      total: rows.length
    }
  }
});

const setUp = (rows = []) => {
  const incrementalCache = createIncrementalCache();
  globalThis.fetch = withCatalogState(createCatalogState(), async () =>
    Response.json({
      data: {
        products: listOf(rows),
        counted: listOf(rows),
        picked: listOf(rows),
        fill: listOf([])
      }
    })
  );
  const load = createLoader({
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
  });
  const { renderStore } = load(join(src, "lib/nextStore.ts"));
  const tagsOf = (callback) =>
    runInRender(
      {
        incrementalCache,
        urlPathname: "/uk/hookah",
        isStaticGeneration: false,
        nextFetchId: 1
      },
      async () => {
        await callback();
        return renderStore()
          .tags.filter((tag) => tag !== "catalog")
          .sort();
      }
    );
  return {
    ...load(join(src, "lib/catalogRead.ts")),
    ...load(join(src, "lib/productList.ts")),
    ...load(join(src, "lib/categoryPrice.ts")),
    ...load(join(src, "lib/landingSelection.ts")),
    ...load(join(src, "utils/catalog/catalogLandings.ts")),
    tagsOf
  };
};

const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

const UNNAMED = ["catalog:lists", "catalog:lists:stock"];
const named = (key) => [`catalog:l:${key}`, "catalog:lists"];

test("a listing is named by its category, and by its brand or type when the route has one", () => {
  const { listPageTags } = setUp();
  const tags = (route) => listPageTags(route).slice(1);
  assert.deepEqual(tags({ category: "hookah" }), ["catalog:l:hookah"]);
  assert.deepEqual(tags({ category: "accessory", type: "bowls" }), [
    "catalog:l:accessory:t:bowls"
  ]);
  assert.deepEqual(
    tags({ category: "accessory", type: "bowls", brandSlug: "oblako" }),
    ["catalog:l:accessory:b:oblako"]
  );
  for (const route of [
    undefined,
    {},
    { category: null },
    { type: "bowls" },
    { brandSlug: "amy" },
    { category: "Hookah" },
    { category: "hookah", brandSlug: "Amy" },
    { category: "hookah", type: "a b" },
    { category: "hookah", brandSlug: "a".repeat(61) }
  ]) {
    assert.deepEqual(
      listPageTags(route),
      ["catalog:lists"],
      JSON.stringify(route)
    );
  }
});

test("a product list tags its page with its own listing unless a filter replaces the route's", async () => {
  const { getInitialProductList, tagsOf } = setUp();
  const list = (route, searchParams = {}) =>
    tagsOf(() =>
      getInitialProductList({ locale: "uk", searchParams, ...route })
    );

  assert.deepEqual(await list({ category: "hookah" }), named("hookah"));
  assert.deepEqual(
    await list({ category: "accessory", type: "bowls" }),
    named("accessory:t:bowls")
  );
  assert.deepEqual(
    await list({ category: "accessory", type: "bowls", brandSlug: "oblako" }),
    named("accessory:b:oblako")
  );
  assert.deepEqual(
    await list({ category: "accessory", type: "bowls", subtype: "phunnel" }),
    named("accessory:t:bowls")
  );
  assert.deepEqual(
    await list({
      category: "bong",
      type: "bonhy",
      landing: {
        field: "currentProduct.bong.material",
        operator: "eq",
        value: "glass"
      }
    }),
    named("bong:t:bonhy")
  );
  assert.deepEqual(
    await list({ category: "hookah", defaultFilter: { numberOf: { gt: 0 } } }),
    named("hookah")
  );

  for (const route of [
    {},
    { defaultFilter: { numberOf: { gt: 0 } } },
    {
      category: "hookah",
      defaultFilter: { category: { name: { notIn: ["tobacco"] } } }
    },
    {
      category: "hookah",
      brandSlug: "amy",
      defaultFilter: { brand: { slug: { in: ["amy", "alpha"] } } }
    },
    {
      category: "hookah",
      landing: { field: "brand.slug", operator: "in", value: ["amy"] }
    },
    {
      category: "hookah",
      type: "shafts",
      landing: { field: "type.slugType", operator: "eq", value: "other" }
    }
  ]) {
    assert.deepEqual(await list(route), UNNAMED, JSON.stringify(route));
  }
  assert.deepEqual(
    await list({ category: "hookah" }, { color: "black" }),
    named("hookah")
  );
});

test("a list across categories tags its page with each product it shows", async () => {
  const { getInitialProductList, catalogRead, tagsOf } = setUp([
    card("12-black"),
    card("15-red")
  ]);
  const shown = ["catalog:c:12-black", "catalog:c:15-red"];
  assert.deepEqual(
    await tagsOf(() =>
      getInitialProductList({
        locale: "uk",
        searchParams: {},
        defaultFilter: { category: { name: { notIn: ["tobacco"] } } }
      })
    ),
    [...shown, ...UNNAMED]
  );
  assert.deepEqual(
    await tagsOf(() =>
      getInitialProductList({
        locale: "uk",
        searchParams: {},
        category: "hookah"
      })
    ),
    named("hookah")
  );

  let reads = 0;
  const read = (pageTags, value) =>
    tagsOf(() =>
      catalogRead({
        key: ["shown", String(++reads)],
        pageTags,
        load: async () => value
      })
    );
  const picked = {
    articles: [{ products: { data: [card("12-black"), card("15-red")] } }]
  };
  const { FIXED_LIST_PAGE_TAGS, LISTS_PAGE_TAG } = setUp();
  assert.deepEqual(await read(FIXED_LIST_PAGE_TAGS, picked), [
    ...shown,
    "catalog:lists",
    "catalog:lists:fixed"
  ]);
  assert.deepEqual(await read(FIXED_LIST_PAGE_TAGS, { cityReviews: [] }), [
    "catalog:lists",
    "catalog:lists:fixed"
  ]);
  assert.deepEqual(await read(["catalog:c:12-black"], picked), [
    "catalog:c:12-black"
  ]);
  const { selectionPageTags } = setUp();
  assert.deepEqual(
    selectionPageTags({ category: "tobacco", brandSlug: "swipe" }),
    ["catalog:lists", "catalog:s:tobacco:b:swipe"]
  );
  assert.deepEqual(selectionPageTags({ type: "bonhy" }), ["catalog:lists"]);
  assert.deepEqual(
    await read(selectionPageTags({ category: "bong", type: "bonhy" }), picked),
    [...shown, "catalog:lists", "catalog:s:bong:t:bonhy"]
  );
  const crowd = Array.from({ length: 65 }, (_, index) => card(`${index}-x`));
  assert.deepEqual(
    await read([LISTS_PAGE_TAG], { products: { data: crowd } }),
    ["catalog:lists", "catalog:lists:any", "catalog:lists:stock"]
  );
});

test("a category price is read for the listing it describes", async () => {
  const { getCategoryPriceRange, tagsOf } = setUp();
  assert.deepEqual(
    await tagsOf(() => getCategoryPriceRange("hookah")),
    named("hookah")
  );
  assert.deepEqual(
    await tagsOf(() => getCategoryPriceRange("hookah", "amy", "shafts")),
    named("hookah:b:amy")
  );
  assert.deepEqual(
    await tagsOf(() =>
      getCategoryPriceRange("accessory", undefined, "bowls", {
        subtype: "phunnel"
      })
    ),
    named("accessory:t:bowls")
  );
});

test("a city selection is refreshed with its products and with stock moves inside its own section", async () => {
  const shown = { odId: 916, compositeId: "916-violet" };
  const { getLandingSelection, catalogLandingOf, tagsOf } = setUp([
    { id: "1", attributes: shown }
  ]);
  const selection = (section, slug) =>
    tagsOf(() => getLandingSelection("uk", catalogLandingOf(section, slug)));
  assert.deepEqual(await selection("hookah", "kyiv"), [
    "catalog:c:916-violet",
    "catalog:lists",
    "catalog:s:hookah"
  ]);
  assert.deepEqual(await selection("swipe", "kyiv"), [
    "catalog:c:916-violet",
    "catalog:lists",
    "catalog:s:tobacco:b:swipe"
  ]);
});
