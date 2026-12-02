import { print } from "graphql";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const sort = createLoader({})(resolve(src, "utils/catalog/sort.ts"));
const { listKey } = createLoader({})(resolve(src, "utils/catalog/filters.ts"));

const RANGE = "RANGE_QUERY";
const DEFAULT = "DEFAULT_QUERY";
const { fetchProductPage, listSplit } = createLoader({
  "@/query/schema": {
    GET_PRODUCTS_QUERY: DEFAULT,
    GET_PRODUCTS_RANGE_QUERY: RANGE
  }
})(resolve(src, "utils/catalog/productPage.ts"));

const emptyRange = {
  products: { data: [], meta: { pagination: { total: 0 } } },
  counted: { meta: { pagination: { total: 0 } } }
};

test("unknown or missing sort values fall back to the recommended order", () => {
  assert.equal(sort.parseSort("cheap"), "cheap");
  assert.equal(sort.parseSort(["new", "popular"]), "popular");
  assert.equal(sort.parseSort("price:asc"), "recommended");
  assert.equal(sort.parseSort(undefined), "recommended");
  assert.equal(sort.parseSort("constructor"), "recommended");
});

test("only non-default options send their own order", () => {
  assert.equal(sort.sortOrder("recommended"), undefined);
  assert.deepEqual(sort.sortOrder("cheap"), ["price:asc", "createdAt:desc"]);
  assert.deepEqual(sort.sortOrder("expensive"), [
    "price:desc",
    "createdAt:desc"
  ]);
  assert.deepEqual(sort.sortOrder("new"), ["createdAt:desc"]);
  assert.deepEqual(sort.sortOrder("popular"), ["likes:desc", "createdAt:desc"]);
});

test("a sorted list keeps sold-out products in the tail, the default one does not split", () => {
  assert.equal(listSplit("tobacco"), undefined);
  assert.deepEqual(listSplit("tobacco", "cheap"), {
    or: [{ numberOf: { lte: 0 } }, { numberOf: { null: true } }]
  });
  assert.equal(listSplit("hookah", "cheap"), listSplit("hookah"));
});

test("the chosen order reaches every query of a split page", async () => {
  const calls = [];
  await fetchProductPage({
    run: async (query, variables) => {
      calls.push({ query, variables });
      return emptyRange;
    },
    locale: "uk",
    filters: {},
    split: listSplit("tobacco", "cheap"),
    sort: "cheap"
  });
  assert.ok(calls.length > 0);
  for (const { query, variables } of calls) {
    assert.equal(query, RANGE);
    assert.deepEqual(variables.sort, ["price:asc", "createdAt:desc"]);
  }
});

test("the default order sends no sort variable", async () => {
  const calls = [];
  await fetchProductPage({
    run: async (query, variables) => {
      calls.push({ query, variables });
      return { products: { data: [], meta: { pagination: {} } } };
    },
    locale: "uk",
    filters: {}
  });
  assert.deepEqual(calls, [
    { query: DEFAULT, variables: { locale: "uk", filters: {}, page: 1 } }
  ]);
});

test("the list key changes only for a non-default order", () => {
  assert.equal(listKey("uk", {}), listKey("uk", {}, "recommended"));
  assert.notEqual(listKey("uk", {}), listKey("uk", {}, "cheap"));
});

test("the server list is fetched in the order from the URL and keyed by it", async () => {
  const calls = [];
  const { getInitialProductList, canonicalListPage } = createLoader({
    "@/lib/server": {
      cachedQuery: async (options) => {
        calls.push(options);
        return { data: emptyRange };
      }
    },
    "@/query/schema": {
      GET_PRODUCTS_QUERY: DEFAULT,
      GET_PRODUCTS_RANGE_QUERY: RANGE
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  })(resolve(src, "lib/productList.ts"));

  const list = await getInitialProductList({
    locale: "uk",
    category: "tobacco",
    searchParams: { sort: "expensive" }
  });
  assert.ok(list.key.endsWith(',"expensive"]'));
  assert.deepEqual(calls[0].variables.sort, ["price:desc", "createdAt:desc"]);
  assert.equal(canonicalListPage({ sort: "expensive", page: "3" }), 1);
  assert.equal(canonicalListPage({ sort: "bogus", page: "3" }), 3);
});

test("the proxy accepts the known orders and rejects any other sort", () => {
  const { isAllowedGraphqlRequest } = load(
    resolve(src, "lib/graphqlAllowlist.ts")
  );
  const schema = load(resolve(src, "query/schema.ts"));
  const products = print(schema.GET_PRODUCTS_QUERY);
  const range = print(schema.GET_PRODUCTS_RANGE_QUERY);
  const rangeVariables = { locale: "uk", start: 0, limit: 24 };

  assert.equal(
    isAllowedGraphqlRequest(products, {
      locale: "uk",
      sort: ["price:asc", "createdAt:desc"]
    }),
    true
  );
  assert.equal(
    isAllowedGraphqlRequest(products, { locale: "uk", sort: ["numberOf:asc"] }),
    false
  );
  assert.equal(
    isAllowedGraphqlRequest(range, {
      ...rangeVariables,
      sort: ["likes:desc", "createdAt:desc"]
    }),
    true
  );
  assert.equal(
    isAllowedGraphqlRequest(range, { ...rangeVariables, sort: "price:asc" }),
    false
  );
});
