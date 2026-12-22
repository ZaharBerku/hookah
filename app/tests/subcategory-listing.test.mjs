import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { renderProductsPage } from "./support/products-page.mjs";

const React = appRequire("react");
const { renderToReadableStream, renderToStaticMarkup } =
  appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const productsAnswer = (page = 1) => ({
  products: {
    data: [],
    meta: { pagination: { page, pageSize: 24, pageCount: 2, total: 48 } }
  },
  counted: { meta: { pagination: { total: 0 } } }
});

const loadListing = ({ urlFilters = {}, overrides = {} } = {}) => {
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
    "@/componets/atoms": {},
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
    "next/image": ({ src }) => React.createElement("img", { src, alt: "" }),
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
    "@/utils/helpers": { getLocale: ({ locale }) => locale },
    ...overrides
  };
  const load = createLoader(stubs);
  Object.assign(
    stubs["@/utils/helpers"],
    load(resolve(src, "utils/helpers/createComponent.helper.tsx"))
  );
  Object.assign(
    stubs["@/componets/atoms"],
    load(resolve(src, "componets/atoms/Typography/index.tsx"))
  );
  stubs["@/componets/molecules"] = {};
  Object.assign(
    stubs["@/componets/molecules"],
    load(resolve(src, "componets/molecules/DynamicLinkListList/index.tsx")),
    load(resolve(src, "componets/molecules/FilterTabs/index.tsx")),
    load(resolve(src, "componets/molecules/ListingIntro/index.tsx"))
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

const childrenOf = (tree) => [tree.props.children].flat(Infinity);

const brand = { id: "7", attributes: { name: "YAHYA", slug: "yahya" } };
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

test("category and brand listings hoist the expectation only with the intro paragraph", () => {
  const { ProductsPage, BrandPage } = loadListing();
  for (const Page of [ProductsPage, BrandPage]) {
    const render = (intro, loading = false) =>
      renderToStaticMarkup(
        React.createElement(
          "html",
          null,
          React.createElement(
            "body",
            null,
            React.createElement(
              "main",
              null,
              React.createElement(Page, {
                label: "Bowls",
                category: "accessory",
                list: null,
                slugBrand: "yahya",
                intro,
                loading
              })
            )
          )
        )
      );
    const html = render("Listing summary");
    const head = html.match(/<head>(.*?)<\/head>/s)[1];
    const link = head.match(
      /<link rel="expect" href="#([^"]+)" blocking="render"/
    );
    assert.ok(link);
    assert.equal(html.split('rel="expect"').length, 2);
    assert.equal(html.split(`id="${link[1]}"`).length, 2);
    assert.match(
      html,
      new RegExp(
        `<main>.*<p id="${link[1]}"[^>]*>Listing summary</p>.*</main>`,
        "s"
      )
    );
    for (const without of [render(), render(""), render("Loading", true)]) {
      assert.doesNotMatch(without, /rel="expect"/);
      assert.ok(!without.includes(`id="${link[1]}"`));
    }
  }
});

for (const mode of ["ready", "suspended", "failed"]) {
  test(`the category shell keeps the heading and intro when the list is ${mode}`, async () => {
    const pending = Promise.withResolvers();
    let suspended = mode === "suspended";
    const errors = [];
    const { ProductsPage, DynamicLinkListList, getInitialProductList } =
      loadListing({
        overrides: {
          react: React,
          "next/navigation": {
            useSearchParams: () => {
              if (suspended) throw pending.promise;
              return new URLSearchParams();
            }
          },
          "@/componets/organisms": {
            Cards: () => React.createElement("div", null, "Cards"),
            ProductSection: () => React.createElement("div", null, "Products"),
            WrapperProductWithFilter: ({ children }) =>
              React.createElement("aside", null, children)
          }
        }
      });
    const tiles = { category: "accessory", list: [brand] };
    const page = React.createElement(ProductsPage, {
      category: tiles.category,
      initialList: await getInitialProductList({
        locale: "uk",
        category: tiles.category
      }),
      label: "Bowls",
      intro: "Listing summary",
      list: mode === "failed" ? [{ id: "17", attributes: null }] : tiles.list
    });
    const stream = await renderToReadableStream(
      React.createElement(
        "html",
        null,
        React.createElement(
          "body",
          null,
          React.createElement("main", null, page)
        )
      ),
      {
        onError: (error) => {
          errors.push(error.name);
        }
      }
    );
    let html = "";
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
      html += chunk;
      suspended = false;
      pending.resolve();
    }

    assert.deepEqual(errors, mode === "failed" ? ["TypeError"] : []);
    assert.match(
      html,
      /<head><link rel="expect" href="#listing-intro" blocking="render"\/><\/head>/
    );
    assert.equal(html.match(/rel="expect"/g)?.length, 1);
    assert.equal(html.match(/id="listing-intro"/g)?.length, 1);
    const shell = html
      .match(/<main>(.*?)<\/main>/s)[1]
      .replace(/<!--.*?-->|<template.*?<\/template>/gs, "");
    const links = renderToStaticMarkup(
      React.createElement(DynamicLinkListList, tiles)
    );
    const content =
      mode === "ready"
        ? `${links}<aside><div>Products</div></aside>`
        : "<div>Cards</div>";
    assert.equal(
      shell,
      '<section class="relative flex flex-col gap-4 w-full">' +
        '<h1 class="text-4xl text-black font-bold select-none">Bowls</h1>' +
        '<p id="listing-intro" class="text-black text-opacity-70 text-sm font-normal">Listing summary</p>' +
        content +
        "</section>"
    );
    if (mode === "suspended") {
      assert.ok(html.indexOf(links) > html.indexOf("</main>"));
    }
    if (mode === "ready") {
      assert.equal(
        renderToStaticMarkup(React.cloneElement(page, { loading: true })),
        "<div>Cards</div>"
      );
    }
  });
}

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

test("the bowl type page has no tabs and no material scope for the filter", (t) => {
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
  assert.equal(
    wrapperScope(
      renderProductsPage(ProductsPage, props),
      WrapperProductWithFilter
    ).subtypes,
    undefined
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

test("bowl brand pages have no material tabs", (t) => {
  withWindow(t);
  const { BrandPage } = loadListing({
    urlFilters: { subtype: { slug: { in: ["sylikonovi"] } } }
  });
  const props = {
    label: "YAHYA",
    slugBrand: "yahya",
    category: "accessory",
    type: "chasha",
    loading: false
  };
  for (const extra of [{}, { subtype: "hlyniani" }]) {
    const html = renderToStaticMarkup(BrandPage({ ...props, ...extra }));
    assert.deepEqual(tabs(html), []);
    assert.doesNotMatch(html, /<menu/);
  }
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

const loadTypeRoute = (subtypeLogos) => {
  const operations = [];
  const answer = async ({ query }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    operations.push(name);
    if (name === "GetSubtypeLogos" && subtypeLogos) return subtypeLogos();
    if (name === "GetTypes") {
      return { data: { types: { data: [{ attributes: { logo: null } }] } } };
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

test("a type page links its sub-categories instead of brands", async () => {
  for (const [type, subtypes, withBrands] of [
    [
      "chasha",
      [
        { slug: "hlyniani", name: "Глиняні" },
        { slug: "elektronni", name: "Електронні" },
        { slug: "sylikonovi", name: "Силіконові" }
      ],
      false
    ],
    [
      "kolbi",
      [
        { slug: "pid-ushchilnyuvach", name: "Під ущільнювач" },
        { slug: "pid-rizbu-ta-klik", name: "Під різьбу та клік" }
      ],
      false
    ],
    ["mundshtuki", [], true],
    ["shlangi", [], true],
    ["kalaudi", [], true]
  ]) {
    const { operations, ProductsPage, route } = loadTypeRoute();
    const tree = await route.default({
      params: { locale: "uk", type },
      searchParams: {}
    });
    const grid = [tree.props.children]
      .flat()
      .find((child) => child?.type === ProductsPage);
    assert.equal(grid.props.subtypes, undefined, type);
    const tiles = grid.props.list.slice(0, subtypes.length);
    assert.deepEqual(
      tiles.map(({ id, attributes }) => ({ slug: id, name: attributes.name })),
      subtypes,
      type
    );
    assert.deepEqual(
      grid.props.list.slice(subtypes.length),
      withBrands ? [brand] : [],
      type
    );
    assert.equal(operations.includes("GetBrandsBySlugType"), withBrands, type);
    assert.equal(operations.includes("GetSubtypeLogos"), !withBrands, type);
    const html = renderToStaticMarkup(
      React.createElement(loadListing().DynamicLinkListList, {
        list: grid.props.list,
        type: grid.props.type,
        category: grid.props.category
      })
    );
    assert.deepEqual(
      hrefs(html).slice(0, subtypes.length),
      subtypes.map(({ slug }) => `/accessory/${type}/${slug}`),
      type
    );
    if (!withBrands) assert.doesNotMatch(html, /yahya|YAHYA/, type);
  }
});

const renderBowlChips = async (subtypeLogos) => {
  const { ProductsPage, route } = loadTypeRoute(subtypeLogos);
  const tree = await route.default({
    params: { locale: "uk", type: "chasha" },
    searchParams: {}
  });
  const grid = [tree.props.children]
    .flat()
    .find((child) => child?.type === ProductsPage);
  return renderToStaticMarkup(
    React.createElement(loadListing().DynamicLinkListList, {
      list: grid.props.list,
      type: grid.props.type,
      category: grid.props.category
    })
  );
};

const chipImages = (html) =>
  [...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((m) => m[1]);

test("the bowl material chips show their logos like the coal type chips", async () => {
  const logo = (slug, url) => ({
    attributes: { slug, logo: { data: url && { attributes: { url } } } }
  });
  const html = await renderBowlChips(async () => ({
    data: {
      subtypes: {
        data: [
          logo("hlyniani", "https://cdn.example/bowl-clay.svg"),
          logo("elektronni", "https://cdn.example/bowl-electronic.svg"),
          logo("sylikonovi", null)
        ]
      }
    }
  }));
  assert.deepEqual(chipImages(html), [
    "https://cdn.example/bowl-clay.svg",
    "https://cdn.example/bowl-electronic.svg"
  ]);
  assert.deepEqual(hrefs(html), [
    "/accessory/chasha/hlyniani",
    "/accessory/chasha/elektronni",
    "/accessory/chasha/sylikonovi"
  ]);
  assert.match(html, /Силіконові/);
});

test("the bowl material chips stay name-only when the logo query fails", async () => {
  const html = await renderBowlChips(async () => {
    throw new Error('Cannot query field "logo" on type "Subtype"');
  });
  assert.deepEqual(chipImages(html), []);
  assert.deepEqual(hrefs(html), [
    "/accessory/chasha/hlyniani",
    "/accessory/chasha/elektronni",
    "/accessory/chasha/sylikonovi"
  ]);
  for (const name of ["Глиняні", "Електронні", "Силіконові"]) {
    assert.match(html, new RegExp(name));
  }
});

const loadBrandRoute = () => {
  const requests = [];
  const answer = async ({ query, variables }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    requests.push({ name, variables });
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

test("a bowl brand page loads no materials", async () => {
  for (const type of ["chasha", "kolbi"]) {
    const { requests, BrandPage, route } = loadBrandRoute();
    const tree = await route.default({
      params: { locale: "uk", type, brand: "yahya" },
      searchParams: {}
    });
    const page = [tree.props.children]
      .flat()
      .find((child) => child?.type === BrandPage);
    assert.equal(page.props.subtypes, undefined, type);
    assert.deepEqual(
      requests.filter(({ name }) => name.includes("Subtypes")),
      [],
      type
    );
  }
});
