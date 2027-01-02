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
const { fetchProductPage, leadsCheapest, listSplit } = createLoader({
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
    pageSize: 24,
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
    filters: {},
    pageSize: 48
  });
  assert.deepEqual(calls, [
    {
      query: DEFAULT,
      variables: { locale: "uk", filters: {}, page: 1, pageSize: 48 }
    }
  ]);
});

const card = (id) => ({ attributes: { compositeId: id } });

const cheapestLedRun = (calls, total) => async (query, variables) => {
  calls.push({ query, variables });
  if (variables.limit === 1) {
    return {
      products: { data: [card("cheap")], meta: { pagination: { total: 1 } } },
      counted: { meta: { pagination: { total } } }
    };
  }
  const ids = Array.from(
    { length: variables.limit },
    (_, index) => `p${variables.start + index}`
  );
  return {
    products: { data: ids.map(card), meta: { pagination: {} } },
    counted: { meta: { pagination: {} } }
  };
};

test("bongs in the default order lead with the cheapest in-stock product", async () => {
  assert.equal(leadsCheapest("bong"), true);
  assert.equal(leadsCheapest("bong", "cheap"), false);
  assert.equal(leadsCheapest("coal"), false);
  assert.equal(leadsCheapest(undefined), false);

  const calls = [];
  const first = await fetchProductPage({
    run: cheapestLedRun(calls, 101),
    locale: "uk",
    filters: { category: { name: { eq: "bong" } } },
    pageSize: 48,
    leadCheapest: true
  });
  assert.equal(calls[0].query, RANGE);
  assert.deepEqual(calls[0].variables.sort, ["price:asc", "createdAt:desc"]);
  assert.deepEqual(calls[0].variables.filters.and[1], { numberOf: { gt: 0 } });
  assert.deepEqual(calls[1].variables.filters.and[1], {
    not: { compositeId: { eq: "cheap" } }
  });
  assert.equal(calls[1].variables.sort, undefined);
  assert.equal(first.products.length, 48);
  assert.equal(first.products[0].attributes.compositeId, "cheap");
  assert.equal(first.products[1].attributes.compositeId, "p0");
  assert.deepEqual(first.pagination, {
    page: 1,
    pageSize: 48,
    pageCount: 3,
    total: 101
  });

  const second = await fetchProductPage({
    run: cheapestLedRun([], 101),
    locale: "uk",
    filters: {},
    page: 2,
    pageSize: 48,
    leadCheapest: true
  });
  assert.equal(second.products[0].attributes.compositeId, "p47");
  assert.equal(second.products.length, 48);
});

test("a listing with nothing in stock keeps the default order", async () => {
  const calls = [];
  await fetchProductPage({
    run: async (query, variables) => {
      calls.push({ query, variables });
      return query === RANGE
        ? emptyRange
        : { products: { data: [], meta: { pagination: {} } } };
    },
    locale: "uk",
    filters: {},
    pageSize: 48,
    leadCheapest: true
  });
  assert.deepEqual(
    calls.map(({ query }) => query),
    [RANGE, DEFAULT]
  );
});

test("a cheapest lead bounds the last page before reading the remaining range", async () => {
  for (const [total, page] of [
    [48, 2],
    [49, 3],
    [49, 999]
  ]) {
    const calls = [];
    const result = await fetchProductPage({
      run: cheapestLedRun(calls, total),
      locale: "ru",
      filters: {},
      page,
      pageSize: 48,
      leadCheapest: true
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(result.products, []);
    assert.deepEqual(result.pagination, {
      page,
      pageSize: 48,
      pageCount: total === 48 ? 1 : 2,
      total
    });
  }
});

test("invalid raw range totals cannot establish pagination bounds", async () => {
  const page = { locale: "uk", filters: {}, page: 2, pageSize: 48 };
  for (const total of [null, -1, 2.5, "49"]) {
    await assert.rejects(
      fetchProductPage({
        ...page,
        leadCheapest: true,
        run: cheapestLedRun([], total)
      }),
      /incomplete product listing/
    );
    for (const mixBrands of [false, true]) {
      for (const key of ["products", "counted"]) {
        const data = structuredClone(emptyRange);
        data[key].meta.pagination.total = total;
        await assert.rejects(
          fetchProductPage({
            ...page,
            split: listSplit("hookah"),
            mixBrands,
            run: async () => data
          }),
          /incomplete product listing/
        );
      }
    }
  }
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
  const rangeVariables = { locale: "uk", start: 0, limit: 48 };

  assert.equal(
    isAllowedGraphqlRequest(products, {
      locale: "uk",
      pageSize: 48,
      sort: ["price:asc", "createdAt:desc"]
    }),
    true
  );
  assert.equal(
    isAllowedGraphqlRequest(products, {
      locale: "uk",
      pageSize: 48,
      sort: ["numberOf:asc"]
    }),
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
