import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { priceQuery } from "./support/category-prices.mjs";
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

const setUp = (rows = [], fill = [], prices = [], onPage) => {
  const catalog = createCatalogState();
  const incrementalCache = createIncrementalCache();
  const priceReads = [];
  globalThis.fetch = withCatalogState(catalog, async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    if (variables?.discountedFilters) {
      onPage?.(catalog, variables.page);
      priceReads.push({
        page: variables.page,
        revision: new Headers(init.headers).get("x-catalog-revision")
      });
      return Response.json({ data: priceQuery(prices, query, variables) });
    }
    return Response.json({
      data: {
        products: listOf(rows),
        counted: listOf(rows),
        picked: listOf(rows),
        fill: listOf(fill)
      }
    });
  });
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
    ...load(join(src, "utils/catalog/landingSelections.ts")),
    ...load(join(src, "utils/catalog/filters.ts")),
    tagsOf,
    priceReads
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
    await list({ category: "hookah" }, { "brand.slug.eq": "amy" }),
    UNNAMED
  );
});

test("a list across categories tags its page with each product it shows", async () => {
  const { getInitialProductList, catalogRead, tagsOf, PROMO_LIST_FILTER } =
    setUp([card("12-black"), card("15-red")]);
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
  const promo = (searchParams, defaultFilter = PROMO_LIST_FILTER) =>
    tagsOf(() =>
      getInitialProductList({ locale: "uk", searchParams, defaultFilter })
    );
  const inPromo = [...shown, "catalog:lists", "catalog:lists:promo"];
  assert.deepEqual(await promo({}), inPromo);
  assert.deepEqual(
    await promo({}, structuredClone(PROMO_LIST_FILTER)),
    inPromo
  );
  assert.deepEqual(
    await promo({}, { ...PROMO_LIST_FILTER, price: { gt: 500 } }),
    [...shown, ...UNNAMED]
  );
  assert.deepEqual(await promo({}, {}), [...shown, ...UNNAMED]);
  assert.deepEqual(
    await promo({}, { discount: { gt: 1 }, ...PROMO_LIST_FILTER }),
    inPromo
  );
  assert.deepEqual(await promo({ "brand.slug.eq": "amy" }), [
    ...shown,
    ...UNNAMED
  ]);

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
    ["catalog:lists", "catalog:s:bong:t:bonhy"]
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

const saleRows = () =>
  Array.from({ length: 251 }, (_, index) => ({
    category: { name: "coal" },
    compositeId: String(index + 1000),
    price: 200,
    discount: index === 250 ? 90 : 10,
    numberOf: 1
  }));

test("a new publication between price pages invalidates the range even if the count is unchanged", async () => {
  const rows = saleRows();
  const { getCategoryPriceRange, priceReads, tagsOf } = setUp(
    [],
    [],
    rows,
    (catalog, page) => {
      if (page === 2) {
        rows[0].price = 400;
        rows[250].price = 100;
        catalog.publish();
      }
    }
  );
  await tagsOf(async () => {
    assert.equal(await getCategoryPriceRange("coal"), null);
  });
  assert.deepEqual(
    priceReads.map(({ page }) => page),
    [1, 2]
  );
});

test("all price pages share a catalog revision and a single cached range", async () => {
  const rows = saleRows();
  const { getCategoryPriceRange, priceReads, tagsOf } = setUp([], [], rows);
  const read = async () => {
    const range = await getCategoryPriceRange("coal");
    assert.deepEqual(range, { min: 20, max: 180 });
  };
  assert.deepEqual(await tagsOf(read), named("coal"));
  assert.deepEqual(await tagsOf(read), named("coal"));
  const revision = priceReads[0].revision;
  assert.ok(revision);
  assert.deepEqual(priceReads, [
    { page: 1, revision },
    { page: 2, revision }
  ]);
});

test("a city selection is refreshed with the products it shows and with stock moves inside its own section", async () => {
  const row = (odId) => ({
    id: String(odId),
    attributes: { ...card(`${odId}-x`).attributes, odId }
  });
  const tagsOfSelection = (world, section) =>
    world.tagsOf(() =>
      world.getLandingSelection("uk", world.catalogLandingOf(section, "kyiv"))
    );
  const { LANDING_SELECTIONS } = setUp();
  const picksOf = (section) =>
    LANDING_SELECTIONS[section].kyiv.products.map(({ id }) => id);
  const numbers = (ids) => ids.map((id) => `catalog:n:${id}`).sort();
  const picks = picksOf("hookah");
  const filled = ["catalog:lists", ...numbers(picks), "catalog:s:hookah"];

  assert.deepEqual(
    await tagsOfSelection(setUp(picks.map(row), [row(7001)]), "hookah"),
    [...picks.map((id) => `catalog:c:${id}-x`).sort(), ...filled]
  );
  assert.deepEqual(
    await tagsOfSelection(setUp([row(picks[0])], [row(7001)]), "hookah"),
    ["catalog:c:7001-x", `catalog:c:${picks[0]}-x`, ...filled]
  );
  assert.deepEqual(
    await tagsOfSelection(setUp([row(picks[0])], [row(7001)]), "swipe"),
    [
      "catalog:c:7001-x",
      "catalog:lists",
      ...numbers(picksOf("swipe")),
      "catalog:s:tobacco:b:swipe"
    ]
  );
  const coal = picksOf("coal");
  assert.deepEqual(await tagsOfSelection(setUp([row(coal[0])]), "coal"), [
    `catalog:c:${coal[0]}-x`,
    "catalog:lists",
    "catalog:lists:fixed",
    ...numbers(coal)
  ]);
});
