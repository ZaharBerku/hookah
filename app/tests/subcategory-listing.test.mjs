import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const productsAnswer = (page = 1) => ({
  products: {
    data: [],
    meta: { pagination: { page, pageSize: 24, pageCount: 2, total: 48 } }
  },
  counted: { meta: { pagination: { total: 0 } } }
});

const loadListing = ({ urlFilters = {} } = {}) => {
  const calls = [];
  const urlChanges = [];
  const ProductSection = () => null;
  const WrapperProductWithFilter = () => null;
  const Cards = () => null;
  const stubs = {
    react: {
      ...React,
      useState: (initial) => [
        typeof initial === "function" ? initial() : initial,
        () => {}
      ],
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: (current) => ({ current }),
      useCallback: (fn) => fn
    },
    "@/componets/atoms": { Typography: () => null },
    "@/componets/organisms": {
      Cards,
      ProductSection,
      WrapperProductWithFilter
    },
    "react-hot-toast": { error: () => {} },
    "next-intl": { useLocale: () => "uk", useTranslations: () => () => "" },
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(),
      notFound: () => {
        throw new Error("not found");
      }
    },
    "next/image": () => null,
    "@/utils/navigation": {
      Link: ({ href, children }) => React.createElement("a", { href }, children)
    },
    "@/hooks": {
      useGetAllSearchParams: () => urlFilters,
      useURLParams: () => ({
        updateURLParams: (name, value) => urlChanges.push([name, value])
      }),
      useProductListCache: () => ({
        updateCache: () => {},
        invalidateCache: () => {},
        getCacheKey: () => ""
      })
    },
    "@/hooks/useListPage": { useListPage: () => 1 },
    "@/hooks/usePageHref": { usePageHref: () => () => "" },
    "@/hooks/useRunQuery": {
      useRunQuery: () => async (_query, variables) => {
        calls.push(variables);
        return productsAnswer(variables.page);
      }
    },
    "@/lib/server": {
      cachedQuery: async () => ({ data: productsAnswer() })
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  };
  const load = createLoader(stubs);
  stubs["@/componets/molecules"] = {};
  Object.assign(
    stubs["@/componets/molecules"],
    load(resolve(src, "componets/molecules/DynamicLinkListList/index.tsx")),
    load(resolve(src, "componets/molecules/FilterTabs/index.tsx"))
  );
  return {
    calls,
    urlChanges,
    ProductSection,
    WrapperProductWithFilter,
    ...stubs["@/componets/molecules"],
    ...load(resolve(src, "componets/pages/ProductsPage.tsx")),
    ...load(resolve(src, "componets/pages/BrandPage.tsx")),
    ...load(resolve(src, "lib/productList.ts"))
  };
};

const withWindow = (t) => {
  globalThis.window = { location: { search: "" }, scrollY: 0 };
  t.after(() => delete globalThis.window);
};

const renderProductsPage = (ProductsPage, props) =>
  ProductsPage(props).props.children.type(props);

const childrenOf = (tree) => [tree.props.children].flat(Infinity);

const brand = { id: "7", attributes: { name: "YAHYA", slug: "yahya" } };
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

test("sub-category scope reaches every list request", async (t) => {
  withWindow(t);
  const subtype = { slug: { eq: "hlyniani" } };

  const products = loadListing();
  const initialList = await products.getInitialProductList({
    locale: "uk",
    searchParams: {},
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani"
  });
  assert.equal(initialList.key.includes('"subtype"'), true);
  const page = renderProductsPage(products.ProductsPage, {
    label: "Bowls",
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    list: [brand],
    initialList
  });
  const wrapper = childrenOf(page).find(
    (child) => child?.type === products.WrapperProductWithFilter
  );
  assert.equal(wrapper.props.children.type, products.ProductSection);
  assert.equal(wrapper.props.scope.subtype, "hlyniani");
  await wrapper.props.children.props.fetchPaginationProduct();
  await wrapper.props.fetchFilterProduct({});
  assert.equal(products.calls.length, 2);
  for (const call of products.calls) {
    assert.deepEqual(call.filters.subtype, subtype);
  }
  assert.deepEqual(Object.keys(products.calls[0].filters), [
    "category",
    "type",
    "subtype"
  ]);
  assert.deepEqual(Object.keys(products.calls[1].filters), [
    "category",
    "type",
    "subtype"
  ]);

  const brands = loadListing();
  const brandList = await brands.getInitialProductList({
    locale: "uk",
    searchParams: {},
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    brandSlug: "yahya"
  });
  const brandPage = brands.BrandPage({
    label: "YAHYA",
    slugBrand: "yahya",
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    loading: false,
    initialList: brandList
  });
  const brandWrapper = childrenOf(brandPage).find(
    (child) => child?.type === brands.WrapperProductWithFilter
  );
  assert.equal(brandWrapper.props.children.type, brands.ProductSection);
  assert.equal(brandWrapper.props.scope.subtype, "hlyniani");
  await brandWrapper.props.children.props.fetchPaginationProduct();
  await brandWrapper.props.fetchFilterProduct({});
  assert.equal(brands.calls.length, 2);
  for (const call of brands.calls) {
    assert.deepEqual(call.filters.subtype, subtype);
    assert.deepEqual(call.filters.brand, { slug: { eq: "yahya" } });
  }
});

const tabs = (html) =>
  [
    ...html.matchAll(
      /<button[^>]*aria-pressed="(true|false)"[^>]*>(.*?)<\/button>/g
    )
  ].map(([, pressed, label]) => [label, pressed === "true"]);

const subtypes = [
  { slug: "hlyniani", name: "Глиняні" },
  { slug: "sylikonovi", name: "Силіконові" }
];

const wrapperScope = (page, WrapperProductWithFilter) =>
  childrenOf(page).find((child) => child?.type === WrapperProductWithFilter)
    .props.scope;

test("the bowl type page has no tabs but hands sub-categories to the filter", (t) => {
  withWindow(t);
  const { ProductsPage, WrapperProductWithFilter } = loadListing();
  const props = {
    label: "Bowls",
    category: "accessory",
    type: "chasha",
    list: [brand],
    subtypes
  };
  const typePage = renderToStaticMarkup(
    renderProductsPage(ProductsPage, props)
  );
  assert.deepEqual(hrefs(typePage), ["/accessory/chasha/yahya"]);
  assert.deepEqual(tabs(typePage), []);
  assert.equal(typePage.match(/<menu/g).length, 1);
  assert.deepEqual(
    wrapperScope(
      renderProductsPage(ProductsPage, props),
      WrapperProductWithFilter
    ).subtypes,
    subtypes
  );

  const subtypePage = renderToStaticMarkup(
    renderProductsPage(ProductsPage, {
      ...props,
      label: "Clay bowls",
      subtype: "hlyniani"
    })
  );
  assert.deepEqual(tabs(subtypePage), []);
  assert.deepEqual(hrefs(subtypePage), ["/accessory/chasha/hlyniani/yahya"]);
});

test("the tab of the sub-category in the URL is pressed", (t) => {
  withWindow(t);
  const { BrandPage } = loadListing({
    urlFilters: { subtype: { slug: { in: ["sylikonovi"] } } }
  });
  const expected = [
    ["Глиняні", false],
    ["Силіконові", true]
  ];
  const brandPage = renderToStaticMarkup(
    BrandPage({
      label: "YAHYA",
      slugBrand: "yahya",
      category: "accessory",
      type: "chasha",
      loading: false,
      subtypes
    })
  );
  assert.deepEqual(tabs(brandPage), expected);
});

test("bowl brand pages show the tabs, sub-category brand pages do not", (t) => {
  withWindow(t);
  const { BrandPage, WrapperProductWithFilter } = loadListing();
  const props = {
    label: "YAHYA",
    slugBrand: "yahya",
    category: "accessory",
    type: "chasha",
    loading: false
  };
  assert.deepEqual(
    wrapperScope(BrandPage({ ...props, subtypes }), WrapperProductWithFilter)
      .subtypes,
    subtypes
  );
  assert.deepEqual(
    tabs(renderToStaticMarkup(BrandPage({ ...props, subtypes }))),
    [
      ["Глиняні", false],
      ["Силіконові", false]
    ]
  );
  assert.deepEqual(tabs(renderToStaticMarkup(BrandPage(props))), []);
  assert.deepEqual(
    tabs(
      renderToStaticMarkup(
        BrandPage({ ...props, subtype: "hlyniani", subtypes })
      )
    ),
    []
  );
});

test("a URL sub-category filter narrows every list request on the bowl page", async (t) => {
  withWindow(t);
  const urlFilters = { subtype: { slug: { in: ["hlyniani", "sylikonovi"] } } };
  const products = loadListing({ urlFilters });
  const initialList = await products.getInitialProductList({
    locale: "uk",
    searchParams: { "subtype.slug.in": "hlyniani,sylikonovi" },
    category: "accessory",
    type: "chasha"
  });
  const page = renderProductsPage(products.ProductsPage, {
    label: "Bowls",
    category: "accessory",
    type: "chasha",
    list: [brand],
    subtypes,
    initialList
  });
  const wrapper = childrenOf(page).find(
    (child) => child?.type === products.WrapperProductWithFilter
  );
  assert.equal(wrapper.props.children.type, products.ProductSection);
  await wrapper.props.children.props.fetchPaginationProduct();
  await wrapper.props.fetchFilterProduct(urlFilters);
  assert.equal(products.calls.length, 2);
  for (const call of products.calls) {
    assert.deepEqual(call.filters.subtype, urlFilters.subtype);
  }
});

test("the page sub-category wins over a URL sub-category filter", async (t) => {
  withWindow(t);
  const urlFilters = { subtype: { slug: { in: ["sylikonovi"] } } };
  const products = loadListing({ urlFilters });
  const initialList = await products.getInitialProductList({
    locale: "uk",
    searchParams: { "subtype.slug.in": "sylikonovi" },
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani"
  });
  const page = renderProductsPage(products.ProductsPage, {
    label: "Clay bowls",
    category: "accessory",
    type: "chasha",
    subtype: "hlyniani",
    list: [brand],
    initialList
  });
  const wrapper = childrenOf(page).find(
    (child) => child?.type === products.WrapperProductWithFilter
  );
  assert.equal(wrapper.props.children.type, products.ProductSection);
  await wrapper.props.children.props.fetchPaginationProduct();
  await wrapper.props.fetchFilterProduct(urlFilters);
  assert.equal(products.calls.length, 2);
  for (const call of products.calls) {
    assert.deepEqual(call.filters.subtype, { slug: { eq: "hlyniani" } });
  }
});

test("type pages without sub-categories render as before", (t) => {
  withWindow(t);
  const { ProductsPage } = loadListing();
  const props = {
    label: "Flasks",
    category: "accessory",
    type: "kolbi",
    list: [brand]
  };
  const before = renderToStaticMarkup(renderProductsPage(ProductsPage, props));
  assert.equal(before.match(/<menu/g).length, 1);
  assert.deepEqual(hrefs(before), ["/accessory/kolbi/yahya"]);
  assert.equal(
    renderToStaticMarkup(
      renderProductsPage(ProductsPage, { ...props, subtypes: [] })
    ),
    before
  );
});

test("listing robots pass the subtype", async () => {
  const received = [];
  const { getListingRobots } = createLoader({
    "@/lib/productList": {
      listingReadBudget: () => ({ timeoutMs: 100 }),
      canonicalListPage: () => 1,
      getInitialProductList: async (input) => {
        received.push(input);
        return { pagination: { total: 0 } };
      }
    }
  })(resolve(src, "lib/listingRobots.ts"));
  assert.deepEqual(
    await getListingRobots({
      locale: "uk",
      searchParams: {},
      category: "accessory",
      type: "chasha",
      subtype: "hlyniani"
    }),
    { index: false, follow: true }
  );
  assert.equal(received[0].subtype, "hlyniani");
});

const messages = JSON.parse(
  readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
);

const loadTypeRoute = () => {
  const operations = [];
  const answer = async ({ query }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    operations.push(name);
    if (name === "GetTypes") {
      return { data: { types: { data: [{ attributes: { logo: null } }] } } };
    }
    if (name === "GetPopulatedSubtypes") {
      return {
        data: {
          subtypes: {
            data: [
              { attributes: { name: "Силіконові", slug: "sylikonovi" } },
              { attributes: { name: "Глиняні", slug: "hlyniani" } }
            ]
          }
        }
      };
    }
    if (name === "GetBrandsBySlugType") {
      return { data: { brands: { data: [brand] } }, loading: false };
    }
    return { data: productsAnswer() };
  };
  const ProductsPage = () => null;
  const route = createLoader({
    "@/componets/molecules": { Breadcrumb: () => null },
    "@/componets/pages": { ProductsPage },
    "@/componets/organisms": { SectionFAQ: () => null },
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages })
    },
    "@/lib/server": { cachedQuery: answer, getCachedQuery: answer }
  })(resolve(src, "app/[locale]/accessory/[type]/page.tsx"));
  return { operations, ProductsPage, route };
};

test("the bowl type page links the three materials instead of brands", async () => {
  for (const [type, expected] of [
    [
      "chasha",
      [
        { slug: "hlyniani", name: "Глиняні" },
        { slug: "elektronni", name: "Електронні" },
        { slug: "sylikonovi", name: "Силіконові" }
      ]
    ],
    ["kolbi", []]
  ]) {
    const { operations, ProductsPage, route } = loadTypeRoute();
    const tree = await route.default({
      params: { locale: "uk", type },
      searchParams: {}
    });
    const grid = [tree.props.children]
      .flat()
      .find((child) => child?.type === ProductsPage);
    assert.deepEqual(grid.props.subtypes, expected, type);
    assert.equal(operations.includes("GetPopulatedSubtypes"), false, type);
    assert.equal(
      operations.includes("GetBrandsBySlugType"),
      type !== "chasha",
      type
    );
    if (type === "chasha") {
      const html = renderToStaticMarkup(
        React.createElement(loadListing().DynamicLinkListList, {
          list: grid.props.list,
          type: grid.props.type,
          category: grid.props.category
        })
      );
      assert.deepEqual(hrefs(html), [
        "/accessory/chasha/hlyniani",
        "/accessory/chasha/elektronni",
        "/accessory/chasha/sylikonovi"
      ]);
      assert.doesNotMatch(html, /yahya|YAHYA/);
    } else {
      assert.deepEqual(grid.props.list, [brand], type);
    }
  }
});

const loadBrandRoute = () => {
  const requests = [];
  const answer = async ({ query, variables }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    requests.push({ name, variables });
    if (name === "GetPopulatedBrandSubtypes") {
      return {
        data: {
          subtypes: {
            data: [{ attributes: { name: "Глиняні", slug: "hlyniani" } }]
          }
        }
      };
    }
    if (name === "GetBrandBySlug") {
      return { data: { brands: { data: [brand] } }, loading: false };
    }
    return { data: productsAnswer() };
  };
  const BrandPage = () => null;
  const route = createLoader({
    "@/componets/molecules": { Breadcrumb: () => null },
    "@/componets/pages": { BrandPage },
    "@/componets/organisms": { SectionFAQ: () => null },
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages })
    },
    "@/lib/server": { cachedQuery: answer, getCachedQuery: answer }
  })(resolve(src, "app/[locale]/accessory/[type]/[brand]/page.tsx"));
  return { requests, BrandPage, route };
};

test("a bowl brand page passes every bowl material", async () => {
  for (const [type, expected] of [
    [
      "chasha",
      [
        { slug: "hlyniani", name: "Глиняні" },
        { slug: "elektronni", name: "Електронні" },
        { slug: "sylikonovi", name: "Силіконові" }
      ]
    ],
    ["kolbi", []]
  ]) {
    const { requests, BrandPage, route } = loadBrandRoute();
    const tree = await route.default({
      params: { locale: "uk", type, brand: "yahya" },
      searchParams: {}
    });
    const page = [tree.props.children]
      .flat()
      .find((child) => child?.type === BrandPage);
    assert.deepEqual(page.props.subtypes, expected, type);
    const subtypeRequests = requests.filter(({ name }) =>
      name.includes("Subtypes")
    );
    assert.deepEqual(subtypeRequests, [], type);
  }
});
