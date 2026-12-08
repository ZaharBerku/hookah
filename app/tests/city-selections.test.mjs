import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { createTranslator } = appRequire("next-intl");
const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { print } = appRequire("graphql");
const { NextRequest } = appRequire("next/server");

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const SECTIONS = ["hookah", "swipe"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/landing-selections.json", import.meta.url))
);
const THIN_STOCK = JSON.parse(
  readFileSync(new URL("./fixtures/thin-stock-hookahs.json", import.meta.url))
).map(({ name, pattern }) => [name, new RegExp(pattern, "iu")]);

const registry = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const {
  CATALOG_LANDINGS,
  CITY_SLUGS,
  LANDING_SECTIONS,
  landingPath,
  landingSelectionFilters
} = registry;
const selections = createLoader({})(
  resolve(src, "utils/catalog/landingSelections.ts")
);
const {
  FILL_MIN_UNITS,
  MIN_SELECTION_SIZE,
  SELECTION_SIZE,
  orderSelection,
  selectionCountFilters,
  selectionFilters
} = selections;

const SELECTION_LANDINGS = CATALOG_LANDINGS.filter(
  ({ selection }) => selection
);
const selectionCities = (section) =>
  SELECTION_LANDINGS.filter((landing) => landing.section === section).map(
    ({ slug }) => slug
  );
const textsOf = (locale, section, city) =>
  section === "hookah"
    ? messages[locale].Hookah.Landings[city]
    : messages[locale].CityLandings.swipe.Cities[city];

const card = (odId, category = "hookah") => ({
  id: String(odId),
  attributes: {
    odId,
    compositeId: `${odId}-product`,
    name: `Product ${odId}`,
    category: { data: { attributes: { name: category } } },
    brand: { data: { attributes: { slug: "brand", name: "Brand" } } }
  }
});
const odIdsOf = (products) => products.map(({ attributes }) => attributes.odId);
const operationOf = (query) =>
  query.definitions.find(({ kind }) => kind === "OperationDefinition").name
    .value;
const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

// Registry

test("every hookah and Swipe city page declares its own selection", () => {
  for (const section of SECTIONS) {
    assert.deepEqual(selectionCities(section), [...CITY_SLUGS], section);
  }
  assert.deepEqual(
    CATALOG_LANDINGS.filter(({ city, selection }) => !city && selection),
    []
  );
  assert.deepEqual(
    CATALOG_LANDINGS.filter(
      ({ section, selection }) => section === "bong" && selection
    ),
    []
  );
});

test("a selection lists at most 24 distinct products and fills up only by product fields", () => {
  const sortOptions = createLoader({})(
    resolve(src, "utils/catalog/sort.ts")
  ).SORT_OPTIONS;
  const { FILTER_FIELDS } = createLoader({})(
    resolve(src, "utils/catalog/filters.ts")
  );
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const ids = selection.products.map(({ id }) => id);
    assert.ok(ids.length <= SELECTION_SIZE, `${section} ${slug}`);
    assert.equal(new Set(ids).size, ids.length, `${section} ${slug}`);
    assert.ok(
      ids.every((id) => Number.isInteger(id) && id > 0),
      `${section} ${slug}`
    );
    assert.ok(ids.length || selection.fill?.length, `${section} ${slug}`);
    for (const { field } of selection.fill ?? []) {
      assert.ok(FILTER_FIELDS.has(field.split(".")[0]), field);
    }
    if (selection.fillSort) {
      assert.ok(sortOptions.includes(selection.fillSort), selection.fillSort);
    }
  }
});

test("selection filters keep products in stock, in their section and away from unpromoted brands", () => {
  const base = { category: { name: { eq: "hookah" } } };
  const built = selectionFilters(
    {
      products: [
        { id: 7, name: "Seven" },
        { id: 3, name: "Three" }
      ],
      fill: [
        { field: "price", operator: "gte", value: 5000 },
        {
          field: "currentProduct.hookah.height",
          operator: "eq",
          value: "from55"
        }
      ],
      fillSort: "cheap"
    },
    base,
    ["sunpipe"]
  );
  const shared = [
    base,
    { numberOf: { gt: 0 } },
    { brand: { slug: { notIn: ["sunpipe"] } } }
  ];
  assert.deepEqual(built.ids, [7, 3]);
  assert.deepEqual(built.picked, {
    and: [...shared, { odId: { in: [7, 3] } }]
  });
  assert.deepEqual(built.fill, {
    and: [
      ...shared,
      { numberOf: { gte: FILL_MIN_UNITS } },
      { price: { gte: 5000 } },
      { currentProduct: { hookah: { height: { eq: "from55" } } } },
      { odId: { notIn: [7, 3] } }
    ]
  });
  assert.deepEqual(built.sort, ["price:asc", "createdAt:desc"]);
  assert.deepEqual(selectionCountFilters(built), {
    or: [built.picked, built.fill]
  });

  const listed = selectionFilters({ products: [{ id: 1, name: "One" }] }, base);
  assert.equal(listed.fill, null);
  assert.deepEqual(listed.picked, {
    and: [base, { numberOf: { gt: 0 } }, { odId: { in: [1] } }]
  });
  assert.deepEqual(selectionCountFilters(listed), listed.picked);

  for (const landing of SELECTION_LANDINGS) {
    const { picked, fill } = landingSelectionFilters(landing);
    const section = LANDING_SECTIONS[landing.section];
    for (const part of [picked, fill].filter(Boolean)) {
      assert.deepEqual(part.and[0].category, {
        name: { eq: section.category }
      });
      if (section.brandSlug) {
        assert.deepEqual(part.and[0].brand, {
          slug: { eq: section.brandSlug }
        });
      }
      assert.deepEqual(part.and[1], { numberOf: { gt: 0 } });
      if (section.excludedBrands) {
        assert.deepEqual(part.and[2], {
          brand: { slug: { notIn: [...section.excludedBrands] } }
        });
      }
    }
  }
  assert.deepEqual([...LANDING_SECTIONS.hookah.excludedBrands].sort(), [
    "2x2-hookah",
    "sunpipe",
    "t-hookah"
  ]);
});

test("a selection shows its listed products in order, skips sold-out ones and fills up to 24", () => {
  const ids = [5, 1, 9, 4];
  assert.deepEqual(
    odIdsOf(orderSelection(ids, [card(1), card(4), card(5)], [card(20)])),
    [5, 1, 4, 20]
  );
  assert.deepEqual(
    odIdsOf(orderSelection(ids, [card(9), card(77)], [card(9), card(30)])),
    [9, 30]
  );
  const many = Array.from({ length: 30 }, (_, index) => card(100 + index));
  assert.equal(orderSelection([], [], many).length, SELECTION_SIZE);
  assert.deepEqual(orderSelection(ids), []);
});

// Reading a selection

const loadReader = ({ answer, degraded = [], calls = [] }) =>
  createLoader({
    "@/lib/server": {
      cachedQuery: async (request) => {
        calls.push(request);
        return { data: await answer(request), loading: false };
      }
    },
    "@/lib/catalogRead": {
      LISTS_PAGE_TAG: "catalog:lists",
      markCatalogDegraded: () => degraded.push(true)
    }
  })(resolve(src, "lib/landingSelection.ts"));

const landingOf = (section, slug) => registry.catalogLandingOf(section, slug);

test("a selection is read once per page with the catalog list tag and the query its parts need", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const landing of SELECTION_LANDINGS) {
    const calls = [];
    const { getLandingSelection } = loadReader({
      calls,
      answer: ({ variables }) => ({
        ...(variables.picked
          ? {
              picked: {
                data: pickedIds(variables.picked).map((id) => card(id))
              }
            }
          : {}),
        ...(variables.fill ? { fill: { data: [] } } : {})
      })
    });
    const products = await getLandingSelection("ru", landing);
    const { ids, picked, fill, sort } = landingSelectionFilters(landing);
    assert.deepEqual(odIdsOf(products), ids.slice(0, SELECTION_SIZE));
    assert.equal(calls.length, 1);
    const [{ query, variables, pageTags }] = calls;
    assert.deepEqual(pageTags, ["catalog:lists"]);
    assert.equal(
      operationOf(query),
      picked && fill
        ? "GetLandingSelection"
        : picked
          ? "GetLandingPicks"
          : "GetLandingFill"
    );
    assert.deepEqual(variables, {
      locale: "ru",
      ...(picked ? { picked } : {}),
      ...(fill ? { fill, sort } : {})
    });
  }
});

test("an empty selection keeps its page only briefly and a thin one is reported", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("hookah", "kyiv");
  const ids = landing.selection.products.map(({ id }) => id);
  const read = async (count, fill = []) => {
    const degraded = [];
    const { getLandingSelection } = loadReader({
      degraded,
      answer: () => ({
        picked: { data: ids.slice(0, count).map((id) => card(id)) },
        fill: { data: fill.map((id) => card(id)) }
      })
    });
    const products = await getLandingSelection("uk", landing);
    return { products: odIdsOf(products), degraded: degraded.length };
  };

  assert.deepEqual(await read(0), { products: [], degraded: 1 });
  assert.equal(warnings.mock.callCount(), 0);
  const thin = await read(MIN_SELECTION_SIZE - 1);
  assert.equal(thin.products.length, MIN_SELECTION_SIZE - 1);
  assert.equal(thin.degraded, 0);
  assert.equal(warnings.mock.callCount(), 1);
  const filled = await read(2, [501, 502, 503, 504, 505, 506]);
  assert.deepEqual(filled.products, [
    ...ids.slice(0, 2),
    501,
    502,
    503,
    504,
    505,
    506
  ]);
  assert.equal(warnings.mock.callCount(), 1);
});

test("a selection the CMS rejects lists nothing, and other failures fail the render", async (t) => {
  t.mock.method(console, "warn", () => {});
  const landing = landingOf("swipe", "odesa");
  const degraded = [];
  const rejecting = loadReader({
    degraded,
    answer: () => {
      throw {
        graphQLErrors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
      };
    }
  });
  assert.deepEqual(await rejecting.getLandingSelection("uk", landing), []);
  assert.equal(degraded.length, 1);
  const failing = loadReader({
    answer: () => {
      throw new Error("socket hang up");
    }
  });
  await assert.rejects(
    failing.getLandingSelection("uk", landing),
    /socket hang up/
  );
});

test("the selection queries are only read on the server and ask for the product cards", () => {
  const queries = createLoader({})(resolve(src, "query/landingSelection.ts"));
  const { findAllowedGraphqlOperation } = createLoader({})(
    resolve(src, "lib/graphqlAllowlist.ts")
  );
  for (const [name, aliases] of [
    ["GET_LANDING_PICKS_QUERY", ["picked"]],
    ["GET_LANDING_FILL_QUERY", ["fill"]],
    ["GET_LANDING_SELECTION_QUERY", ["picked", "fill"]]
  ]) {
    const text = print(queries[name]);
    assert.deepEqual(
      [...text.matchAll(/^ {2}(\w+): products_connection/gm)].map(
        ([, alias]) => alias
      ),
      aliases,
      name
    );
    assert.match(text, /\.\.\.ProductCard/);
    assert.match(text, /pagination: \{limit: 24\}/);
    assert.equal(findAllowedGraphqlOperation(text, {}), null, name);
  }
});

// Pages

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;
const LandingSelection = () => null;

const translations = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
};

const stocked =
  (inStock = true) =>
  ({ variables }) => ({
    data: {
      ...(variables.picked
        ? {
            picked: {
              data: inStock
                ? pickedIds(variables.picked).map((id) => card(id))
                : []
            }
          }
        : {}),
      ...(variables.fill
        ? { fill: { data: inStock ? [card(9001), card(9002)] : [] } }
        : {})
    }
  });

const loadCityRoute = (section, city, answer = stocked()) => {
  const stubs = {
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/LandingSelection": { LandingSelection },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "next-intl/server": translations,
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      }
    },
    "@/lib/server": {
      cachedQuery: async (request) => {
        assert.match(operationOf(request.query), /^GetLanding/);
        return answer(request);
      }
    }
  };
  const module = createLoader(stubs)(
    resolve(
      src,
      "app/[locale]",
      LANDING_SECTIONS[section].path,
      city,
      "page.tsx"
    )
  );
  return { Page: module.default, generateMetadata: module.generateMetadata };
};

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const elements = (tree) => [tree.props.children].flat(Infinity).filter(Boolean);
const find = (tree, type) =>
  elements(tree).find((element) => element.type === type);

const alternates = (locale, path) => ({
  canonical: `${BASE}/${locale}/${path}`,
  languages: {
    uk: `${BASE}/uk/${path}`,
    ru: `${BASE}/ru/${path}`,
    "x-default": `${BASE}/uk/${path}`
  }
});

const QUERIES = [
  {},
  { page: "2" },
  { page: "1" },
  { page: "abc" },
  { sort: "cheap" },
  { utm_source: "news", gclid: "x" },
  { "price.between": "1,2" }
];

for (const locale of LOCALES) {
  test(`city pages show their selection, then delivery, texts and FAQ, with no pages in ${locale}`, async (t) => {
    withBase(t);
    for (const { section, slug } of SELECTION_LANDINGS) {
      const texts = textsOf(locale, section, slug);
      const path = `${LANDING_SECTIONS[section].path}/${slug}`;
      const route = loadCityRoute(section, slug);
      for (const searchParams of QUERIES) {
        const params = { locale };
        const metadata = await route.generateMetadata({ params, searchParams });
        assert.equal(metadata.title, texts.Metadata.title, path);
        assert.equal(metadata.description, texts.Metadata.description, path);
        assert.deepEqual(metadata.alternates, alternates(locale, path), path);
        assert.equal(metadata.robots, undefined, path);
        assert.equal(metadata.openGraph.url, `${BASE}/${locale}/${path}`);

        const tree = await route.Page({ params, searchParams });
        assert.deepEqual(
          elements(tree).map(({ type }) => type),
          [Head, Breadcrumb, LandingSelection, SectionText, SectionFAQ],
          path
        );
        const { props } = find(tree, LandingSelection);
        assert.equal(props.label, texts.title);
        assert.deepEqual(props.all, {
          href: `/${locale}/${LANDING_SECTIONS[section].path}`,
          label: messages[locale].CityLandings[section].all
        });
        const listed = landingSelectionFilters(
          registry.catalogLandingOf(section, slug)
        );
        assert.deepEqual(
          odIdsOf(props.products),
          orderSelection(
            listed.ids,
            listed.ids.map((id) => card(id)),
            listed.fill ? [card(9001), card(9002)] : []
          ).map(({ attributes }) => attributes.odId)
        );
        assert.deepEqual(find(tree, SectionText).props.sections, [
          ...texts.delivery,
          ...texts.sections
        ]);
        assert.equal(
          find(tree, SectionFAQ).props.nameTranslations,
          `${LANDING_SECTIONS[section].namespace}.${slug}`
        );
        assert.equal(find(tree, SectionFAQ).props.title, texts.faqTitle, path);
        assert.equal(find(tree, Head).props.structuredData["@type"], "FAQPage");
      }
    }
  });

  test(`a city page with nothing in stock stays out of the index in ${locale}`, async (t) => {
    withBase(t);
    for (const { section, slug } of SELECTION_LANDINGS) {
      const route = loadCityRoute(section, slug, stocked(false));
      const metadata = await route.generateMetadata({
        params: { locale },
        searchParams: {}
      });
      assert.deepEqual(metadata.robots, { index: false, follow: true });
      const tree = await route.Page({ params: { locale }, searchParams: {} });
      assert.deepEqual(find(tree, LandingSelection).props.products, []);
    }
  });
}

const loadSelectionComponent = (links = []) =>
  createLoader({
    "next/link": ({ href, prefetch, className, children, ...rest }) => {
      links.push({ href, prefetch });
      return createElement("a", { href, className, ...rest }, children);
    },
    "next-intl": { useTranslations: () => (key) => key },
    // The stub answers every module of the atoms layer.
    "@/componets/atoms": {
      Button: ({ children, href }) =>
        createElement("button", { "data-href": href }, children),
      Icon: () => null,
      Typography: ({ tag, text }) => createElement(tag, null, text),
      colorClasses: { second: "border" }
    },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "../ProductList": {
      ProductList: ({ data }) =>
        createElement(
          "ul",
          null,
          data.map(({ attributes }) =>
            createElement(
              "li",
              {
                key: attributes.odId,
                "data-composite-id": attributes.compositeId
              },
              attributes.name
            )
          )
        )
    }
  })(resolve(src, "componets/organisms/LandingSelection/index.tsx"))
    .LandingSelection;

test("the selection grid has no pagination, no more button and links to its whole section", () => {
  const links = [];
  const LandingSelectionView = loadSelectionComponent(links);
  const products = Array.from({ length: 24 }, (_, index) => card(index + 1));
  const markup = renderToStaticMarkup(
    createElement(LandingSelectionView, {
      label: "Кальяни з доставкою в Київ",
      products,
      all: { href: "/uk/hookah", label: "Усі кальяни" }
    })
  );
  assert.match(markup, /<h1[^>]*>Кальяни з доставкою в Київ<\/h1>/);
  assert.equal(markup.match(/data-composite-id=/g).length, 24);
  assert.doesNotMatch(markup, /\?page=|<nav|Button\.More|<button/);
  assert.match(markup, /<a href="\/uk\/hookah"[^>]*>Усі кальяни<\/a>/);
  assert.ok(markup.indexOf("</ul>") < markup.indexOf('href="/uk/hookah"'));
  assert.deepEqual(links, [{ href: "/uk/hookah", prefetch: false }]);

  const empty = renderToStaticMarkup(
    createElement(LandingSelectionView, {
      label: "Swipe",
      products: [],
      all: { href: "/ru/tobacco/swipe", label: "Все смеси Swipe" }
    })
  );
  assert.match(empty, /Product\.isNotHave/);
  assert.match(empty, /<a href="\/ru\/tobacco\/swipe"/);
});

// Old page, sort and filter URLs

const loadMiddleware = (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return createLoader({})(join(src, "middleware.ts")).default;
};

test("old page, sort and filter URLs of a city page move permanently to the city page", async (t) => {
  const middleware = loadMiddleware(t);
  const origin = "https://store.example";
  for (const landing of SELECTION_LANDINGS) {
    for (const locale of LOCALES) {
      const path = `/${locale}/${landingPath(landing)}`;
      for (const [query, kept] of [
        ["?page=2", ""],
        ["?page=1", ""],
        ["?page=abc", ""],
        ["?page=", ""],
        ["?sort=cheap", ""],
        ["?page=3&sort=new", ""],
        ["?brand.slug.in=aroma&page=2", ""],
        ["?page=2&utm_source=news", "?utm_source=news"],
        ["?gclid=abc&page=4&utm_medium=cpc", "?gclid=abc&utm_medium=cpc"]
      ]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await middleware(
            new NextRequest(`${origin}${path}${query}`, { method })
          );
          assert.equal(response.status, 308, `${method} ${path}${query}`);
          assert.equal(
            response.headers.get("location"),
            `${origin}${path}${kept}`,
            `${path}${query}`
          );
        }
      }
      const clean = await middleware(new NextRequest(`${origin}${path}`));
      assert.equal(
        clean.headers.get("x-middleware-rewrite"),
        `${origin}/${locale}/cached-listing/${landingPath(landing)}`
      );
      const tracked = `${origin}${path}?utm_source=news`;
      const dynamic = await middleware(new NextRequest(tracked));
      assert.equal(dynamic.status, 200);
      assert.equal(dynamic.headers.get("x-middleware-rewrite"), tracked);
      const posted = await middleware(
        new NextRequest(`${origin}${path}?page=2`, { method: "POST" })
      );
      assert.notEqual(posted.status, 308);
    }
  }
});

test("parent categories and other landings keep their pages", async (t) => {
  const middleware = loadMiddleware(t);
  const origin = "https://store.example";
  for (const path of [
    "/uk/hookah?page=2",
    "/ru/hookah?sort=cheap",
    "/uk/tobacco/swipe?page=3",
    "/uk/hookah/kalyany-do-1500-hrn?page=2",
    "/ru/hookah/nerzhaviyucha-stal?sort=new",
    "/uk/bong/bonhy/kyiv?page=2",
    "/uk/hookah/kyiv/extra?page=2",
    "/uk/hookah/aroma?page=2"
  ]) {
    const response = await middleware(new NextRequest(`${origin}${path}`));
    assert.notEqual(response.status, 308, path);
  }
});

// Cached copies

test("every city page keeps its static copy, which renders the clean city page", () => {
  const { CACHED_LISTING_ROUTES, cachedListingPathname } = createLoader({})(
    join(src, "lib/cachedListing.ts")
  );
  for (const landing of SELECTION_LANDINGS) {
    const path = landingPath(landing);
    assert.ok(CACHED_LISTING_ROUTES.includes(path), path);
    for (const locale of LOCALES) {
      assert.equal(
        cachedListingPathname(`/${locale}/${path}`),
        `/${locale}/cached-listing/${path}`
      );
    }
    const copy = join(src, "app/[locale]/cached-listing", path, "page.tsx");
    assert.ok(existsSync(copy), copy);
    const source = readFileSync(copy, "utf8");
    assert.match(source, new RegExp(`from "@/app/\\[locale\\]/${path}/page";`));
    assert.match(source, /export default cachedListingPage\(Page\);/);
    assert.match(
      source,
      /export const generateMetadata = cachedListingMetadata\(pageMetadata\);/
    );
    assert.match(source, /export const revalidate = false;/);
  }
});

test("a static copy of a city page renders the same selection as the clean URL", async (t) => {
  withBase(t);
  const events = [];
  for (const { section, slug } of SELECTION_LANDINGS.slice(0, 4)) {
    const path = `${LANDING_SECTIONS[section].path}/${slug}`;
    const copy = createLoader({
      "@/componets/molecules/Head": { Head },
      "@/componets/molecules/Breadcrumb": { Breadcrumb },
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/organisms/SectionText": { SectionText },
      "@/componets/organisms/LandingSelection": { LandingSelection },
      "@/componets/pages/ProductsPage": { ProductsPage },
      "@/componets/pages/BrandPage": { BrandPage },
      "next-intl/server": {
        ...translations,
        unstable_setRequestLocale: () => {}
      },
      "next/navigation": {
        notFound: () => {
          throw NOT_FOUND;
        }
      },
      "@/lib/server": { cachedQuery: async (request) => stocked()(request) },
      "@/lib/catalogRead": {
        LISTS_PAGE_TAG: "catalog:lists",
        markCatalogDegraded: () => {},
        confirmCatalogRender: async () => events.push("confirm"),
        catalogNotFound: async () => {
          throw NOT_FOUND;
        }
      }
    })(join(src, "app/[locale]/cached-listing", path, "page.tsx"));
    const direct = loadCityRoute(section, slug);
    for (const locale of LOCALES) {
      const props = { params: { locale }, searchParams: { page: "2" } };
      const cached = find(await copy.default(props), LandingSelection).props;
      const clean = find(
        await direct.Page({ params: { locale }, searchParams: {} }),
        LandingSelection
      ).props;
      assert.deepEqual(odIdsOf(cached.products), odIdsOf(clean.products));
      assert.deepEqual(cached.all, clean.all);
      assert.deepEqual(
        (await copy.generateMetadata(props)).alternates,
        alternates(locale, path)
      );
    }
  }
  assert.ok(events.length > 0);
});

// City link blocks

const anchorPattern = {
  hookah: { uk: /^Купити кальян (у|в) \S/, ru: /^Купить кальян (в|во) \S/ },
  swipe: { uk: /^Купити Swipe (у|в) \S/, ru: /^Купить Swipe (в|во) \S/ }
};

test("city links read the buying phrase in the city's case from the translations", () => {
  for (const locale of LOCALES) {
    for (const section of SECTIONS) {
      const anchors = CITY_SLUGS.map(
        (city) => textsOf(locale, section, city).anchor
      );
      for (const anchor of anchors) {
        assert.match(anchor, anchorPattern[section][locale], anchor);
      }
      assert.equal(new Set(anchors).size, anchors.length);
      const { all, heading } = messages[locale].CityLandings[section];
      assert.equal(typeof all, "string");
      assert.equal(typeof heading, "string");
    }
    assert.equal(
      textsOf(locale, "hookah", "kyiv").anchor,
      {
        uk: "Купити кальян у Києві",
        ru: "Купить кальян в Киеве"
      }[locale]
    );
    assert.equal(
      textsOf(locale, "swipe", "odesa").anchor,
      {
        uk: "Купити Swipe в Одесі",
        ru: "Купить Swipe в Одессе"
      }[locale]
    );
    assert.equal(
      textsOf(locale, "hookah", "lviv").anchor,
      {
        uk: "Купити кальян у Львові",
        ru: "Купить кальян во Львове"
      }[locale]
    );
  }
  assert.equal(messages.uk.CityLandings.hookah.heading, "Кальяни за містами");
  assert.equal(messages.uk.CityLandings.swipe.heading, "Swipe за містами");
  assert.equal(messages.uk.CityLandings.hookah.all, "Усі кальяни");
  assert.equal(messages.uk.CityLandings.swipe.all, "Усі суміші Swipe");
});

const cityLinks = (locale, section) =>
  CITY_SLUGS.map((city) => ({
    href: `/${locale}/${LANDING_SECTIONS[section].path}/${city}`,
    name: textsOf(locale, section, city).anchor
  }));

const CityLinksBlock = () => null;

test("home links hookah and Swipe cities below its products, before its FAQ", async () => {
  const HomePage = () => null;
  const page = createLoader({
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/molecules/CityLinksBlock": { CityLinksBlock },
    "@/componets/pages": { HomePage },
    "@/lib/server": {
      getCachedQuery: async () => ({ loading: false, data: {} })
    },
    "next-intl/server": {
      ...translations,
      unstable_setRequestLocale: () => {}
    }
  })(join(src, "app/[locale]/page.tsx"));
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale } });
    const order = elements(tree).map(({ type }) => type);
    assert.deepEqual(order.slice(1), [HomePage, CityLinksBlock, SectionFAQ]);
    assert.deepEqual(find(tree, CityLinksBlock).props.blocks, [
      {
        heading: messages[locale].CityLandings.hookah.heading,
        links: cityLinks(locale, "hookah")
      },
      {
        heading: messages[locale].CityLandings.swipe.heading,
        links: cityLinks(locale, "swipe")
      }
    ]);
  }
});

test("/tobacco links Swipe cities below its products, before its FAQ", async () => {
  const page = createLoader({
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/CityLinksBlock": { CityLinksBlock },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "next-intl/server": translations,
    "@/lib/productList": {
      canonicalListPage: () => 1,
      getInitialProductList: async () => null
    },
    "@/lib/server": {
      getCachedQuery: async () => ({
        loading: false,
        data: { brands: { data: [] } }
      })
    }
  })(join(src, "app/[locale]/tobacco/page.tsx"));
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale }, searchParams: {} });
    const order = elements(tree).map(({ type }) => type);
    assert.deepEqual(order, [
      Head,
      Breadcrumb,
      ProductsPage,
      CityLinksBlock,
      SectionFAQ
    ]);
    assert.deepEqual(find(tree, CityLinksBlock).props.blocks, [
      {
        heading: messages[locale].CityLandings.swipe.heading,
        links: cityLinks(locale, "swipe")
      }
    ]);
  }
});

test("a city link block renders a heading over plain links that do not prefetch", () => {
  const seen = [];
  const { CityLinksBlock: Block } = createLoader({
    "next/link": ({ href, prefetch, className, children }) => {
      seen.push(prefetch);
      return createElement("a", { href, className }, children);
    }
  })(resolve(src, "componets/molecules/CityLinksBlock/index.tsx"));
  const markup = renderToStaticMarkup(
    createElement(Block, {
      blocks: [
        { heading: "Кальяни за містами", links: cityLinks("uk", "hookah") },
        undefined
      ]
    })
  );
  assert.match(markup, /<h2[^>]*>Кальяни за містами<\/h2>/);
  assert.match(markup, /<nav aria-label="Кальяни за містами" class="">/);
  assert.deepEqual(
    [...markup.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(
      ([, href, name]) => ({ href, name })
    ),
    cityLinks("uk", "hookah")
  );
  assert.ok(seen.every((prefetch) => prefetch === false));
  assert.equal(
    renderToStaticMarkup(createElement(Block, { blocks: [undefined] })),
    ""
  );
});

// Totals

test("sitemap and noindex totals count what a city selection can show", () => {
  const { landingTotalsVariables } = createLoader({})(
    resolve(src, "query/landingTotals.ts")
  );
  const variables = landingTotalsVariables("uk");
  CATALOG_LANDINGS.forEach((landing, index) => {
    if (!landing.selection) return;
    const built = landingSelectionFilters(landing);
    assert.deepEqual(
      variables[`l${index}`],
      selectionCountFilters(built),
      landingPath(landing)
    );
  });
});

// Data, checked against the catalog the fixture recorded

const sameSet = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));
const overlap = (a, b) => a.filter((id) => b.includes(id)).length;

test("the selection fixture was recorded from the selections in the code", () => {
  for (const section of SECTIONS) {
    assert.deepEqual(
      Object.keys(fixture.selections[section]).sort(),
      selectionCities(section).sort(),
      `${section}: run node tests/fixtures/landing-selections.mjs`
    );
    for (const slug of selectionCities(section)) {
      const landing = registry.catalogLandingOf(section, slug);
      assert.deepEqual(
        fixture.selections[section][slug].definition,
        JSON.parse(JSON.stringify(landing.selection)),
        `${section} ${slug}: run node tests/fixtures/landing-selections.mjs`
      );
    }
  }
});

test("every listed product exists in both locales, was in stock and is promoted", () => {
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const catalog = fixture.catalog[section];
    const excluded = LANDING_SECTIONS[section].excludedBrands ?? [];
    for (const { id, name } of selection.products) {
      const product = catalog[id];
      const label = `${section} ${slug} ${id} ${name}`;
      assert.ok(product, label);
      for (const locale of LOCALES) {
        assert.ok(product.units[locale] > 0, `${label} ${locale}`);
      }
      assert.ok(!excluded.includes(product.brand), label);
      if (section === "hookah") {
        assert.ok(product.units.uk >= FILL_MIN_UNITS, label);
        for (const [model, pattern] of THIN_STOCK) {
          assert.doesNotMatch(product.name, pattern, `${label} ${model}`);
        }
      }
    }
  }
});

test("city selections differ from each other and from their section's first page", () => {
  for (const section of SECTIONS) {
    const cities = selectionCities(section);
    for (const locale of LOCALES) {
      const parent = fixture.parentFirstPage[section][locale];
      assert.equal(parent.length, SELECTION_SIZE, `${section} ${locale}`);
      const resolved = Object.fromEntries(
        cities.map((city) => [
          city,
          fixture.selections[section][city].resolved[locale]
        ])
      );
      for (const city of cities) {
        const ids = resolved[city];
        const label = `${section} ${city} ${locale}`;
        assert.ok(ids.length >= MIN_SELECTION_SIZE, label);
        assert.ok(ids.length <= SELECTION_SIZE, label);
        assert.ok(!sameSet(ids, parent), label);
        assert.ok(overlap(ids, parent) * 3 <= ids.length, label);
      }
      cities.forEach((a, index) => {
        for (const b of cities.slice(index + 1)) {
          assert.ok(
            !sameSet(resolved[a], resolved[b]),
            `${section} ${a} ${b} ${locale}`
          );
        }
      });
    }
  }
});

test("a Swipe city page shows every in-stock Swipe pack its text links", () => {
  const catalog = fixture.catalog.swipe;
  for (const locale of LOCALES) {
    for (const city of selectionCities("swipe")) {
      const text = JSON.stringify(textsOf(locale, "swipe", city));
      const linked = [
        ...text.matchAll(/\]\(\/(?:uk|ru)\/tobacco\/swipe\/(\d+)-[^)]*\)/g)
      ].map(([, id]) => Number(id));
      const shown = fixture.selections.swipe[city].resolved[locale];
      for (const id of linked) {
        if (!(catalog[id]?.units[locale] > 0)) continue;
        assert.ok(shown.includes(id), `${city} ${locale} ${id}`);
      }
    }
  }
});
