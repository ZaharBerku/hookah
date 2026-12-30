import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const GET_FILTER_QUERY = { kind: "Document", name: "GetFilterQuery" };
const { brandFiltersForPage } = createLoader({})(
  resolve(src, "utils/catalog/filterBrands.ts")
);

const productList = createLoader({
  "@/lib/server": { cachedQuery: async () => ({}) }
})(resolve(src, "lib/productList.ts"));
const { CLIENT_LIST_TIMEOUT_MS } = productList;

const loadRead = (answer, { timeoutMs = 1_000 } = {}) => {
  const requests = [];
  const { listingFilter, listingFilterOrShared } = createLoader({
    "@/query/filter": { GET_FILTER_QUERY },
    "@/lib/productList": {
      CLIENT_LIST_TIMEOUT_MS,
      listingReadBudget: () => ({ timeoutMs })
    },
    "@/lib/server": {
      cachedQuery: async (request) => {
        requests.push(request);
        return answer(request);
      }
    }
  })(resolve(src, "lib/listingFilter.ts"));
  return { listingFilter, listingFilterOrShared, requests };
};

const BRANDS = [
  { name: "Alpha", slug: "alpha" },
  { name: "Beta", slug: "beta" }
];

const record = (filter, brands = BRANDS) => ({
  data: {
    filters: {
      data: filter ? [{ __typename: "Filter", attributes: { filter } }] : []
    },
    brands: {
      data: brands.map((attributes) => ({
        __typename: "BrandEntity",
        attributes: { __typename: "Brand", ...attributes }
      }))
    }
  }
});

const PRICE = [{ generalName: "price.between" }];

test("the server reads the filter with the browser's query and variables and returns it", async () => {
  for (const [category, page, type, subtype] of [
    ["bong", "/bong", undefined, undefined],
    ["bong", "/bong/bonhy", "bonhy", undefined],
    ["accessory", "/accessory/*", "chasha", "hlyniani"]
  ]) {
    const { listingFilter, requests } = loadRead(async () => record(PRICE));
    assert.deepEqual(
      await listingFilter({ locale: "ru", category, page, type, subtype }),
      {
        filterMissing: false,
        initialFilter: { filter: PRICE, brands: BRANDS }
      }
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].query, GET_FILTER_QUERY);
    assert.equal(
      JSON.stringify(requests[0].variables),
      JSON.stringify({
        locale: "ru",
        page,
        brandFilters: brandFiltersForPage(page, type, subtype)
      })
    );
  }
});

test("a listing without a filter record is reported missing with no data", async () => {
  for (const answer of [
    async () => record(null),
    async () => ({ data: { filters: { data: [] } } }),
    async () => ({ data: { filters: { data: [{ attributes: {} }] } } })
  ]) {
    const { listingFilter } = loadRead(answer);
    assert.deepEqual(
      await listingFilter({ locale: "uk", category: "bong", page: "/bong" }),
      { filterMissing: true, initialFilter: null }
    );
  }
});

test("a filter record without brands still gives the page its groups", async () => {
  const { listingFilter } = loadRead(async () => ({
    data: { filters: { data: [{ attributes: { filter: PRICE } }] } }
  }));
  assert.deepEqual(
    await listingFilter({ locale: "uk", category: "coal", page: "/coal" }),
    { filterMissing: false, initialFilter: { filter: PRICE, brands: [] } }
  );
});

test("a failed or slow filter read leaves the filter to the browser", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const failed = loadRead(async () => {
    throw new Error("fetch failed");
  });
  assert.deepEqual(
    await failed.listingFilter({
      locale: "uk",
      category: "bong",
      page: "/bong"
    }),
    { filterMissing: false, initialFilter: null }
  );
  const slow = loadRead(() => new Promise(() => {}), { timeoutMs: 5 });
  assert.deepEqual(
    await slow.listingFilter({
      locale: "uk",
      category: "bong",
      page: "/bong/bonhy",
      type: "bonhy"
    }),
    { filterMissing: false, initialFilter: null }
  );
  assert.equal(error.mock.callCount(), 2);
});

const watch = (promise) => {
  const state = { settled: false };
  promise.then((value) => Object.assign(state, { settled: true, value }));
  return state;
};

const flush = () => new Promise((done) => setImmediate(done));

const never = () => new Promise(() => {});

const answerAfter = (ms, value) =>
  new Promise((done) => setTimeout(() => done(value), ms));

test("a filter read that never settles holds the page no longer than the cap", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const [budget, cap] of [
    [40_000, CLIENT_LIST_TIMEOUT_MS],
    [1_000, 1_000]
  ]) {
    const { listingFilter } = loadRead(never, { timeoutMs: budget });
    const read = watch(
      listingFilter({ locale: "uk", category: "hookah", page: "/hookah" })
    );
    t.mock.timers.tick(cap - 1);
    await flush();
    assert.equal(read.settled, false, `budget ${budget}`);
    t.mock.timers.tick(1);
    await flush();
    assert.deepEqual(
      read.value,
      { filterMissing: false, initialFilter: null },
      `budget ${budget}`
    );
  }
});

test("a filter read that answers inside the cap is used", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { listingFilter } = loadRead(
    () => answerAfter(CLIENT_LIST_TIMEOUT_MS - 1, record(PRICE)),
    { timeoutMs: 40_000 }
  );
  const read = watch(
    listingFilter({ locale: "uk", category: "coal", page: "/coal" })
  );
  t.mock.timers.tick(CLIENT_LIST_TIMEOUT_MS - 1);
  await flush();
  assert.deepEqual(read.value, {
    filterMissing: false,
    initialFilter: { filter: PRICE, brands: BRANDS }
  });
});

test("the own and the shared accessory reads share one cap", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const ownTakes = 2_000;
  const { listingFilterOrShared, requests } = loadRead(
    ({ variables }) =>
      variables.page === "/accessory/*"
        ? never()
        : answerAfter(ownTakes, record(null)),
    { timeoutMs: 40_000 }
  );
  const read = watch(
    listingFilterOrShared({
      locale: "uk",
      category: "accessory",
      page: "/accessory/kolbi",
      fallback: "/accessory/*",
      type: "kolbi"
    })
  );
  t.mock.timers.tick(ownTakes);
  await flush();
  assert.equal(requests.length, 2);
  t.mock.timers.tick(CLIENT_LIST_TIMEOUT_MS - ownTakes - 1);
  await flush();
  assert.equal(read.settled, false);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(read.value, {
    page: "/accessory/*",
    filterMissing: false,
    initialFilter: null
  });
});

test("a brand page gets the filter groups without the brand list", async () => {
  const { listingFilter, requests } = loadRead(async () => record(PRICE));
  assert.deepEqual(
    await listingFilter({
      locale: "uk",
      category: "hookah",
      page: "/hookah/*",
      brandSlug: "yahya"
    }),
    { filterMissing: false, initialFilter: { filter: PRICE, brands: [] } }
  );
  assert.equal(
    JSON.stringify(requests[0].variables),
    JSON.stringify({
      locale: "uk",
      page: "/hookah/*",
      brandFilters: brandFiltersForPage("/hookah/*")
    })
  );
});

test("a tobacco listing reads its filter on the server", async () => {
  const { listingFilter, requests } = loadRead(async () => record(PRICE));
  assert.deepEqual(
    await listingFilter({
      locale: "uk",
      category: "tobacco",
      page: "/tobacco"
    }),
    { filterMissing: false, initialFilter: { filter: PRICE, brands: BRANDS } }
  );
  assert.deepEqual(
    await listingFilter({
      locale: "uk",
      category: "tobacco",
      page: "/tobacco/*",
      brandSlug: "swipe"
    }),
    { filterMissing: false, initialFilter: { filter: PRICE, brands: [] } }
  );
  assert.deepEqual(
    requests.map(({ variables }) => variables.page),
    ["/tobacco", "/tobacco/*"]
  );
});

test("a type with its own filter record uses it instead of the shared one", async () => {
  const { listingFilterOrShared, requests } = loadRead(async () =>
    record(PRICE)
  );
  assert.deepEqual(
    await listingFilterOrShared({
      locale: "uk",
      category: "accessory",
      page: "/accessory/shlangi",
      fallback: "/accessory/*",
      type: "shlangi"
    }),
    {
      page: "/accessory/shlangi",
      filterMissing: false,
      initialFilter: { filter: PRICE, brands: BRANDS }
    }
  );
  assert.equal(requests.length, 1);
  assert.equal(
    JSON.stringify(requests[0].variables),
    JSON.stringify({
      locale: "uk",
      page: "/accessory/shlangi",
      brandFilters: brandFiltersForPage("/accessory/shlangi", "shlangi")
    })
  );
});

test("a type without its own record reads the shared one for the browser", async () => {
  const shared = [{ generalName: "brand.slug.in" }];
  const { listingFilterOrShared, requests } = loadRead(async ({ variables }) =>
    record(variables.page === "/accessory/*" ? shared : null)
  );
  assert.deepEqual(
    await listingFilterOrShared({
      locale: "ru",
      category: "accessory",
      page: "/accessory/kolbi",
      fallback: "/accessory/*",
      type: "kolbi"
    }),
    {
      page: "/accessory/*",
      filterMissing: false,
      initialFilter: { filter: shared, brands: BRANDS }
    }
  );
  assert.deepEqual(
    requests.map(({ variables }) => JSON.stringify(variables)),
    ["/accessory/kolbi", "/accessory/*"].map((page) =>
      JSON.stringify({
        locale: "ru",
        page,
        brandFilters: brandFiltersForPage(page, "kolbi")
      })
    )
  );
});

test("a type whose own read fails keeps the shared key and leaves it to the browser", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const read = {
    locale: "ru",
    category: "accessory",
    page: "/accessory/kolbi",
    fallback: "/accessory/*",
    type: "kolbi"
  };
  for (const loaded of [
    loadRead(async () => {
      throw new Error("fetch failed");
    }),
    loadRead(() => new Promise(() => {}), { timeoutMs: 5 })
  ]) {
    assert.deepEqual(await loaded.listingFilterOrShared(read), {
      page: "/accessory/*",
      filterMissing: false,
      initialFilter: null
    });
    assert.equal(loaded.requests.length, 1);
  }
  assert.equal(error.mock.callCount(), 2);
});

const loadWrapper = () => {
  const Filter = () => null;
  const StickyFilterBar = () => null;
  const SortSelect = () => null;
  const { WrapperProductWithFilter } = createLoader({
    "@/componets/molecules/SortControl": { SortSelect },
    "@/componets/organisms": { Filter, StickyFilterBar },
    "@/hooks/useSavedPrice": { useSavedPrice() {} }
  })(resolve(src, "componets/organisms/WrapperProductWithFilter/index.tsx"));
  return { WrapperProductWithFilter, Filter, StickyFilterBar };
};

const children = (tree) => [tree.props.children].flat(Infinity).filter(Boolean);

const wrapperProps = {
  fetchFilterProduct() {},
  defaultPageFilter: "/accessory/chasha",
  scope: { category: "accessory", type: "chasha" },
  sortable: true,
  children: "cards"
};

test("the wrapper keeps the desktop filter column without the flag", () => {
  const { WrapperProductWithFilter, Filter, StickyFilterBar } = loadWrapper();
  const initialFilter = { filter: PRICE, brands: BRANDS };
  for (const props of [
    wrapperProps,
    { ...wrapperProps, filterMissing: false },
    { ...wrapperProps, filterMissing: false, initialFilter }
  ]) {
    const tree = WrapperProductWithFilter(props);
    const filter = children(tree).find(({ type }) => type === Filter);
    assert.deepEqual(filter.props, {
      fetchFilterProduct: props.fetchFilterProduct,
      defaultPageFilter: props.defaultPageFilter,
      scope: props.scope,
      initialFilter: props.initialFilter,
      isDesktopFilter: true
    });
    const bar = children(tree).find(({ type }) => type === StickyFilterBar);
    assert.equal(bar.props.filterMissing, props.filterMissing);
    assert.equal(bar.props.sortable, true);
    assert.equal(bar.props.defaultPageFilter, props.defaultPageFilter);
    assert.equal(bar.props.initialFilter, props.initialFilter);
  }
});

test("the phone sheet gets the filter the server read", () => {
  const sheets = [];
  const Filter = (props) => {
    sheets.push(props);
    return null;
  };
  const { StickyFilterBar } = createLoader({
    "next-intl": { useTranslations: () => (key) => key },
    "next/navigation": { useSearchParams: () => new URLSearchParams() },
    "@/componets/atoms": {
      Icon: () => null,
      Portal: ({ children }) => children
    },
    "@/componets/molecules/ListViewSheet": { ListViewButton: () => null },
    "@/componets/molecules/PriceFilterChip": { PriceFilterChip: () => null },
    "@/componets/molecules/SortControl": { SortSheetButton: () => null },
    "../Filter": { Filter }
  })(resolve(src, "componets/organisms/StickyFilterBar/index.tsx"));
  const initialFilter = { filter: PRICE, brands: BRANDS };
  renderToStaticMarkup(
    React.createElement(StickyFilterBar, {
      fetchFilterProduct() {},
      defaultPageFilter: "hookah",
      initialFilter
    })
  );
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].isMobile, true);
  assert.equal(sheets[0].initialFilter, initialFilter);
});

test("the wrapper renders no filter column when the page has no filter record", () => {
  const { WrapperProductWithFilter, Filter, StickyFilterBar } = loadWrapper();
  const tree = WrapperProductWithFilter({
    ...wrapperProps,
    filterMissing: true
  });
  assert.equal(
    children(tree).some(({ type }) => type === Filter),
    false
  );
  const bar = children(tree).find(({ type }) => type === StickyFilterBar);
  assert.equal(bar.props.filterMissing, true);
  assert.match(renderToStaticMarkup(tree), /cards/);
});

const operationOf = ({ query }) =>
  query.definitions.find((d) => d.kind === "OperationDefinition").name.value;

const productsAnswer = () => ({
  products: {
    data: [],
    meta: { pagination: { page: 1, pageSize: 24, pageCount: 1, total: 0 } }
  }
});

const { decodeFilterPage } = createLoader({})(
  resolve(src, "utils/catalog/filterPageKey.ts")
);

const renderRoute = async (route, params, filterFor = () => PRICE) => {
  const { readFileSync } = await import("node:fs");
  const { createTranslator } = appRequire("next-intl");
  const messages = JSON.parse(
    readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
  );
  const brand = {
    id: "1",
    attributes: { name: "YAHYA", slug: params.brand ?? "yahya" }
  };
  const filterReads = [];
  const answer = async (request) => {
    if (operationOf(request) === "GetFilterQuery") {
      filterReads.push(request.variables);
      return record(filterFor(request.variables.page));
    }
    return {
      data: {
        ...productsAnswer(),
        types: { data: [] },
        brands: { data: [brand] }
      },
      loading: false
    };
  };
  const ProductsPage = () => null;
  const BrandPage = () => null;
  const tree = await createLoader({
    "@/componets/molecules": { Breadcrumb: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/pages": { ProductsPage, BrandPage },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "@/componets/organisms": { SectionFAQ: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages }),
      unstable_setRequestLocale: () => {}
    },
    "@/lib/server": { cachedQuery: answer, getCachedQuery: answer },
    "@/lib/productList": {
      ...productList,
      getInitialProductList: async () => null
    }
  })(resolve(src, `app/[locale]/${route}/page.tsx`)).default({
    params: { locale: "uk", ...params },
    searchParams: {}
  });
  const page = [tree.props.children]
    .flat(Infinity)
    .find((child) => child?.type === ProductsPage || child?.type === BrandPage);
  return { page, filterReads };
};

// The browser asks for the filter of the page key it is given, or of its own path.
const browserVariables = (props, pathname) => {
  const page = props.defaultPageFilter
    ? decodeFilterPage(props.defaultPageFilter)
    : pathname;
  return {
    locale: "uk",
    page,
    brandFilters: brandFiltersForPage(page, props.type, props.subtype)
  };
};

const FILTERED_ROUTES = [
  ["hookah", {}, "/hookah"],
  ["hookah/[brand]", { brand: "yahya" }],
  ["hookah/aliuminii", {}],
  ["coal", {}, "/coal"],
  ["coal/[type]", { type: "kokosove" }],
  ["coal/[type]/[brand]", { type: "kokosove", brand: "yahya" }],
  ["coal/poltava", {}],
  ["bong/bonhy/poltava", {}],
  ["accessory", {}, "/accessory"],
  ["accessory/[type]/[brand]", { type: "kolbi", brand: "yahya" }],
  ["accessory/[type]/hlyniani", { type: "chasha" }],
  ["accessory/[type]/hlyniani/[brand]", { type: "chasha", brand: "yahya" }],
  ["pod", {}, "/pod"],
  ["pod/[type]", { type: "pod-systemy" }],
  ["pod/[type]/[brand]", { type: "pod-systemy", brand: "yahya" }],
  ["bong", {}, "/bong"],
  ["bong/[type]", { type: "bonhy" }],
  ["bong/[type]/[brand]", { type: "bonhy", brand: "yahya" }],
  ["bong/[type]/sklyani", { type: "bonhy" }],
  ["tobacco", {}, "/tobacco"],
  ["tobacco/[brand]", { brand: "swipe" }]
];

test("every filtered listing reads its filter on the server with the browser's variables", async () => {
  for (const [route, params, pathname] of FILTERED_ROUTES) {
    const { page, filterReads } = await renderRoute(route, params);
    assert.ok(page, route);
    assert.deepEqual(
      filterReads.at(-1),
      browserVariables(page.props, pathname),
      route
    );
    assert.equal(page.props.filterMissing, false, route);
    assert.deepEqual(
      page.props.initialFilter,
      { filter: PRICE, brands: params.brand ? [] : BRANDS },
      route
    );
  }
});

test("a listing without a filter record renders without the filter column", async () => {
  for (const [route, params] of [
    ["coal/[type]", { type: "kokosove" }],
    ["hookah/[brand]", { brand: "yahya" }]
  ]) {
    const { page } = await renderRoute(route, params, () => null);
    assert.equal(page.props.filterMissing, true, route);
    assert.equal(page.props.initialFilter, null, route);
  }
});

test("an accessory type page filters with its own record when one exists", async () => {
  const own = (page) => (page === "/accessory/shlangi" ? PRICE : null);
  const hoses = await renderRoute("accessory/[type]", { type: "shlangi" }, own);
  assert.equal(hoses.page.props.defaultPageFilter, "accessory:shlangi");
  assert.deepEqual(
    hoses.filterReads.map(({ page }) => page),
    ["/accessory/shlangi"]
  );
  assert.deepEqual(hoses.page.props.initialFilter, {
    filter: PRICE,
    brands: BRANDS
  });

  const shared = (page) => (page === "/accessory/*" ? PRICE : null);
  const flasks = await renderRoute(
    "accessory/[type]",
    { type: "kolbi" },
    shared
  );
  assert.equal(flasks.page.props.defaultPageFilter, "accessory:*");
  assert.deepEqual(
    flasks.filterReads.map(({ page }) => page),
    ["/accessory/kolbi", "/accessory/*"]
  );
  assert.deepEqual(
    flasks.filterReads.at(-1),
    browserVariables(flasks.page.props)
  );
  assert.equal(flasks.page.props.filterMissing, false);
  assert.deepEqual(flasks.page.props.initialFilter, {
    filter: PRICE,
    brands: BRANDS
  });
});
