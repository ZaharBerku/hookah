import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createHookRunner } from "./support/hook-runner.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

const PLAIN = "PLAIN_QUERY";
const RANGE = "RANGE_QUERY";
const ORDER = "ORDER_QUERY";
const TOP = "TOP_QUERY";
const schemaStub = {
  GET_PRODUCTS_QUERY: PLAIN,
  GET_PRODUCTS_RANGE_QUERY: RANGE,
  GET_PRODUCTS_ORDER_QUERY: ORDER,
  GET_TOP_PRODUCTS_QUERY: TOP,
  PRODUCTS_ORDER_LIMIT: 250
};

const { PAGE_SIZE, listPageSize } = createLoader({
  "@/query/schema": schemaStub
})(resolve(src, "utils/catalog/productPage.ts"));

test("every listing shows 48 cards a page", () => {
  assert.equal(PAGE_SIZE, 48);
  for (const category of [
    "hookah",
    "coal",
    "accessory",
    "bong",
    "pod",
    "tobacco",
    undefined,
    null
  ]) {
    assert.equal(listPageSize(category), 48, String(category));
  }
});

const matches = (item, filter) => {
  if (!filter) return true;
  if (filter.and) return filter.and.every((part) => matches(item, part));
  if (filter.or) return filter.or.some((part) => matches(item, part));
  if (filter.not) return !matches(item, filter.not);
  if (filter.name?.startsWith)
    return item.name.startsWith(filter.name.startsWith);
  if (filter.compositeId?.in)
    return filter.compositeId.in.includes(item.compositeId);
  if (filter.compositeId?.eq) return item.compositeId === filter.compositeId.eq;
  if (filter.numberOf?.lte !== undefined)
    return item.stock !== null && item.stock <= filter.numberOf.lte;
  if (filter.numberOf?.gt !== undefined)
    return item.stock !== null && item.stock > filter.numberOf.gt;
  if (filter.numberOf?.null) return item.stock === null;
  return true;
};

const card = (category) => (item) => ({
  id: item.compositeId,
  attributes: {
    name: item.name,
    compositeId: item.compositeId,
    price: item.price,
    category: { data: { attributes: { name: category } } },
    brand: { data: { attributes: { name: item.brand, slug: item.brand } } }
  }
});

const catalogOf = (count, brands = ["a", "b", "c"]) =>
  Array.from({ length: count }, (_, i) => ({
    compositeId: `${i}-item`,
    name: `Item ${i}`,
    brand: brands[i % brands.length],
    price: 1000 - i,
    stock: 10
  }));

// Strapi answers a plain document with its own pagination, built from the page size it was asked for.
const fakeStrapi = (items, category) => {
  const calls = [];
  const toCard = card(category);
  const ordered = (variables) => {
    const list = items.filter((item) => matches(item, variables.filters));
    return variables.sort?.[0] === "price:asc"
      ? [...list].sort((a, b) => a.price - b.price)
      : list;
  };
  const run = async (query, variables) => {
    calls.push({ query, variables });
    const list = ordered(variables);
    if (query === RANGE || query === ORDER) {
      return {
        products: {
          data: list
            .slice(variables.start, variables.start + variables.limit)
            .map(toCard),
          meta: { pagination: { total: list.length } }
        },
        counted: {
          meta: {
            pagination: {
              total: items.filter((item) =>
                matches(item, variables.countFilters)
              ).length
            }
          }
        }
      };
    }
    const { page = 1, pageSize } = variables;
    return {
      products: {
        data: list.slice((page - 1) * pageSize, page * pageSize).map(toCard),
        meta: {
          pagination: {
            page,
            pageSize,
            pageCount: Math.ceil(list.length / pageSize),
            total: list.length
          }
        }
      }
    };
  };
  return { calls, run };
};

const serverList = async (items, input) => {
  const strapi = fakeStrapi(items, input.category ?? "coal");
  const { getInitialProductList } = createLoader({
    "@/query/schema": schemaStub,
    "@/lib/server": {
      cachedQuery: async ({ query, variables }) => ({
        data: await strapi.run(query, variables)
      })
    }
  })(resolve(src, "lib/productList.ts"));
  const list = await getInitialProductList({ locale: "uk", ...input });
  return { list, calls: strapi.calls };
};

const shapeOf = (calls) =>
  calls.map(({ query, variables }) =>
    query === PLAIN || query === TOP
      ? [query, variables.page, variables.pageSize]
      : [query, variables.start, variables.limit]
  );

test("a plain listing asks Strapi for 48 cards and counts pages of 48", async () => {
  const { list, calls } = await serverList(catalogOf(100), {
    category: "coal",
    searchParams: { page: "2" }
  });
  assert.deepEqual(shapeOf(calls), [[PLAIN, 2, 48]]);
  assert.equal(list.products.length, 48);
  assert.deepEqual(list.pagination, {
    page: 2,
    pageSize: 48,
    pageCount: 3,
    total: 100
  });
});

test("top, new and discounted products pass 48 to their own document", async () => {
  const { list, calls } = await serverList(catalogOf(60), {
    query: TOP,
    defaultFilter: { numberOf: { gt: 0 } }
  });
  assert.deepEqual(shapeOf(calls), [[TOP, 1, 48]]);
  assert.equal(list.pagination.pageCount, 2);
});

test("a sorted listing reads its head and tail in pages of 48", async () => {
  const items = catalogOf(100).map((item, i) => ({
    ...item,
    stock: i < 70 ? 10 : 0
  }));
  const second = await serverList(items, {
    category: "coal",
    searchParams: { sort: "cheap", page: "2" }
  });
  assert.deepEqual(shapeOf(second.calls), [
    [RANGE, 48, 48],
    [RANGE, 0, 26]
  ]);
  assert.equal(second.list.products.length, 48);
  assert.deepEqual(second.list.pagination, {
    page: 2,
    pageSize: 48,
    pageCount: 3,
    total: 100
  });
});

test("the hookah brand mix fills a page of 48 from the order list", async () => {
  const items = catalogOf(130, ["hornet", "totem", "storm", "yahya"]);
  const { list, calls } = await serverList(items, { category: "hookah" });
  const [order, cards] = calls;
  assert.equal(order.query, ORDER);
  assert.equal(cards.query, RANGE);
  assert.equal(cards.variables.limit, 48);
  assert.equal(cards.variables.filters.and[1].compositeId.in.length, 48);
  assert.equal(list.products.length, 48);
  assert.deepEqual(list.pagination, {
    page: 1,
    pageSize: 48,
    pageCount: 3,
    total: 130
  });
});

test("the hookah split path continues its tail after 48 cards", async () => {
  const items = [
    ...catalogOf(60),
    ...Array.from({ length: 40 }, (_, i) => ({
      compositeId: `${i}-shaft`,
      name: `Шахта ${i}`,
      brand: "karma",
      price: 100,
      stock: 10
    }))
  ];
  const { list, calls } = await serverList(items, {
    category: "hookah",
    brandSlug: "karma",
    searchParams: { page: "2" }
  });
  assert.deepEqual(shapeOf(calls), [
    [RANGE, 48, 48],
    [RANGE, 0, 36]
  ]);
  assert.equal(list.products.length, 48);
  assert.deepEqual(list.pagination, {
    page: 2,
    pageSize: 48,
    pageCount: 3,
    total: 100
  });
});

test("bongs lead with the cheapest card and fill the rest of a page of 48", async () => {
  const items = catalogOf(100);
  const first = await serverList(items, { category: "bong" });
  assert.deepEqual(shapeOf(first.calls), [
    [RANGE, 0, 1],
    [RANGE, 0, 47]
  ]);
  assert.equal(first.list.products.length, 48);
  assert.equal(first.list.products[0].attributes.compositeId, "99-item");
  assert.deepEqual(first.list.pagination, {
    page: 1,
    pageSize: 48,
    pageCount: 3,
    total: 100
  });
  const second = await serverList(items, {
    category: "bong",
    searchParams: { page: "2" }
  });
  assert.deepEqual(shapeOf(second.calls), [
    [RANGE, 0, 1],
    [RANGE, 47, 48]
  ]);
  assert.equal(second.list.products.length, 48);
});

test("a tobacco listing asks 48 cards on the plain, sorted and weight paths", async () => {
  const items = catalogOf(162);
  const plain = await serverList(items, {
    category: "tobacco",
    brandSlug: "swipe",
    searchParams: { page: "3" }
  });
  assert.deepEqual(shapeOf(plain.calls), [[PLAIN, 3, 48]]);
  assert.equal(plain.list.products.length, 48);
  assert.equal(plain.list.pagination.pageCount, 4);

  const sorted = await serverList(items, {
    category: "tobacco",
    searchParams: { sort: "cheap", page: "2" }
  });
  assert.deepEqual(shapeOf(sorted.calls), [[RANGE, 48, 48]]);
  assert.deepEqual(sorted.list.pagination, {
    page: 2,
    pageSize: 48,
    pageCount: 4,
    total: 162
  });

  const weighed = await serverList(items, {
    category: "tobacco",
    brandSlug: "swipe",
    searchParams: { "packWeight.in": "100", sort: "cheap", page: "2" }
  });
  assert.deepEqual(shapeOf(weighed.calls), [[RANGE, 48, 48]]);
  assert.match(
    JSON.stringify(weighed.calls[0].variables.filters),
    /"packWeight":\{"in":\[100\]\}/
  );
  assert.equal(weighed.list.pagination.pageSize, 48);
});

test("all six sections render the last page and reject the next page in both locales", async () => {
  const items = catalogOf(96);
  for (const locale of ["uk", "ru"]) {
    for (const category of [
      "hookah",
      "coal",
      "accessory",
      "bong",
      "tobacco",
      "pod"
    ]) {
      const input = { locale, category };
      const { list } = await serverList(items, {
        ...input,
        searchParams: { page: "2" }
      });
      assert.equal(list.pagination.page, 2, category);
      assert.equal(list.products.length, 48, category);
      await assert.rejects(
        serverList(items, { ...input, searchParams: { page: "3" } }),
        isNotFound,
        `${locale}/${category}`
      );
    }
  }
});

test("custom and sorted listings reject overruns of their own result set", async () => {
  for (const input of [
    { query: TOP, defaultFilter: { numberOf: { gt: 0 } } },
    { category: "hookah", brandSlug: "yahya" },
    { category: "bong" }
  ]) {
    await assert.rejects(
      serverList(catalogOf(60), {
        ...input,
        searchParams: { sort: "cheap", page: ["1", "3"] }
      }),
      isNotFound
    );
  }
});

const loadPage = (
  name,
  sort,
  calls,
  { react, page = () => 1, onCache } = {}
) => {
  const search = new URLSearchParams(sort ? { sort } : {});
  const ProductSection = () => null;
  const WrapperProductWithFilter = () => null;
  const load = createLoader({
    react: {
      ...appRequire("react"),
      useState: (initial) => [
        typeof initial === "function" ? initial() : initial,
        () => {}
      ],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (current) => ({ current }),
      useCallback: (fn) => fn,
      ...react
    },
    "@/componets/atoms": { Typography: () => null },
    "@/componets/molecules": {
      BrandSkeleton: () => null,
      DynamicLinkListList: () => null,
      ListingIntro: () => null,
      SiblingNav: () => null
    },
    "@/componets/organisms": {
      Cards: () => null,
      ProductSection,
      WrapperProductWithFilter
    },
    "react-hot-toast": { error: () => {} },
    "next-intl": { useLocale: () => "uk" },
    "next/navigation": { useSearchParams: () => search },
    "@/hooks": {
      useGetAllSearchParams: () => ({}),
      useProductListCache: (options) => {
        onCache?.(options);
        return {
          updateCache: () => {},
          invalidateCache: () => {},
          getCacheKey: () => ""
        };
      }
    },
    "@/hooks/useListPage": { useListPage: page },
    "@/hooks/usePageHref": { usePageHref: () => () => "" },
    "@/hooks/useRunQuery": {
      useRunQuery: () => async (_query, variables) => {
        calls.push(variables);
        return {
          products: {
            data: [],
            meta: {
              pagination: {
                page: variables.page,
                pageSize: variables.pageSize,
                pageCount: 4,
                total: 100
              }
            }
          },
          counted: { meta: { pagination: { total: 0 } } }
        };
      }
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  });
  const { listKey, buildListFilters } = load(
    resolve(src, "utils/catalog/filters.ts")
  );
  const pages = {
    ProductsPage: () =>
      load(resolve(src, "componets/pages/ProductsPage.tsx")).ProductsPage,
    BrandPage: () =>
      load(resolve(src, "componets/pages/BrandPage.tsx")).BrandPage
  };
  return {
    Page: pages[name](),
    WrapperProductWithFilter,
    keyOf: (scope) =>
      listKey("uk", buildListFilters(scope), sort ?? "recommended")
  };
};

const findWrapper = (tree, Wrapper) => {
  const queue = [tree];
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      queue.push(...node);
      continue;
    }
    if (node.type === Wrapper) return node;
    if (typeof node.type === "function" && node.type.name === "ProductList")
      queue.push(node.type(node.props));
    queue.push(node.props?.children);
  }
  return null;
};

for (const [name, category, brand] of [
  ["ProductsPage", "coal", undefined],
  ["ProductsPage", "tobacco", undefined],
  ["BrandPage", "coal", "yahya"],
  ["BrandPage", "tobacco", "swipe"]
]) {
  const size = 48;
  for (const sort of [undefined, "cheap"]) {
    test(`${name} of ${category} asks the next ${size} cards on show more${sort ? ", sorted" : ""}`, async () => {
      const search = sort ? `?sort=${sort}` : "";
      globalThis.window = { location: { search }, scrollY: 0 };
      try {
        const calls = [];
        const { Page, WrapperProductWithFilter, keyOf } = loadPage(
          name,
          sort,
          calls
        );
        const scope = { category, brandSlug: brand, urlFilters: {} };
        const tree = Page({
          label: "List",
          category,
          slugBrand: brand,
          list: null,
          loading: false,
          initialList: {
            key: keyOf(scope),
            products: [],
            pagination: { page: 1, pageSize: size, pageCount: 4, total: 100 }
          }
        });
        const wrapper = findWrapper(tree, WrapperProductWithFilter);
        assert.ok(wrapper, "the list wrapper renders");
        await wrapper.props.children.props.fetchPaginationProduct();
        await wrapper.props.fetchFilterProduct({});
        const [more, reload] = calls;
        if (sort) {
          assert.deepEqual([more.start, more.limit], [size, size]);
          assert.deepEqual([reload.start, reload.limit], [0, size]);
        } else {
          assert.deepEqual([more.page, more.pageSize], [2, size]);
          assert.deepEqual([reload.page, reload.pageSize], [1, size]);
        }
      } finally {
        delete globalThis.window;
      }
    });
  }
}

for (const [name, brand] of [
  ["ProductsPage", undefined],
  ["BrandPage", "yahya"]
]) {
  test(`${name} marks the page of the list it shows, whatever page it was rendered with`, async () => {
    globalThis.window = { location: { search: "?page=6" }, scrollY: 0 };
    try {
      const runner = createHookRunner();
      const rendered = { page: 6 };
      let list;
      const { Page, WrapperProductWithFilter, keyOf } = loadPage(
        name,
        undefined,
        [],
        {
          react: {
            useState: runner.react.useState,
            useRef: runner.react.useRef
          },
          page: () => rendered.page,
          onCache: (options) => (list = options)
        }
      );
      const props = {
        label: "List",
        category: "coal",
        slugBrand: brand,
        list: null,
        loading: false,
        initialList: {
          key: keyOf({ category: "coal", brandSlug: brand, urlFilters: {} }),
          products: [],
          pagination: { page: 6, pageSize: 48, pageCount: 12, total: 560 }
        }
      };
      const wrapper = () =>
        runner.render(() => findWrapper(Page(props), WrapperProductWithFilter))
          .props;
      const section = () => wrapper().children.props;
      assert.equal(section().currentPage, 6);

      globalThis.window.location.search = "";
      rendered.page = 1;
      assert.equal(
        section().currentPage,
        6,
        "a changed filter took the page out of the address, and the list shown is still the old one"
      );

      rendered.page = 6;
      await wrapper().fetchFilterProduct({});
      assert.equal(
        section().currentPage,
        1,
        "the new list came before the listing rendered the new address"
      );

      rendered.page = 1;
      await section().fetchPaginationProduct();
      assert.equal(section().paginationData.page, 2);
      assert.equal(
        section().currentPage,
        1,
        "a list that only grew is still on its first page"
      );

      rendered.page = 1;
      await list.fetchFilterProduct({}, 3);
      assert.equal(
        section().currentPage,
        3,
        "a list fetched for a page of the history is on that page"
      );
    } finally {
      delete globalThis.window;
    }
  });
}

test("a list stored in the session by an earlier release is ignored", () => {
  const { getProductListCache, saveProductListCache } = createLoader({})(
    resolve(src, "utils/helpers/productListCache.ts")
  );
  const store = new Map();
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  );
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key),
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key)
    }
  });
  try {
    const key = "/uk/tobacco/swipe";
    for (const version of ["v3", "v4"]) {
      store.set(
        `productListCache::${version}::${key}`,
        JSON.stringify({
          timestamp: Date.now(),
          products: [{}, {}, {}],
          pagination: { page: 3, pageSize: 24 }
        })
      );
    }
    assert.equal(getProductListCache(key), null);
    const fresh = { products: [{}], pagination: { page: 1, pageSize: 48 } };
    saveProductListCache(key, fresh);
    assert.deepEqual(getProductListCache(key), fresh);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  }
});
