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

const GLASS = {
  field: "currentProduct.bong.material",
  operator: "eq",
  value: "glass"
};
const LANDING = { category: "bong", type: "bonhy", landing: GLASS };

const bong = (compositeId) => ({
  id: compositeId,
  attributes: {
    compositeId,
    category: { data: { attributes: { name: "bong" } } },
    brand: { data: { attributes: { slug: "storm-hookah" } } }
  }
});

const listAnswer = (rows) => ({
  products: {
    data: rows,
    meta: {
      pagination: {
        page: 1,
        pageSize: 24,
        pageCount: rows.length ? 1 : 0,
        total: rows.length
      }
    }
  }
});

const filterAnswer = (filter) => ({
  filters: { data: filter ? [{ attributes: { filter } }] : [] },
  brands: { data: [] }
});

// The answer a Strapi without the bong fields gives to a query that names them.
const REJECTED = {
  status: 400,
  body: {
    errors: [
      {
        message:
          'Field "bong" is not defined by type "ComponentProductsCurrentProductFiltersInput".',
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
      }
    ]
  }
};

const setUp = () => {
  const incrementalCache = createIncrementalCache();
  const catalog = createCatalogState();
  const calls = [];
  const answers = {
    GetFilterQuery: () => filterAnswer(),
    GetProductsQuery: () => listAnswer([]),
    GetProductsRange: () => ({
      ...listAnswer([]),
      counted: listAnswer([]).products
    })
  };
  globalThis.fetch = withCatalogState(catalog, async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.operationName);
    const next = await answers[body.operationName](body.variables);
    if (next instanceof Error) throw next;
    const { status = 200, body: payload = { data: next } } =
      next?.status !== undefined ? next : {};
    return Response.json(payload, { status });
  });
  const load = createLoader({
    "@/utils/helpers": { getLocale: ({ locale }) => locale ?? "uk" }
  });
  const state = load(join(src, "lib/catalogState.ts"));
  const render = (callback) =>
    runInRender(
      {
        incrementalCache,
        urlPathname: "/uk/bong",
        isStaticGeneration: false,
        nextFetchId: 1
      },
      callback
    );
  const { listingFilter } = load(join(src, "lib/listingFilter.ts"));
  return {
    listingFilter: (read) => listingFilter({ category: "bong", ...read }),
    listingFilterMissing: async (read) =>
      (await listingFilter({ category: "bong", ...read })).filterMissing,
    ...load(join(src, "lib/productList.ts")),
    answers,
    calls,
    incrementalCache,
    render,
    publish: (change = { all: true }) => {
      catalog.publish(change);
      state.resetCatalogStateForTests();
    }
  };
};

const dataKeys = (incrementalCache) =>
  [...incrementalCache.entries.keys()]
    .map((key) => JSON.parse(key))
    .filter((key) => key[0] === "catalog-v4");

const storedOperations = (incrementalCache) =>
  dataKeys(incrementalCache).map((key) => /query (\w+)/.exec(key.at(-2))?.[1]);

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("a missing filter record is kept in the data cache", async () => {
  const { listingFilterMissing, calls, incrementalCache, render } = setUp();
  const read = () =>
    render(() =>
      listingFilterMissing({
        locale: "uk",
        page: "/bong/bonhy",
        type: "bonhy"
      })
    );
  assert.equal(await read(), true);
  await settle();
  assert.deepEqual(storedOperations(incrementalCache), ["GetFilterQuery"]);
  await read();
  assert.deepEqual(calls, ["GetFilterQuery"]);
});

test("a filter answer that arrives after the cap is kept for the next render", async (t) => {
  t.mock.method(console, "error", () => {});
  const { listingFilter, CLIENT_LIST_TIMEOUT_MS, answers, calls, render } =
    setUp();
  const PRICE = [{ generalName: "price" }];
  let answer;
  answers.GetFilterQuery = () =>
    new Promise((done) => {
      answer = () => done(filterAnswer(PRICE));
    });
  const flush = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  const read = () =>
    render(() =>
      listingFilter({ locale: "uk", page: "/bong/bonhy", type: "bonhy" })
    );
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let first;
  read().then((value) => (first = value));
  await flush();
  assert.deepEqual(calls, ["GetFilterQuery"]);
  t.mock.timers.tick(CLIENT_LIST_TIMEOUT_MS);
  await flush();
  assert.deepEqual(first, { filterMissing: false, initialFilter: null });
  answer();
  await flush();
  t.mock.timers.reset();
  assert.deepEqual(await read(), {
    filterMissing: false,
    initialFilter: { filter: PRICE, brands: [] }
  });
  assert.deepEqual(calls, ["GetFilterQuery"]);
});

test("a catalog refresh replaces the landing list and filter record answers", async () => {
  const {
    listingFilterMissing,
    getInitialProductList,
    answers,
    calls,
    render,
    publish
  } = setUp();
  let version = 0;
  const answerVersion = () => {
    answers.GetFilterQuery = () =>
      filterAnswer(version % 2 ? [{ generalName: "price" }] : undefined);
    answers.GetProductsQuery = () => listAnswer([bong(`${version}-bong`)]);
    answers.GetProductsRange = ({ limit }) => {
      const rows = limit === 1 ? [bong(`${version}-bong`)] : [];
      return { ...listAnswer(rows), counted: listAnswer(rows).products };
    };
  };
  const read = async () => {
    const [missing, list] = await render(() =>
      Promise.all([
        listingFilterMissing({
          locale: "uk",
          page: "/bong/bonhy",
          type: "bonhy"
        }),
        getInitialProductList({ locale: "uk", searchParams: {}, ...LANDING })
      ])
    );
    return [missing, list.products[0].attributes.compositeId];
  };
  const expected = (v) => [v % 2 === 0, `${v}-bong`];
  answerVersion();
  assert.deepEqual(await read(), expected(0));
  await settle();

  for (const change of [
    { all: true },
    { products: [{ odId: 9, compositeId: "9-other" }] }
  ]) {
    const label = JSON.stringify(change);
    const total = calls.length;
    assert.deepEqual(await read(), expected(version), label);
    assert.equal(calls.length, total, label);
    version += 1;
    answerVersion();
    publish(change);
    // A dynamic request gets the last answer while the new one loads.
    await read();
    await settle();
    assert.deepEqual(await read(), expected(version), label);
    // Filter record, cheapest-bong lead and the rest of the page reload; the rest
    // is read once more because the new lead changes its filter.
    assert.equal(calls.length, total + 4, label);
  }
});

test("a Strapi without the bong fields still yields an empty landing through the catalog reader", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { getInitialProductList, answers, incrementalCache, render } = setUp();
  answers.GetProductsQuery = () => REJECTED;

  const list = await render(() =>
    getInitialProductList({ locale: "ru", searchParams: {}, ...LANDING })
  );
  assert.deepEqual(list.products, []);
  assert.equal(list.pagination.total, 0);
  await settle();
  assert.equal(dataKeys(incrementalCache).length, 0);
  assert.equal(warn.mock.callCount(), 1);
  for (const [message] of warn.mock.calls.map(({ arguments: args }) => args)) {
    assert.match(message, /status 400, code GRAPHQL_VALIDATION_FAILED/);
  }
});

test("other Strapi failures still fail bong reads through the catalog reader", async (t) => {
  t.mock.method(console, "error", () => {});
  const { getInitialProductList, answers, render } = setUp();
  answers.GetProductsQuery = () => new TypeError("fetch failed");
  await assert.rejects(
    render(() =>
      getInitialProductList({
        locale: "uk",
        searchParams: {},
        timeoutMs: undefined,
        ...LANDING
      })
    )
  );
});
