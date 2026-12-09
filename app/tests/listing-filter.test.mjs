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

const loadMissing = (answer, { timeoutMs = 1_000 } = {}) => {
  const requests = [];
  const { listingFilterMissing, listingFilterPage } = createLoader({
    "@/query/filter": { GET_FILTER_QUERY },
    "@/lib/productList": { listingReadBudget: () => ({ timeoutMs }) },
    "@/lib/server": {
      cachedQuery: async (request) => {
        requests.push(request);
        return answer(request);
      }
    }
  })(resolve(src, "lib/listingFilter.ts"));
  return { listingFilterMissing, listingFilterPage, requests };
};

const record = (filter) => ({
  data: {
    filters: { data: filter ? [{ attributes: { filter } }] : [] },
    brands: { data: [] }
  }
});

test("the server reads the filter record with the client's query and variables", async () => {
  for (const [page, type] of [
    ["/bong", undefined],
    ["/bong/bonhy", "bonhy"]
  ]) {
    const { listingFilterMissing, requests } = loadMissing(async () =>
      record([{ generalName: "price.between" }])
    );
    assert.equal(
      await listingFilterMissing({ locale: "ru", page, type }),
      false
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].query, GET_FILTER_QUERY);
    const variables = {
      locale: "ru",
      page,
      brandFilters: brandFiltersForPage(page, type, undefined)
    };
    assert.equal(
      JSON.stringify(requests[0].variables),
      JSON.stringify(variables)
    );
  }
});

test("a listing without a filter record is reported missing", async () => {
  for (const answer of [
    async () => record(null),
    async () => ({ data: { filters: { data: [] } } }),
    async () => ({ data: { filters: { data: [{ attributes: {} }] } } })
  ]) {
    const { listingFilterMissing } = loadMissing(answer);
    assert.equal(
      await listingFilterMissing({ locale: "uk", page: "/bong" }),
      true
    );
  }
});

test("a failed or slow filter read keeps the filter as it is today", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const failed = loadMissing(async () => {
    throw new Error("fetch failed");
  });
  assert.equal(
    await failed.listingFilterMissing({ locale: "uk", page: "/bong" }),
    false
  );
  const slow = loadMissing(() => new Promise(() => {}), { timeoutMs: 5 });
  assert.equal(
    await slow.listingFilterMissing({ locale: "uk", page: "/bong/bonhy" }),
    false
  );
  assert.equal(error.mock.callCount(), 2);
});

test("a type with its own filter record uses it instead of the shared one", async () => {
  const { listingFilterPage, requests } = loadMissing(async () =>
    record([{ generalName: "price.between" }])
  );
  assert.equal(
    await listingFilterPage({
      locale: "uk",
      page: "/accessory/shlangi",
      fallback: "/accessory/*",
      type: "shlangi"
    }),
    "/accessory/shlangi"
  );
  assert.equal(requests[0].query, GET_FILTER_QUERY);
  assert.equal(
    JSON.stringify(requests[0].variables),
    JSON.stringify({
      locale: "uk",
      page: "/accessory/shlangi",
      brandFilters: brandFiltersForPage("/accessory/shlangi", "shlangi")
    })
  );
});

test("a type without its own record, or whose read fails, keeps the shared one", async (t) => {
  const error = t.mock.method(console, "error", () => {});
  const read = {
    locale: "ru",
    page: "/accessory/kolbi",
    fallback: "/accessory/*",
    type: "kolbi"
  };
  for (const loaded of [
    loadMissing(async () => record(null)),
    loadMissing(async () => {
      throw new Error("fetch failed");
    }),
    loadMissing(() => new Promise(() => {}), { timeoutMs: 5 })
  ]) {
    assert.equal(await loaded.listingFilterPage(read), "/accessory/*");
  }
  assert.equal(error.mock.callCount(), 2);
});

const loadWrapper = () => {
  const Filter = () => null;
  const StickyFilterBar = () => null;
  const SortSelect = () => null;
  const { WrapperProductWithFilter } = createLoader({
    "@/componets/molecules/SortControl": { SortSelect },
    "@/componets/organisms": { Filter, StickyFilterBar }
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
  for (const props of [
    wrapperProps,
    { ...wrapperProps, filterMissing: false }
  ]) {
    const tree = WrapperProductWithFilter(props);
    const filter = children(tree).find(({ type }) => type === Filter);
    assert.deepEqual(filter.props, {
      fetchFilterProduct: props.fetchFilterProduct,
      defaultPageFilter: props.defaultPageFilter,
      scope: props.scope,
      isDesktopFilter: true
    });
    const bar = children(tree).find(({ type }) => type === StickyFilterBar);
    assert.equal(bar.props.filterMissing, props.filterMissing);
    assert.equal(bar.props.sortable, true);
    assert.equal(bar.props.defaultPageFilter, props.defaultPageFilter);
  }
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

test("other categories read no filter record and pass no flag", async () => {
  const { readFileSync } = await import("node:fs");
  const { createTranslator } = appRequire("next-intl");
  const messages = JSON.parse(
    readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
  );
  const brand = { id: "1", attributes: { name: "YAHYA", slug: "yahya" } };
  for (const [route, params, pageName] of [
    [
      "accessory/[type]/[brand]",
      { type: "kolbi", brand: "yahya" },
      "BrandPage"
    ],
    ["coal/[type]", { type: "kokosove" }, "ProductsPage"]
  ]) {
    const operations = [];
    const answer = async (request) => {
      const name = operationOf(request);
      operations.push(name);
      if (name === "GetTypes") return { data: { types: { data: [] } } };
      if (name === "GetBrandsBySlugType" || name === "GetBrandBySlug") {
        return { data: { brands: { data: [brand] } }, loading: false };
      }
      return { data: productsAnswer() };
    };
    const Page = () => null;
    const load = createLoader({
      "@/componets/molecules": { Breadcrumb: () => null },
      "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
      "@/componets/pages": { [pageName]: Page },
      [`@/componets/pages/${pageName}`]: { [pageName]: Page },
      "@/componets/organisms": { SectionFAQ: () => null },
      "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
      "next-intl/server": {
        getMessages: async () => messages,
        getTranslations: async ({ locale, namespace }) =>
          createTranslator({ locale, namespace, messages })
      },
      "@/lib/server": { cachedQuery: answer, getCachedQuery: answer }
    });
    const tree = await load(
      resolve(src, `app/[locale]/${route}/page.tsx`)
    ).default({ params: { locale: "uk", ...params }, searchParams: {} });
    const page = [tree.props.children]
      .flat(Infinity)
      .find((child) => child?.type === Page);
    assert.ok(page, route);
    assert.equal("filterMissing" in page.props, false, route);
    assert.equal(operations.includes("GetFilterQuery"), false, route);
  }
});

const loadAccessoryType = async (filterFor) => {
  const { readFileSync } = await import("node:fs");
  const { createTranslator } = appRequire("next-intl");
  const messages = JSON.parse(
    readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
  );
  const pages = [];
  const answer = async (request) => {
    const name = operationOf(request);
    if (name === "GetFilterQuery") {
      pages.push(request.variables.page);
      return record(filterFor(request.variables.page));
    }
    if (name === "GetTypes") return { data: { types: { data: [] } } };
    if (name === "GetBrandsBySlugType") {
      return { data: { brands: { data: [] } }, loading: false };
    }
    return { data: productsAnswer() };
  };
  const Page = () => null;
  const route = createLoader({
    "@/componets/molecules": { Breadcrumb: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/pages": { ProductsPage: Page },
    "@/componets/pages/ProductsPage": { ProductsPage: Page },
    "@/componets/organisms": { SectionFAQ: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages })
    },
    "@/lib/server": { cachedQuery: answer, getCachedQuery: answer }
  })(resolve(src, "app/[locale]/accessory/[type]/page.tsx"));
  const render = async (type) => {
    const tree = await route.default({
      params: { locale: "uk", type },
      searchParams: {}
    });
    return [tree.props.children]
      .flat(Infinity)
      .find((child) => child?.type === Page).props;
  };
  return { pages, render };
};

test("an accessory type page filters with its own record when one exists", async () => {
  const { pages, render } = await loadAccessoryType((page) =>
    page === "/accessory/shlangi" ? [{ generalName: "price.between" }] : null
  );
  const hoses = await render("shlangi");
  assert.equal(hoses.defaultPageFilter, "/accessory/shlangi");
  assert.equal("filterMissing" in hoses, false);
  const flasks = await render("kolbi");
  assert.equal(flasks.defaultPageFilter, "/accessory/*");
  assert.equal("filterMissing" in flasks, false);
  assert.deepEqual(pages, ["/accessory/shlangi", "/accessory/kolbi"]);
});
