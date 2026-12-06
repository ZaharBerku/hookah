import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { buildListFilters, listKey } = createLoader({})(
  resolve(src, "utils/catalog/filters.ts")
);

const PAGINATION = { page: 1, pageCount: 3, pageSize: 24, total: 60 };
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
  const { getInitialProductList } = createLoader({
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
  })(resolve(src, "lib/productList.ts"));
  return { calls, getInitialProductList };
};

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
  assert.deepEqual(calls[0].variables, { locale: "uk", filters, page: 1 });
  assert.equal(calls[0].projection, true);
});

test("only a list filtered by the URL is a bounded projection", async () => {
  const { calls, getInitialProductList } = setUp(async () => answer);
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
  assert.deepEqual(calls[0].variables.filters.likes, [2]);
  assert.equal("slug" in calls[0].variables.filters, false);
});

test("a slow query gives no initial list and is not aborted, so it can still fill the cache", async () => {
  const slow = setUp(
    () => new Promise((done) => setTimeout(() => done(answer), 50))
  );
  assert.equal(
    await slow.getInitialProductList({ locale: "uk", timeoutMs: 5 }),
    null
  );
  assert.deepEqual(Object.keys(slow.calls[0]).sort(), [
    "projection",
    "query",
    "variables"
  ]);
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

test("a failed, slow or malformed answer gives no initial list", async () => {
  const failing = setUp(async () => {
    throw new Error("strapi down");
  });
  assert.equal(await failing.getInitialProductList({ locale: "uk" }), null);

  const slow = setUp(
    () => new Promise((done) => setTimeout(() => done(answer), 200))
  );
  assert.equal(
    await slow.getInitialProductList({ locale: "uk", timeoutMs: 20 }),
    null
  );

  const malformed = setUp(async () => ({ data: {} }));
  assert.equal(await malformed.getInitialProductList({ locale: "uk" }), null);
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
