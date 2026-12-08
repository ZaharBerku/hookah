import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { staticGenerationAsyncStorage } = appRequire(
  "next/dist/client/components/static-generation-async-storage.external"
);

const GLASS = {
  field: "currentProduct.bong.material",
  operator: "eq",
  value: "glass"
};
const LANDING = { category: "bong", type: "bonhy", landing: GLASS };

const totalsAnswer = (counts = {}) =>
  Object.fromEntries(
    [
      ...Array.from({ length: 7 }, (_, index) => `t${index}`),
      ...Array.from({ length: 10 }, (_, index) => `l${index}`)
    ].map((alias) => [
      alias,
      { meta: { pagination: { total: counts[alias] ?? 0 } } }
    ])
  );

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
    BongTotals: () => totalsAnswer(),
    GetFilterQuery: () => filterAnswer(),
    GetProductsQuery: () => listAnswer([])
  };
  globalThis.fetch = withCatalogState(catalog, async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.operationName);
    const next = answers[body.operationName](body.variables);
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
    staticGenerationAsyncStorage.run(
      {
        incrementalCache,
        urlPathname: "/uk/bong",
        isStaticGeneration: false,
        nextFetchId: 1
      },
      callback
    );
  return {
    ...load(join(src, "lib/bongTotals.ts")),
    ...load(join(src, "lib/listingFilter.ts")),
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

test("bong totals and a missing filter record are kept in the data cache", async () => {
  const {
    loadBongTotals,
    listingFilterMissing,
    calls,
    incrementalCache,
    render
  } = setUp();
  const read = () =>
    render(() =>
      Promise.all([
        loadBongTotals("uk"),
        listingFilterMissing({
          locale: "uk",
          page: "/bong/bonhy",
          type: "bonhy"
        })
      ])
    );
  const [totals, missing] = await read();
  assert.equal(totals.types.bonhy, 0);
  assert.equal(missing, true);
  await settle();
  assert.deepEqual(storedOperations(incrementalCache).sort(), [
    "BongTotals",
    "GetFilterQuery"
  ]);
  await read();
  assert.deepEqual(calls.sort(), ["BongTotals", "GetFilterQuery"]);
});

test("a catalog refresh replaces the bong totals, landing list and filter record answers", async () => {
  const {
    loadBongTotals,
    listingFilterMissing,
    getInitialProductList,
    answers,
    calls,
    render,
    publish
  } = setUp();
  let version = 0;
  const answerVersion = () => {
    answers.BongTotals = () => totalsAnswer({ t0: version, l0: version % 2 });
    answers.GetFilterQuery = () =>
      filterAnswer(version % 2 ? [{ generalName: "price" }] : undefined);
    answers.GetProductsQuery = () => listAnswer([bong(`${version}-bong`)]);
  };
  const read = async () => {
    const [totals, missing, list] = await render(() =>
      Promise.all([
        loadBongTotals("uk"),
        listingFilterMissing({
          locale: "uk",
          page: "/bong/bonhy",
          type: "bonhy"
        }),
        getInitialProductList({ locale: "uk", searchParams: {}, ...LANDING })
      ])
    );
    return [
      totals.types.bonhy,
      totals.landings["bonhy/sklyani"],
      missing,
      list.products[0].attributes.compositeId
    ];
  };
  const expected = (v) => [v, v % 2, v % 2 === 0, `${v}-bong`];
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
    assert.equal(calls.length, total + 3, label);
  }
});

test("a Strapi without the bong fields still yields empty totals and an empty landing through the catalog reader", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const {
    loadBongTotals,
    getInitialProductList,
    answers,
    incrementalCache,
    render
  } = setUp();
  answers.BongTotals = () => REJECTED;
  answers.GetProductsQuery = () => REJECTED;

  const totals = await render(() => loadBongTotals("ru"));
  assert.equal(totals.types.bonhy, 0);
  assert.equal(totals.landings["bonhy/sklyani"], 0);
  const list = await render(() =>
    getInitialProductList({ locale: "ru", searchParams: {}, ...LANDING })
  );
  assert.deepEqual(list.products, []);
  assert.equal(list.pagination.total, 0);
  await settle();
  assert.equal(dataKeys(incrementalCache).length, 0);
  assert.equal(warn.mock.callCount(), 2);
  for (const [message] of warn.mock.calls.map(({ arguments: args }) => args)) {
    assert.match(message, /status 400, code GRAPHQL_VALIDATION_FAILED/);
  }
});

test("other Strapi failures still fail bong reads through the catalog reader", async (t) => {
  t.mock.method(console, "error", () => {});
  const { loadBongTotals, getInitialProductList, answers, render } = setUp();
  answers.BongTotals = () => ({
    status: 500,
    body: { errors: [{ extensions: { code: "INTERNAL_SERVER_ERROR" } }] }
  });
  answers.GetProductsQuery = () => new TypeError("fetch failed");
  await assert.rejects(render(() => loadBongTotals("uk")));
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
