import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { buildListFilters, listKey } = createLoader({})(
  resolve(src, "utils/catalog/filters.ts")
);

const PAGINATION = { page: 1, pageCount: 2, pageSize: 48, total: 60 };
const relation = (attributes) => ({ data: { attributes } });
const product = (id, overrides = {}) => ({
  id,
  attributes: {
    category: relation({ name: "tobacco" }),
    brand: relation({ slug: "molfar" }),
    previewImage: relation({ url: "/image.webp" }),
    ...overrides
  }
});
const PRODUCTS = [product("1"), product("2")];
const answer = {
  data: { products: { data: PRODUCTS, meta: { pagination: PAGINATION } } }
};

const setUp = (query) => {
  const calls = [];
  const load = createLoader({
    "@/lib/server": {
      cachedQuery: (options) => {
        calls.push(options);
        return query(options);
      }
    },
    "@/query/schema": { GET_PRODUCTS_QUERY: "DEFAULT_QUERY" },
    "@/utils/helpers": {
      getLocale: ({ locale }) => (["uk", "ru"].includes(locale) ? locale : "uk")
    }
  });
  const { getInitialProductList } = load(resolve(src, "lib/productList.ts"));
  const { getListingRobots, getListingSnapshot } = load(
    resolve(src, "lib/listingRobots.ts")
  );
  return { calls, getInitialProductList, getListingRobots, getListingSnapshot };
};

test("a snapshot reads the canonical slice once and keeps the route filters", async () => {
  const route = { locale: "uk", category: "tobacco", brandSlug: "molfar" };
  for (const [searchParams, page] of [
    [{ page: "2" }, 2],
    [{ page: "2", sort: "cheap" }, 1],
    [{ page: "2", "price.between": "100,500" }, 1]
  ]) {
    const { calls, getListingSnapshot } = setUp(async () => answer);
    const snapshot = await getListingSnapshot({ ...route, searchParams });
    assert.equal(snapshot.list.pagination.total, 60);
    assert.deepEqual(snapshot.list.products, PRODUCTS);
    assert.equal(snapshot.robots, undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].variables, {
      locale: "uk",
      filters: buildListFilters(route),
      page,
      pageSize: 48
    });
  }
});

test("a brand snapshot retains its accessory subtype", async () => {
  const { calls, getListingSnapshot } = setUp(async () => answer);
  await getListingSnapshot({
    locale: "uk",
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    brandSlug: "karma"
  });
  assert.deepEqual(calls[0].variables.filters.subtype, {
    slug: { eq: "hlyniani" }
  });
});

test("filtered bongs skip the snapshot read and keep noindex", async () => {
  const { calls, getListingSnapshot } = setUp(async () => answer);
  assert.deepEqual(
    await getListingSnapshot({
      locale: "uk",
      category: "bong",
      searchParams: { "price.between": "100,500" }
    }),
    { list: null, robots: { index: false, follow: true } }
  );
  assert.equal(calls.length, 0);
});

test("snapshots preserve empty lists and leave a page past the end to the page", async () => {
  const pagination = { ...PAGINATION, pageCount: 0, total: 0 };
  const { getListingSnapshot } = setUp(async () => ({
    data: { products: { data: [], meta: { pagination } } }
  }));
  const route = { locale: "uk", category: "tobacco" };
  const snapshot = await getListingSnapshot(route);
  assert.deepEqual(snapshot.list.products, []);
  assert.deepEqual(snapshot.list.pagination, pagination);
  assert.deepEqual(snapshot.robots, { index: false, follow: true });
  assert.deepEqual(
    await getListingSnapshot({ ...route, searchParams: { page: "2" } }),
    { list: null, robots: undefined }
  );
});

test("a snapshot shares the original sorted request deadline and skips an expired replay", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { calls, getInitialProductList, getListingSnapshot } = setUp(
    () => new Promise(() => {})
  );
  const input = {
    locale: "uk",
    category: "tobacco",
    searchParams: { sort: "cheap" }
  };
  const page = getInitialProductList(input);
  t.mock.timers.tick(2000);
  const metadata = getListingSnapshot(input);
  t.mock.timers.tick(1000);
  assert.equal(await page, null);
  assert.deepEqual(await metadata, { list: null, robots: undefined });
  assert.equal(calls.length, 2);
  assert.deepEqual(await getListingSnapshot(input), {
    list: null,
    robots: undefined
  });
  assert.equal(calls.length, 2);
});

test("the first page is fetched with route and URL filters and keyed by them", async () => {
  const { calls, getInitialProductList } = setUp(async () => answer);
  const filters = buildListFilters({
    category: "tobacco",
    brandSlug: "molfar",
    urlFilters: { price: { between: [100, 500] } }
  });
  const list = await getInitialProductList({
    locale: "uk",
    category: "tobacco",
    brandSlug: "molfar",
    searchParams: { "price.between": "100,500" }
  });
  assert.deepEqual(list, {
    key: listKey("uk", filters),
    products: PRODUCTS,
    pagination: PAGINATION
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, "DEFAULT_QUERY");
  assert.deepEqual(calls[0].variables, {
    locale: "uk",
    filters,
    page: 1,
    pageSize: 48
  });
  assert.equal(calls[0].projection, true);
});

test("a later page stops an outstanding confirmation at the original deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const first = Promise.withResolvers();
  let confirming;
  const { getInitialProductList } = setUp(async ({ fresh, signal }) => {
    if (!fresh) return first.promise;
    confirming = signal;
    return new Promise(() => {});
  });
  const result = assert.rejects(
    getInitialProductList({
      locale: "uk",
      category: "coal",
      searchParams: { page: "2" }
    }),
    /timed out/
  );
  t.mock.timers.tick(38_500);
  first.resolve({
    data: {
      products: { data: [], meta: { pagination: { pageCount: 1, total: 48 } } }
    },
    stale: true
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1500);
  await result;
  assert.equal(confirming?.aborted, true);
});

test("a later page and its short metadata read share one start time in either order", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  for (const metadataFirst of [true, false]) {
    const { calls, getInitialProductList, getListingSnapshot } = setUp(
      () => new Promise(() => {})
    );
    const input = {
      locale: "uk",
      category: "coal",
      searchParams: { page: "2", utm_source: "test" }
    };
    const page = () => getInitialProductList(input);
    const meta = () => getListingSnapshot(input);
    const first = metadataFirst ? meta() : page();
    t.mock.timers.tick(2000);
    const second = metadataFirst ? page() : meta();
    t.mock.timers.tick(1000);
    const missing = { list: null, robots: undefined };
    assert.deepEqual(await (metadataFirst ? first : second), missing);
    assert.deepEqual(await meta(), missing);
    assert.equal(calls.length, 2);
    const error = assert.rejects(metadataFirst ? second : first, /timed out/);
    t.mock.timers.tick(37_000);
    await error;
    assert.deepEqual(await meta(), missing);
    assert.equal(calls.length, 2);
  }
});

test("only a list filtered by the URL is a bounded projection", async () => {
  const { calls, getInitialProductList } = setUp(async () => ({
    data: { ...answer.data, counted: { meta: { pagination: { total: 0 } } } }
  }));
  await getInitialProductList({
    locale: "uk",
    category: "tobacco",
    brandSlug: "molfar",
    searchParams: { page: "2", sort: "cheap", unknown: "x" }
  });
  assert.equal(calls[0].projection, false);
});

test("a custom query and default filter are passed through", async () => {
  const { calls, getInitialProductList } = setUp(async () => answer);
  const defaultFilter = { numberOf: { gt: 0 } };
  const list = await getInitialProductList({
    locale: "ru",
    query: "TOP_QUERY",
    defaultFilter
  });
  assert.equal(calls[0].query, "TOP_QUERY");
  assert.equal(list.key, listKey("ru", buildListFilters({ defaultFilter })));
});

test("repeated search params use the last value and empty ones are skipped", async () => {
  const { calls, getInitialProductList } = setUp(async () => answer);
  await getInitialProductList({
    locale: "uk",
    searchParams: { likes: ["1", "2"], slug: undefined }
  });
  assert.deepEqual(calls[0].variables.filters.likes, 2);
  assert.equal("slug" in calls[0].variables.filters, false);
});

const { CACHED_LISTING_ROUTES } = createLoader({})(
  resolve(src, "lib/cachedListing.ts")
);
const functionManifest = new URL(
  "../.next/server/functions-config-manifest.json",
  import.meta.url
);

test(
  "built catalog and article pages have time for cold reads",
  {
    skip: !existsSync(functionManifest) && "no production build output"
  },
  () => {
    const { functions } = JSON.parse(readFileSync(functionManifest, "utf8"));
    for (const path of [
      "accessory",
      "accessory/[type]",
      "accessory/[type]/[brand]",
      "accessory/[type]/[brand]/[accessoryId]",
      "coal",
      "coal/[type]",
      "coal/[type]/[brand]",
      "coal/[type]/[brand]/[coalId]",
      "hookah",
      "hookah/[brand]",
      "hookah/[brand]/[hookahId]",
      "tobacco",
      "tobacco/[brand]",
      "tobacco/[brand]/[tobaccoId]",
      "bong",
      "bong/[type]",
      "bong/[type]/[brand]",
      "bong/[type]/[brand]/[bongId]",
      "pod",
      "pod/[type]",
      "pod/[type]/[brand]",
      ...[
        "sklyani",
        "akrylovi",
        "sylikonovi",
        "keramichni",
        "z-perkolyatorom",
        "vodnyky",
        "do-20-sm",
        "21-35-sm",
        "vid-36-sm",
        "derevyani"
      ].map((landing) => `bong/[type]/${landing}`),
      "new-products",
      "discount-products",
      "blog/[slug]",
      ...CACHED_LISTING_ROUTES.map((route) => `cached-listing/${route}`)
    ]) {
      assert.ok(functions[`/[locale]/${path}`]?.maxDuration >= 45, path);
    }
  }
);

test("clean catalog pages render their products after a slow first read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { getInitialProductList } = setUp(async ({ variables: { page } }) => {
    await new Promise((resolve) => setTimeout(resolve, 17_800));
    return {
      data: {
        products: {
          data: PRODUCTS,
          meta: { pagination: { ...PAGINATION, page } }
        }
      }
    };
  });
  for (const page of [1, 2]) {
    const pending = getInitialProductList({
      locale: "uk",
      category: "tobacco",
      brandSlug: "white-smok",
      searchParams: page === 1 ? {} : { page: String(page) }
    });
    t.mock.timers.tick(17_800);
    const list = await pending;
    assert.deepEqual(list?.products, PRODUCTS);
    assert.equal(list.pagination.page, page);
  }
});

test("a stalled canonical read fails before the storefront function expires", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { getInitialProductList } = setUp(() => new Promise(() => {}));
  const rejection = assert.rejects(
    getInitialProductList({ locale: "uk", category: "tobacco" }),
    /timed out/i
  );
  t.mock.timers.tick(44_999);
  await rejection;
});

test("error-page metadata shares the stalled page's deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { getInitialProductList, getListingRobots } = setUp(
    () => new Promise(() => {})
  );
  const input = {
    locale: "uk",
    category: "tobacco",
    brandSlug: "white-smok",
    searchParams: {}
  };
  const page = assert.rejects(getInitialProductList(input), /timed out/i);
  t.mock.timers.tick(17_800);
  const metadata = getListingRobots(input);
  t.mock.timers.tick(22_200);
  await page;
  const replay = getListingRobots(input);
  const pending = Symbol("still waiting");
  t.mock.timers.tick(4999);
  const result = await Promise.race([
    Promise.all([metadata, replay]),
    new Promise((resolve) => setImmediate(() => resolve(pending)))
  ]);
  assert.deepEqual(result, [undefined, undefined]);
});

test("a slow filtered or sorted listing can still load in the browser", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const searchParams of [
    { "price.between": "100,500" },
    { sort: "cheap" }
  ]) {
    const { getInitialProductList } = setUp(() => new Promise(() => {}));
    const list = getInitialProductList({
      locale: "uk",
      category: "tobacco",
      searchParams
    });
    t.mock.timers.tick(3000);
    assert.equal(await list, null);
  }
});

test("an explicit short timeout allows client fallback while the query fills the cache", async () => {
  const slow = setUp(
    () => new Promise((done) => setTimeout(() => done(answer), 50))
  );
  assert.equal(
    await slow.getInitialProductList({ locale: "uk", timeoutMs: 5 }),
    null
  );
  assert.equal("signal" in slow.calls[0], false);
});

test("products a card cannot render give no initial list", async () => {
  for (const broken of [
    product("3", { brand: null }),
    product("3", { category: null }),
    { id: "3" }
  ]) {
    const { getInitialProductList } = setUp(async () => ({
      data: {
        products: {
          data: [product("1"), broken],
          meta: { pagination: PAGINATION }
        }
      }
    }));
    assert.equal(await getInitialProductList({ locale: "uk" }), null);
  }
});

test("a product without a preview image still gives an initial list", async () => {
  const { getInitialProductList } = setUp(async () => ({
    data: {
      products: {
        data: [product("1"), product("3", { previewImage: null })],
        meta: { pagination: PAGINATION }
      }
    }
  }));
  const list = await getInitialProductList({ locale: "uk" });
  assert.equal(list.products.length, 2);
});

test("a canonical list propagates an unavailable or malformed response", async () => {
  const failing = setUp(async () => {
    throw new Error("strapi down");
  });
  await assert.rejects(
    failing.getInitialProductList({ locale: "uk" }),
    /strapi down/
  );
  assert.equal(
    await failing.getInitialProductList({ locale: "uk", timeoutMs: 20 }),
    null
  );

  const malformed = setUp(async () => ({ data: {} }));
  await assert.rejects(malformed.getInitialProductList({ locale: "uk" }));
  const missingPagination = setUp(async () => ({
    data: { products: { data: [], meta: {} } }
  }));
  await assert.rejects(
    missingPagination.getInitialProductList({ locale: "uk" }),
    /incomplete product listing/
  );
});

const renderList = (length, props = {}) => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const { ProductList } = createLoader({
    "../Card": {
      __esModule: true,
      default: ({
        card,
        imageLoading,
        initiallyLoaded,
        imageFetchPriority,
        showImage = true
      }) =>
        React.createElement("i", {
          "data-id": card.id,
          "data-loading": imageLoading ?? "default",
          "data-loaded": String(Boolean(initiallyLoaded)),
          "data-image": String(showImage),
          "data-priority": imageFetchPriority ?? "auto"
        })
    }
  })(resolve(src, "componets/organisms/ProductList/index.tsx"));
  const data = Array.from({ length }, (_, index) => ({
    id: String(index),
    attributes: { compositeId: `item-${index}` }
  }));
  const html = renderToStaticMarkup(
    React.createElement(ProductList, { data, ...props })
  );
  return [
    ...html.matchAll(
      /data-loading="(\w+)" data-loaded="(\w+)" data-image="(\w+)" data-priority="(\w+)"/g
    )
  ].map(
    ([, loading, loaded, image, priority]) =>
      `${loading}:${loaded}:${image}:${priority}`
  );
};

test("the server HTML of a listing carries only the first row's card images", () => {
  assert.deepEqual(renderList(6), [
    "eager:true:true:high",
    "eager:true:true:high",
    "default:false:false:auto",
    "default:false:false:auto",
    "default:false:false:auto",
    "default:false:false:auto"
  ]);
});

test("an article product list renders no high-priority or eager initial images", () => {
  assert.deepEqual(renderList(4, { prioritizeImages: false }), [
    "lazy:true:true:auto",
    "lazy:true:true:auto",
    "default:false:false:auto",
    "default:false:false:auto"
  ]);
});
