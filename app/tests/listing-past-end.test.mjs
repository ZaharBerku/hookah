import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

const PLAIN = "PLAIN_QUERY";
const schemaStub = {
  GET_PRODUCTS_QUERY: PLAIN,
  GET_PRODUCTS_RANGE_QUERY: "RANGE_QUERY",
  GET_PRODUCTS_ORDER_QUERY: "ORDER_QUERY",
  PRODUCTS_ORDER_LIMIT: 250
};

const card = (i) => ({
  id: `${i}-item`,
  attributes: {
    name: `Item ${i}`,
    compositeId: `${i}-item`,
    category: { data: { attributes: { name: "coal" } } },
    brand: { data: { attributes: { name: "a", slug: "a" } } }
  }
});

// Strapi pages by the size it is asked for.
const plainStrapi =
  (total) =>
  async (query, { page = 1, pageSize }) => {
    assert.equal(query, PLAIN);
    const count = Math.max(
      0,
      Math.min(pageSize, total - (page - 1) * pageSize)
    );
    return {
      products: {
        data: Array.from({ length: count }, (_, i) =>
          card((page - 1) * pageSize + i)
        ),
        meta: {
          pagination: {
            page,
            pageSize,
            pageCount: Math.ceil(total / pageSize),
            total
          }
        }
      }
    };
  };

const loadList = (total, calls = []) => {
  const strapi = plainStrapi(total);
  const load = createLoader({
    "@/query/schema": schemaStub,
    "@/lib/server": {
      cachedQuery: async ({ query, variables, fresh }) => {
        calls.push({ page: variables.page, fresh });
        return { data: await strapi(query, variables) };
      }
    }
  });
  return {
    ...load(resolve(src, "lib/productList.ts")),
    ...load(resolve(src, "lib/listingRobots.ts"))
  };
};

const route = { locale: "ru", category: "coal" };

test("filtered, repeated and single-page overruns are not found", async () => {
  for (const [total, searchParams] of [
    [100, { "brand.slug": "crown", page: "4" }],
    [100, { page: ["2", "4"], utm_source: "test" }],
    [37, { page: "2" }],
    [0, { page: "2" }],
    [162, { page: "5" }],
    [162, { page: "9999" }]
  ]) {
    const calls = [];
    const { getInitialProductList } = loadList(total, calls);
    await assert.rejects(
      getInitialProductList({ ...route, searchParams }),
      isNotFound,
      JSON.stringify(searchParams)
    );
    const page = Number([searchParams.page].flat().at(-1));
    assert.deepEqual(calls, [
      { page, fresh: false },
      { page, fresh: true }
    ]);
  }
});

test("later pages wait for bounds beyond the browser fallback deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const searchParams of [
    { page: ["1", "4"], utm_source: "test" },
    { page: "4", "price.between": "10,100" },
    { page: "4", sort: "cheap" }
  ]) {
    const gate = Promise.withResolvers();
    const { getInitialProductList } = createLoader({
      "@/query/schema": schemaStub,
      "@/lib/server": {
        cachedQuery: async ({ query, variables }) => {
          await gate.promise;
          if (query === PLAIN) {
            return { data: await plainStrapi(48)(query, variables) };
          }
          return {
            data: {
              products: { data: [], meta: { pagination: { total: 48 } } },
              counted: { meta: { pagination: { total: 0 } } }
            }
          };
        }
      }
    })(resolve(src, "lib/productList.ts"));
    const pending = getInitialProductList({ ...route, searchParams });
    t.mock.timers.tick(3600);
    gate.resolve();
    await assert.rejects(pending, isNotFound, JSON.stringify(searchParams));
  }
});

test("later pages with extra parameters propagate a failed read", async () => {
  const { getInitialProductList } = createLoader({
    "@/lib/server": {
      cachedQuery: async () => {
        throw new Error("CMS unavailable");
      }
    }
  })(resolve(src, "lib/productList.ts"));
  for (const searchParams of [
    { page: "2", utm_source: "test" },
    { page: "2", sort: "cheap" },
    { page: "2", "price.between": "10,100" }
  ]) {
    await assert.rejects(
      getInitialProductList({ ...route, searchParams }),
      /CMS unavailable/
    );
  }
});

test("an oversized positive page never requests the first page or reaches Strapi", async () => {
  const calls = [];
  const { getInitialProductList, getListingSnapshot } = loadList(37, calls);
  for (const page of ["10000", "9".repeat(500), ["1", "10000"]]) {
    for (const searchParams of [{ page }, { page, sort: "cheap" }]) {
      const input = { ...route, searchParams };
      await assert.rejects(getInitialProductList(input), isNotFound);
      assert.deepEqual(await getListingSnapshot(input), {
        list: null,
        robots: undefined
      });
    }
  }
  assert.deepEqual(calls, []);
});

test("the last page, a page in range and the first page render", async () => {
  for (const [searchParams, total, page, count] of [
    [{ page: "3" }, 100, 3, 4],
    [{ page: ["10000", "2"] }, 100, 2, 48],
    [{ page: "1" }, 37, 1, 37],
    [{ page: "1" }, 0, 1, 0],
    [{}, 0, 1, 0],
    [{ page: "abc" }, 37, 1, 37],
    [{ page: "0" }, 37, 1, 37],
    [{ page: "-1" }, 37, 1, 37],
    [{ page: "02" }, 37, 1, 37],
    [{ page: ["3", ""] }, 37, 1, 37]
  ]) {
    const { getInitialProductList } = loadList(total);
    const list = await getInitialProductList({ ...route, searchParams });
    assert.equal(list.pagination.page, page, JSON.stringify(searchParams));
    assert.equal(list.products.length, count, JSON.stringify(searchParams));
  }
});

test("metadata of a page past the end leaves the answer to the page", async () => {
  const { getListingSnapshot } = loadList(37);
  assert.deepEqual(
    await getListingSnapshot({ ...route, searchParams: { page: "2" } }),
    { list: null, robots: undefined }
  );
});

test("a stale page count cannot hide a newly published page", async () => {
  const input = { ...route, searchParams: { page: "2" } };
  const { getInitialProductList } = createLoader({
    "@/query/schema": schemaStub,
    "@/lib/server": {
      cachedQuery: async ({ query, variables, fresh }) => ({
        data: await plainStrapi(fresh ? 49 : 48)(query, variables),
        stale: !fresh
      })
    }
  })(resolve(src, "lib/productList.ts"));
  const list = await getInitialProductList(input);
  assert.equal(list.pagination.page, 2);
  assert.equal(list.products.length, 1);
});

test("unverified counts and unavailable reads cannot cause a not-found response", async () => {
  const input = { ...route, searchParams: { page: "2" } };
  for (const cachedQuery of [
    async () => {
      throw new Error("CMS unavailable");
    },
    async ({ query, variables }) => ({
      data: await plainStrapi(48)(query, variables),
      stale: true
    }),
    async () => ({
      data: {
        products: { data: [], meta: { pagination: { pageCount: null } } }
      }
    })
  ]) {
    const { getInitialProductList } = createLoader({
      "@/query/schema": schemaStub,
      "@/lib/server": { cachedQuery }
    })(resolve(src, "lib/productList.ts"));
    await assert.rejects(
      getInitialProductList(input),
      (error) => !isNotFound(error) && !error.digest
    );
    assert.equal(
      await getInitialProductList({ ...input, timeoutMs: 100 }),
      null
    );
  }
});
