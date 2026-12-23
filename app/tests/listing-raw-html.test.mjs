import assert from "node:assert/strict";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToPipeableStream } = appRequire("react-dom/server");

const h = React.createElement;
// React streams a finished Suspense boundary out of order once the bytes already flushed plus the boundary pass a threshold.
const products = Array.from({ length: 24 }, (_, index) => ({
  id: String(index),
  description: "x".repeat(1000)
}));

// Listings pull molecules by path as well, so every one of them prints its text.
const Molecule = ({ intro }) => h("p", null, intro);

const load = createLoader({
  "@/componets/atoms": {
    Typography: ({ tag, text }) => h(tag, null, text)
  },
  "@/componets/molecules": new Proxy({}, { get: () => Molecule }),
  "@/componets/organisms": {
    Cards: () => h("div", { id: "skeleton" }),
    ProductSection: ({ data }) =>
      data.map(({ id, description }) =>
        h("a", { key: id, href: `/uk/coal/${id}` }, description)
      ),
    WrapperProductWithFilter: ({ children }) => children
  },
  "react-hot-toast": { error: () => {} },
  "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
  "next/navigation": { useSearchParams: () => new URLSearchParams() },
  "@/hooks": {
    useGetAllSearchParams: () => ({}),
    useProductListCache: () => ({
      updateCache: () => {},
      invalidateCache: () => {},
      getCacheKey: () => ""
    })
  },
  "@/hooks/useListPage": { useListPage: () => 1 },
  "@/hooks/usePageHref": { usePageHref: () => () => "" },
  "@/hooks/useRunQuery": { useRunQuery: () => async () => ({}) },
  "@/utils/helpers": { getLocale: ({ locale }) => locale }
});
const { buildListFilters, listKey } = load(
  resolve(src, "utils/catalog/filters.ts")
);

const streamedHtml = (element) =>
  new Promise((done, fail) => {
    const { pipe } = renderToPipeableStream(element, {
      onError: fail,
      onAllReady: () => done(text(pipe(new PassThrough())))
    });
  });

for (const [name, scope] of [
  ["ProductsPage", {}],
  ["BrandPage", { brandSlug: "yahya" }]
]) {
  test(`${name} streams its heading, intro and cards in order inside main`, async () => {
    const Page = load(resolve(src, `componets/pages/${name}.tsx`))[name];
    const filters = buildListFilters({
      category: "coal",
      ...scope,
      urlFilters: {}
    });
    const html = await streamedHtml(
      h(
        "main",
        null,
        h(Page, {
          label: "Coal",
          intro: "Coal for hookahs",
          category: "coal",
          list: null,
          slugBrand: scope.brandSlug,
          loading: false,
          initialList: {
            key: listKey("uk", filters, "recommended"),
            products,
            pagination: { page: 1, pageSize: 24, pageCount: 1, total: 24 }
          }
        })
      )
    );

    assert.equal(
      /<template id="B:|<div hidden id="S:|id="skeleton"/.test(html),
      false
    );
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    const positions = [
      "<h1",
      "Coal for hookahs",
      'href="/uk/coal/0"',
      'href="/uk/coal/23"'
    ].map((part) => main.indexOf(part));
    assert.ok(!positions.includes(-1));
    assert.deepEqual(
      positions,
      positions.toSorted((a, b) => a - b)
    );
  });
}

const loadSeo = createLoader({});
const { Head } = loadSeo(resolve(src, "componets/molecules/Head/index.tsx"));
const { productItemListJsonLd } = loadSeo(
  resolve(src, "utils/seo/itemListJsonLd.ts")
);
const listed = products.map((product) => ({
  ...product,
  attributes: {
    name: `Coal ${product.id}`,
    compositeId: `${product.id}-coal`,
    price: 500,
    numberOf: 1,
    category: { data: { attributes: { name: "coal" } } },
    type: { data: { attributes: { slugType: "kokosove" } } },
    brand: { data: { attributes: { slug: "yahya" } } },
    previewImage: { data: { attributes: { url: "https://cdn.test/1.webp" } } }
  }
}));

for (const [name, scope] of [
  ["ProductsPage", {}],
  ["BrandPage", { brandSlug: "yahya" }]
]) {
  test(`the ItemList placed after ${name} streams after its last card inside main`, async () => {
    const Page = load(resolve(src, `componets/pages/${name}.tsx`))[name];
    const filters = buildListFilters({
      category: "coal",
      ...scope,
      urlFilters: {}
    });
    const initialList = {
      key: listKey("uk", filters, "recommended"),
      products: listed,
      pagination: { page: 1, pageSize: 48, pageCount: 1, total: 24 }
    };
    const html = await streamedHtml(
      h(
        "main",
        null,
        h(Page, {
          label: "Coal",
          intro: "Coal for hookahs",
          category: "coal",
          list: null,
          slugBrand: scope.brandSlug,
          loading: false,
          initialList
        }),
        h(Head, { structuredData: productItemListJsonLd("uk", initialList) })
      )
    );

    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    const script = main.indexOf('<script type="application/ld+json">');
    const [, json] = main
      .slice(script)
      .match(/<script type="application\/ld\+json">(.*?)<\/script>/);
    assert.equal(JSON.parse(json).numberOfItems, 24);
    assert.ok(main.indexOf("Coal for hookahs") > 0);
    assert.ok(script > main.indexOf('href="/uk/coal/23"'));
    assert.ok(main.indexOf('href="/uk/coal/23"') > main.indexOf("<h1"));
  });
}

test("a Suspense boundary around the same list is streamed after main", async () => {
  const html = await streamedHtml(
    h(
      "main",
      null,
      h(
        React.Suspense,
        { fallback: h("div", { id: "skeleton" }) },
        products.map(({ id, description }) =>
          h("a", { key: id, href: `/uk/coal/${id}` }, description)
        )
      )
    )
  );

  assert.ok(html.includes('<div hidden id="S:'));
  assert.ok(html.indexOf('href="/uk/coal/0"') > html.indexOf("</main>"));
});

const FILTER = [
  {
    label: "Price",
    generalName: "price.between",
    generalTypeFields: "Slider",
    defaultValueDropdown: true,
    disabled: true,
    data: [{ min: 0, max: 10000 }]
  },
  {
    label: "Maker",
    generalName: "brand.slug.in",
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    data: [{ type: "Checkbox", label: "Retired maker", value: "retired" }]
  },
  {
    label: "Shaft material",
    generalName: "currentProduct.hookah.material.containsi",
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    data: [
      { type: "Checkbox", label: "Stainless steel", value: "stainless-steel" },
      { type: "Checkbox", label: "Wood", value: "wood" }
    ]
  }
];
const BRANDS = [
  { name: "Alpha Works", slug: "alpha" },
  { name: "Beta Works", slug: "beta" }
];

const loadWithFilter = () => {
  const filterQueries = [];
  const atoms = {
    Typography: ({ tag = "p", text, id }) => h(tag, { id }, text),
    Button: ({ children, full: _full, color: _color, ...props }) =>
      h("button", props, children),
    Icon: () => null
  };
  const organisms = {
    Cards: () => h("div", { id: "skeleton" }),
    ProductSection: ({ data }) =>
      data.map(({ id, description }) =>
        h("a", { key: id, href: `/uk/hookah/${id}` }, description)
      )
  };
  const load = createLoader({
    "@/componets/atoms": atoms,
    "@/componets/molecules": new Proxy({}, { get: () => Molecule }),
    "@/componets/organisms": organisms,
    "@apollo/client": {
      ...appRequire("@apollo/client"),
      useQuery: (_query, options) => {
        filterQueries.push(options);
        return { loading: !options.skip, data: undefined };
      }
    },
    "@/query/filter": { GET_FILTER_QUERY: {} },
    "./FilterSkeleton": {
      FilterSkeleton: () => h("div", { id: "filter-skeleton" })
    },
    "react-hot-toast": { error: () => {}, success: () => {} },
    "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(),
      usePathname: () => "/uk/hookah"
    },
    "@/hooks": {
      useGetAllSearchParams: () => ({}),
      useProductListCache: () => ({
        updateCache: () => {},
        invalidateCache: () => {},
        getCacheKey: () => ""
      }),
      useStores: () => ({ localization: { locale: "uk" } }),
      useURLParams: () => ({
        updateURLParams: () => {},
        updateURLParamsMany: () => {}
      })
    },
    "@/hooks/useListPage": { useListPage: () => 1 },
    "@/hooks/usePageHref": { usePageHref: () => () => "" },
    "@/hooks/useRunQuery": { useRunQuery: () => async () => ({}) },
    "@/utils/helpers": { getLocale: ({ locale }) => locale },
    "@/utils/navigation": {
      usePathname: () => "/hookah",
      useRouter: () => ({ push: () => {} })
    }
  });
  for (const name of [
    "WrapperProductWithFilter",
    "Filter",
    "StickyFilterBar",
    "ComponentsFilter"
  ]) {
    organisms[name] = load(
      resolve(src, `componets/organisms/${name}/index.tsx`)
    )[name];
  }
  for (const name of ["Checkbox", "FacetCount", "Portal"]) {
    atoms[name] = load(resolve(src, `componets/atoms/${name}/index.tsx`))[name];
  }
  const { buildListFilters, listKey } = load(
    resolve(src, "utils/catalog/filters.ts")
  );
  const renderPage = (name, props) =>
    streamedHtml(
      h(
        "main",
        null,
        h(load(resolve(src, `componets/pages/${name}.tsx`))[name], {
          label: "Hookahs",
          intro: "Hookahs for every table",
          category: "hookah",
          list: null,
          loading: false,
          initialList: {
            key: listKey(
              "uk",
              buildListFilters({
                category: "hookah",
                brandSlug: props.slugBrand,
                urlFilters: {}
              }),
              "recommended"
            ),
            products,
            pagination: { page: 1, pageSize: 48, pageCount: 1, total: 24 }
          },
          ...props
        })
      )
    );
  return { filterQueries, renderPage };
};

const mainOf = (html) =>
  html.slice(html.indexOf("<main"), html.indexOf("</main>"));
const occurrences = (html, part) => html.split(`>${part}<`).length - 1;

test("a listing given its filter streams the groups and options inside main", async () => {
  const { filterQueries, renderPage } = loadWithFilter();
  const html = await renderPage("ProductsPage", {
    defaultPageFilter: "hookah",
    initialFilter: { filter: FILTER, brands: BRANDS }
  });

  assert.equal(
    /<template id="B:|<div hidden id="S:|id="skeleton"|id="filter-skeleton"/.test(
      html
    ),
    false
  );
  const main = mainOf(html);
  for (const label of [
    "Price",
    "Maker",
    "Alpha Works",
    "Beta Works",
    "Shaft material",
    "Stainless steel",
    "Wood"
  ]) {
    assert.equal(occurrences(main, label), 1, label);
    assert.equal(occurrences(html, label), 1, label);
  }
  assert.equal(html.includes("Retired maker"), false);
  const positions = [
    "<h1",
    ">Shaft material<",
    'href="/uk/hookah/0"',
    'href="/uk/hookah/23"'
  ].map((part) => main.indexOf(part));
  assert.ok(!positions.includes(-1));
  assert.deepEqual(
    positions,
    positions.toSorted((a, b) => a - b)
  );
  assert.ok(filterQueries.length > 0);
  assert.ok(filterQueries.every(({ skip }) => skip === true));
});

test("a brand listing given its filter drops the brand group on the server", async () => {
  const { filterQueries, renderPage } = loadWithFilter();
  const main = mainOf(
    await renderPage("BrandPage", {
      slugBrand: "alpha",
      defaultPageFilter: "hookah:*",
      initialFilter: { filter: FILTER, brands: BRANDS }
    })
  );
  assert.equal(occurrences(main, "Shaft material"), 1);
  for (const label of ["Maker", "Alpha Works", "Retired maker"]) {
    assert.equal(main.includes(label), false, label);
  }
  assert.ok(filterQueries.every(({ skip }) => skip === true));
});

test("a listing without filter data keeps the skeleton and asks the browser query", async () => {
  const { filterQueries, renderPage } = loadWithFilter();
  const html = await renderPage("ProductsPage", {
    defaultPageFilter: "hookah"
  });
  assert.ok(html.includes('id="filter-skeleton"'));
  assert.equal(html.includes(">Shaft material<"), false);
  assert.ok(filterQueries.some(({ skip }) => !skip));
});
