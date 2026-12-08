import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

import {
  FIRST_ROWS,
  THIN_STOCK,
  fillRule,
  resolveSelection,
  selectionProblems
} from "./support/landing-selections.mjs";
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
    "alpha-hookah",
    "amy",
    "cascade",
    "dud",
    "easy-blow",
    "hi-tech",
    "hoob",
    "kaya",
    "khalil-mamoon",
    "khmara",
    "koress",
    "maklaud",
    "mamay-custom",
    "nube",
    "oduman",
    "paradise",
    "sky-hookah",
    "snake",
    "soft-smoke",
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

test("the fill-up never makes a selection longer than its own list", () => {
  const fill = Array.from({ length: 10 }, (_, index) => card(10 + index));
  assert.deepEqual(
    odIdsOf(orderSelection([1, 2, 3, 4], [card(1)], fill)),
    [1, 10, 11, 12]
  );
  const long = Array.from({ length: 30 }, (_, index) => index + 1);
  assert.equal(
    orderSelection(
      long,
      long.map((id) => card(id)),
      fill
    ).length,
    SELECTION_SIZE
  );
});

// Reading a selection

const { memoizeInRender } = createLoader({})(
  resolve(src, "lib/catalogRead.ts")
);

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
      markCatalogDegraded: () => degraded.push(true),
      memoizeInRender
    }
  })(resolve(src, "lib/landingSelection.ts"));

const withRenderStore = async (run) => {
  const previous = globalThis.fetch.__nextGetStaticStore;
  const store = {};
  globalThis.fetch.__nextGetStaticStore = () => ({ getStore: () => store });
  try {
    return await run();
  } finally {
    if (previous) globalThis.fetch.__nextGetStaticStore = previous;
    else delete globalThis.fetch.__nextGetStaticStore;
  }
};

const landingOf = (section, slug) => registry.catalogLandingOf(section, slug);

const REJECTED = {
  graphQLErrors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
};

test("a selection is read with the catalog list tag and the query its parts need", async (t) => {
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

test("a page and its metadata read a selection once and report a thin one once", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("hookah", "kyiv");
  const ids = landing.selection.products.map(({ id }) => id);
  const calls = [];
  const { getLandingSelection } = loadReader({
    calls,
    answer: () => ({
      picked: { data: ids.slice(0, 3).map((id) => card(id)) },
      fill: { data: [] }
    })
  });
  await withRenderStore(async () => {
    const [page, metadata] = await Promise.all([
      getLandingSelection("uk", landing, {}),
      getLandingSelection("uk", landing, {})
    ]);
    assert.equal(page, metadata);
    assert.equal((await getLandingSelection("uk", landing)).length, 3);
    await getLandingSelection("ru", landing);
  });
  assert.equal(calls.length, 2);
  assert.equal(warnings.mock.callCount(), 2);
  await withRenderStore(() => getLandingSelection("uk", landing));
  assert.equal(calls.length, 3);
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

test("a rejected fill-up falls back to the listed products, and other failures fail the render", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("swipe", "odesa");
  const ids = landing.selection.products.map(({ id }) => id);
  const calls = [];
  const degraded = [];
  const fillRejected = loadReader({
    calls,
    degraded,
    answer: ({ variables }) => {
      if (variables.fill) throw REJECTED;
      return { picked: { data: ids.map((id) => card(id)) } };
    }
  });
  assert.deepEqual(
    odIdsOf(await fillRejected.getLandingSelection("uk", landing)),
    ids
  );
  assert.deepEqual(
    calls.map(({ query }) => operationOf(query)),
    ["GetLandingSelection", "GetLandingPicks"]
  );
  assert.equal(degraded.length, 0);
  assert.match(
    String(warnings.mock.calls[0].arguments[0]),
    /fill-up of tobacco\/swipe\/odesa/
  );

  const allRejected = loadReader({
    degraded,
    answer: () => {
      throw REJECTED;
    }
  });
  assert.deepEqual(await allRejected.getLandingSelection("uk", landing), []);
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

test("a tracked city URL waits for its selection only as long as a listing does", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const landing = landingOf("hookah", "lviv");
  const ids = landing.selection.products.map(({ id }) => id);
  let hang = false;
  const degraded = [];
  const { getLandingSelection } = loadReader({
    degraded,
    answer: () =>
      hang
        ? new Promise(() => {})
        : {
            picked: { data: ids.map((id) => card(id)) },
            fill: { data: [] }
          }
  });
  const tracked = () => ({ utm_source: "news" });
  const late = async (locale, searchParams) => {
    const pending = getLandingSelection(locale, landing, searchParams);
    await Promise.resolve();
    t.mock.timers.tick(3000);
    return pending;
  };

  hang = true;
  assert.deepEqual(await late("ru", tracked()), []);
  assert.equal(degraded.length, 1);

  hang = false;
  assert.deepEqual(
    odIdsOf(await getLandingSelection("uk", landing, tracked())),
    ids
  );
  hang = true;
  assert.deepEqual(odIdsOf(await late("uk", tracked())), ids);
  assert.equal(degraded.length, 2);

  const clean = getLandingSelection("uk", landing, {});
  await Promise.resolve();
  t.mock.timers.tick(40_000);
  await assert.rejects(clean, /timed out/);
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
        memoizeInRender,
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

// City names inside delivery sentences

const CITY_FORMS_OF = {
  uk: {
    name: [
      "Київ",
      "Харків",
      "Львів",
      "Одеса",
      "Дніпро",
      "Запоріжжя",
      "Вінниця",
      "Житомир",
      "Хмельницький",
      "Полтава",
      "Черкаси",
      "Рівне"
    ],
    to: [
      "Київ",
      "Харків",
      "Львів",
      "Одесу",
      "Дніпро",
      "Запоріжжя",
      "Вінницю",
      "Житомир",
      "Хмельницький",
      "Полтаву",
      "Черкаси",
      "Рівне"
    ],
    of: [
      "Києва",
      "Харкова",
      "Львова",
      "Одеси",
      "Дніпра",
      "Запоріжжя",
      "Вінниці",
      "Житомира",
      "Хмельницького",
      "Полтави",
      "Черкас",
      "Рівного"
    ]
  },
  ru: {
    name: [
      "Киев",
      "Харьков",
      "Львов",
      "Одесса",
      "Днепр",
      "Запорожье",
      "Винница",
      "Житомир",
      "Хмельницкий",
      "Полтава",
      "Черкассы",
      "Ровно"
    ],
    to: [
      "Киев",
      "Харьков",
      "Львов",
      "Одессу",
      "Днепр",
      "Запорожье",
      "Винницу",
      "Житомир",
      "Хмельницкий",
      "Полтаву",
      "Черкассы",
      "Ровно"
    ],
    of: [
      "Киева",
      "Харькова",
      "Львова",
      "Одессы",
      "Днепра",
      "Запорожья",
      "Винницы",
      "Житомира",
      "Хмельницкого",
      "Полтавы",
      "Черкасс",
      "Ровно"
    ]
  }
};

const AND = { uk: "та", ru: "и" };

test("every city has its name in the nominative, accusative and genitive in both languages", () => {
  for (const locale of LOCALES) {
    assert.equal(messages[locale].CityLandings.and, AND[locale]);
    for (const section of SECTIONS) {
      for (const form of ["name", "to", "of"]) {
        assert.deepEqual(
          CITY_SLUGS.map((city) => textsOf(locale, section, city)[form]),
          CITY_FORMS_OF[locale][form],
          `${locale} ${section} ${form}`
        );
      }
      for (const city of CITY_SLUGS) {
        assert.equal(textsOf(locale, section, city).anchor, undefined, city);
      }
      const { all, lead, heading } = messages[locale].CityLandings[section];
      assert.equal(typeof all, "string");
      assert.equal(lead, undefined);
      assert.equal(heading, undefined);
    }
  }
  assert.equal(messages.uk.Hookah.Main.cityLinks, undefined);
});

const { cityListMarkdown, fillCityList } = createLoader({})(
  resolve(src, "utils/catalog/cityListText.ts")
);

test("a city list joins its last city with the conjunction and drops its sentence when empty", () => {
  const link = (name) => ({ href: `/uk/hookah/${name}`, name });
  assert.equal(cityListMarkdown([link("a")], "та"), "[a](/uk/hookah/a)");
  assert.equal(
    cityListMarkdown([link("a"), link("b")], "та"),
    "[a](/uk/hookah/a) та [b](/uk/hookah/b)"
  );
  assert.equal(
    cityListMarkdown([link("a"), link("b"), link("c")], "и"),
    "[a](/uk/hookah/a), [b](/uk/hookah/b) и [c](/uk/hookah/c)"
  );
  const text = "First one. Sent to {cities} today. For {citiesOf} too. Last.";
  assert.equal(
    fillCityList(text, { cities: "X", citiesOf: "Y" }),
    "First one. Sent to X today. For Y too. Last."
  );
  assert.equal(
    fillCityList(text, { cities: "", citiesOf: "" }),
    "First one. Last."
  );
  assert.equal(
    fillCityList("Shipped to {cities}.", { cities: "", citiesOf: "" }),
    ""
  );
});

const markdownLinks = (text) =>
  [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, name, href]) => [
    href,
    name
  ]);

const cityLinksOf = (locale, section, form, cities = CITY_SLUGS) =>
  cities.map((city) => [
    `/${locale}/${LANDING_SECTIONS[section].path}/${city}`,
    textsOf(locale, section, city)[form]
  ]);

const cityPart = (text, section) =>
  markdownLinks(text).filter(([href]) =>
    new RegExp(
      `^/(uk|ru)/${LANDING_SECTIONS[section].path}/(${CITY_SLUGS.join("|")})$`
    ).test(href)
  );

const cityList = (locale, links) =>
  links
    .map(([href, name]) => `[${name}](${href})`)
    .join(", ")
    .replace(/, (?=[^,]*$)/, ` ${AND[locale]} `);

const withIndexable = (section, cities) => (code, options) =>
  runInThisContext(
    options.filename.endsWith(`${sep}catalogLandings.ts`)
      ? code.replace(
          new RegExp(
            `(${section}: \\{[\\s\\S]*?cities: (?:exports\\.)?CITY_SLUGS)(,\\s*indexable: (?:exports\\.)?CITY_SLUGS)?`
          ),
          `$1, indexable: ${JSON.stringify(cities)}`
        )
      : code,
    options
  );

const HomePage = () => null;

const loadHome = (transform) =>
  createLoader(
    {
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/pages": { HomePage },
      "@/lib/server": {
        getCachedQuery: async () => ({ loading: false, data: {} })
      },
      "next-intl/server": {
        ...translations,
        unstable_setRequestLocale: () => {}
      }
    },
    transform
  )(join(src, "app/[locale]/page.tsx"));

const loadTobacco = (transform) =>
  createLoader(
    {
      "@/componets/molecules/Breadcrumb": { Breadcrumb },
      "@/componets/molecules/Head": { Head },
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
    },
    transform
  )(join(src, "app/[locale]/tobacco/page.tsx"));

const faqWithCities = (faq, section) =>
  faq.filter(({ subtitle }) => cityPart(subtitle, section).length);

test("home names hookah cities inside its delivery answer below the products, with no list of its own", async () => {
  const page = loadHome();
  const hrefs = {};
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale } });
    assert.deepEqual(
      elements(tree)
        .map(({ type }) => type)
        .slice(1),
      [HomePage, SectionFAQ]
    );
    const { faq } = find(tree, SectionFAQ).props;
    const source = messages[locale].Home.Main.faq;
    assert.equal(faq.length, source.length);
    const [delivery, ...others] = faqWithCities(faq, "hookah");
    assert.equal(others.length, 0);
    assert.equal(
      delivery.title,
      source.find(({ subtitle }) => subtitle.includes("{cities}")).title
    );
    assert.deepEqual(
      cityPart(delivery.subtitle, "hookah"),
      cityLinksOf(locale, "hookah", "to")
    );
    assert.ok(
      delivery.subtitle.includes(
        cityList(locale, cityLinksOf(locale, "hookah", "to"))
      )
    );
    for (const [, name] of cityPart(delivery.subtitle, "hookah")) {
      assert.doesNotMatch(name, /^(Купити|Купить)\s/);
    }
    assert.ok(!faq.some(({ subtitle }) => subtitle.includes("{")));
    hrefs[locale] = markdownLinks(delivery.subtitle).map(([href]) =>
      href.replace(/^\/(uk|ru)\//, "/")
    );
  }
  assert.deepEqual(hrefs.ru, hrefs.uk);
});

test("/tobacco names Swipe cities inside one FAQ answer below the products and in its structured data", async () => {
  const page = loadTobacco();
  const hrefs = {};
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale }, searchParams: {} });
    assert.deepEqual(
      elements(tree).map(({ type }) => type),
      [Head, Breadcrumb, ProductsPage, SectionFAQ]
    );
    const { faq } = find(tree, SectionFAQ).props;
    const [answer, ...others] = faqWithCities(faq, "swipe");
    assert.equal(others.length, 0);
    assert.deepEqual(
      cityPart(answer.subtitle, "swipe"),
      cityLinksOf(locale, "swipe", "to")
    );
    assert.ok(
      markdownLinks(answer.subtitle).some(
        ([href]) => href === `/${locale}/delivery-payment`
      )
    );
    const schema = find(tree, Head).props.structuredData;
    const text = schema.mainEntity.map(
      ({ acceptedAnswer }) => acceptedAnswer.text
    );
    assert.ok(!text.join(" ").includes("{"));
    assert.ok(text.join(" ").includes(CITY_FORMS_OF[locale].to.at(-1)));
    assert.ok(!text.join(" ").includes("](/"));
    hrefs[locale] = markdownLinks(answer.subtitle).map(([href]) =>
      href.replace(/^\/(uk|ru)\//, "/")
    );
  }
  assert.deepEqual(hrefs.ru, hrefs.uk);
});

test("a city closed to indexing drops out of the home and /tobacco sentences, which stay whole", async () => {
  const home = loadHome(withIndexable("hookah", ["kyiv", "lviv"]));
  const tobacco = loadTobacco(withIndexable("swipe", ["odesa"]));
  for (const locale of LOCALES) {
    const [delivery] = faqWithCities(
      find(await home.default({ params: { locale } }), SectionFAQ).props.faq,
      "hookah"
    );
    const pair = cityLinksOf(locale, "hookah", "to", ["kyiv", "lviv"]);
    assert.deepEqual(cityPart(delivery.subtitle, "hookah"), pair);
    assert.ok(delivery.subtitle.includes(`${cityList(locale, pair)}.`));
    const [answer] = faqWithCities(
      find(
        await tobacco.default({ params: { locale }, searchParams: {} }),
        SectionFAQ
      ).props.faq,
      "swipe"
    );
    const one = cityLinksOf(locale, "swipe", "to", ["odesa"]);
    assert.deepEqual(cityPart(answer.subtitle, "swipe"), one);
    assert.ok(answer.subtitle.includes(` ${cityList(locale, one)}.`));
  }
});

test("a FAQ given its answers renders them as paragraphs with plain links", async () => {
  const { createComponent } = createLoader({})(
    resolve(src, "utils/helpers/createComponent.helper.tsx")
  );
  const { SectionFAQ: RealFAQ } = createLoader({
    "@/utils/helpers": { createComponent, getLocale: ({ locale }) => locale },
    "next-intl/server": {
      getTranslations: async () =>
        Object.assign(() => "FAQ", {
          raw: () => [{ title: "Raw", subtitle: "Raw" }]
        })
    }
  })(resolve(src, "componets/organisms/SectionFAQ/index.tsx"));
  const subtitle = `Shipped to ${cityList("uk", cityLinksOf("uk", "hookah", "to"))}.`;
  const html = renderToStaticMarkup(
    await RealFAQ({
      nameTranslations: "FAQ",
      faq: [{ title: "Delivery", subtitle }],
      params: { locale: "uk" }
    })
  );
  assert.doesNotMatch(html, />Raw</);
  const paragraph = html.match(/<p[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.deepEqual(
    [...paragraph.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(
      ([, href, name]) => [href, name]
    ),
    cityLinksOf("uk", "hookah", "to")
  );
  assert.doesNotMatch(html, /<nav|<ul|title=/);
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

test("a rejected fill-up counts that city by its listed products and keeps every other total", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const { landingTotalsVariables } = createLoader({})(
    resolve(src, "query/landingTotals.ts")
  );
  const seen = [];
  const { fetchLandingTotals } = createLoader({
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        seen.push(variables);
        const fills = Object.values(variables).some((filters) =>
          JSON.stringify(filters)?.includes('"numberOf":{"gte"')
        );
        if (fills) throw REJECTED;
        return Object.fromEntries(
          CATALOG_LANDINGS.map((_, index) => [
            `l${index}`,
            { meta: { pagination: { total: index + 1 } } }
          ])
        );
      }
    }
  })(resolve(src, "lib/landingTotals.ts"));
  const totals = await fetchLandingTotals("uk", new AbortController().signal);
  assert.deepEqual(
    totals,
    Object.fromEntries(
      CATALOG_LANDINGS.map((landing, index) => [
        landingPath(landing),
        index + 1
      ])
    )
  );
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1], landingTotalsVariables("uk", { picksOnly: true }));
  CATALOG_LANDINGS.forEach((landing, index) => {
    const built = landingSelectionFilters(landing);
    assert.deepEqual(
      seen[1][`l${index}`],
      built ? built.picked : seen[0][`l${index}`],
      landingPath(landing)
    );
  });
  assert.equal(warnings.mock.callCount(), 1);
});

test("a city sitemap entry dates from its newest listed product, never before its last edit", () => {
  const { CITY_PAGES_EDITED_AT } = registry;
  const sitemapLandings = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const parentDate = new Date("2026-12-20T10:00:00.000Z");
  const index = { uk: new Map(), ru: new Map() };
  index.uk.set("hookah", parentDate);
  index.ru.set("hookah", parentDate);
  const totals = Object.fromEntries(
    CATALOG_LANDINGS.map((landing) => [landingPath(landing), 3])
  );
  const [kyivPick] = landingOf("hookah", "kyiv").selection.products;
  const stranger = 99999;
  const entries = sitemapLandings(index, { uk: totals, ru: totals }, [
    {
      attributes: {
        compositeId: `${kyivPick.id}-pick`,
        updatedAt: "2026-12-15T08:00:00.000Z",
        ruUpdatedAt: "2026-12-16T08:00:00.000Z"
      }
    },
    {
      attributes: {
        compositeId: `${stranger}-other`,
        updatedAt: "2026-12-30T08:00:00.000Z"
      }
    }
  ]);
  const dateOf = (locale, path) =>
    entries
      .find(({ url }) => url === `${BASE}/${locale}/${path}`)
      ?.lastModified?.toISOString();
  assert.equal(dateOf("uk", "hookah/kyiv"), "2026-12-15T08:00:00.000Z");
  assert.equal(dateOf("ru", "hookah/kyiv"), "2026-12-16T08:00:00.000Z");
  assert.equal(dateOf("uk", "hookah/lviv"), CITY_PAGES_EDITED_AT.toISOString());
  assert.equal(
    dateOf("uk", "hookah/kalyany-do-1500-hrn"),
    parentDate.toISOString()
  );
  const old = sitemapLandings(index, { uk: totals, ru: totals }, [
    {
      attributes: {
        compositeId: `${kyivPick.id}-pick`,
        updatedAt: "2020-01-01T00:00:00.000Z"
      }
    }
  ]);
  assert.equal(
    old
      .find(({ url }) => url === `${BASE}/uk/hookah/kyiv`)
      .lastModified.toISOString(),
    CITY_PAGES_EDITED_AT.toISOString()
  );
});

// Data, checked against the catalog the fixture recorded

const sameSet = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));
const overlap = (a, b) => a.filter((id) => b.includes(id)).length;
const recorded = (section, slug) => ({
  catalog: fixture.catalog[section],
  candidates: fixture.fills[section]?.[slug]?.candidates,
  parentFirstPage: fixture.parentFirstPage[section]
});
const resolved = (section, slug, locale) =>
  resolveSelection(landingOf(section, slug), recorded(section, slug), locale);

test("the fixture holds a recent catalog and a fill-up recording for every rule in the code", () => {
  assert.ok(Number.isFinite(Date.parse(fixture.recordedAt)));
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const fill = fixture.fills[section]?.[slug];
    const hint = `${section} ${slug}: run node tests/fixtures/landing-selections.mjs --city ${section}/${slug}`;
    if (!selection.fill?.length) {
      assert.equal(fill, undefined, hint);
      continue;
    }
    assert.deepEqual(fill?.rule, fillRule(landingOf(section, slug)), hint);
    for (const locale of LOCALES) {
      assert.ok(Array.isArray(fill.candidates[locale]), hint);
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

test("no city page opens with a product from its parent's first page", () => {
  for (const { section, slug } of SELECTION_LANDINGS) {
    for (const locale of LOCALES) {
      const parent = fixture.parentFirstPage[section][locale];
      const first = resolved(section, slug, locale).slice(0, FIRST_ROWS);
      assert.equal(first.length, FIRST_ROWS, `${section} ${slug} ${locale}`);
      assert.deepEqual(
        first.filter((id) => parent.includes(id)),
        [],
        `${section} ${slug} ${locale}`
      );
    }
  }
});

test("a city page keeps at least eight cards once its single-unit picks sell", () => {
  for (const { section, slug } of SELECTION_LANDINGS) {
    const landing = landingOf(section, slug);
    for (const locale of LOCALES) {
      const sold = resolveSelection(landing, recorded(section, slug), locale, {
        sold: true
      });
      assert.ok(
        sold.length >= MIN_SELECTION_SIZE,
        `${section} ${slug} ${locale}: ${sold.length}`
      );
    }
  }
  for (const slug of selectionCities("swipe")) {
    assert.ok(landingOf("swipe", slug).selection.fill?.length, slug);
  }
});

test("the fixture check reports what would break a city page", () => {
  const landing = landingOf("swipe", "poltava");
  const ids = landing.selection.products.map(({ id }) => id);
  const catalog = Object.fromEntries(
    ids.map((id) => [
      id,
      { name: `Pack ${id}`, brand: "swipe", units: { uk: 1, ru: 1 } }
    ])
  );
  catalog[ids[0]] = { ...catalog[ids[0]], units: { uk: 0, ru: 1 } };
  delete catalog[ids[1]].units.ru;
  const parentFirstPage = { uk: [ids[2]], ru: [ids[2]] };
  const { problems, warnings } = selectionProblems(landing, {
    catalog,
    candidates: { uk: [], ru: [] },
    parentFirstPage
  });
  const text = problems.join("\n");
  assert.match(text, new RegExp(`pick ${ids[0]} .* sold out in uk`));
  assert.match(text, new RegExp(`pick ${ids[1]} .* missing in ru`));
  assert.match(
    text,
    new RegExp(`cards ${ids[2]} \\(#\\d\\) are on the parent's first page`)
  );
  assert.match(text, /would show 0 cards once its single-unit picks sell/);
  assert.deepEqual(warnings, []);

  const hookah = landingOf("hookah", "kyiv");
  const [first] = hookah.selection.products;
  const thin = selectionProblems(hookah, {
    catalog: {
      [first.id]: {
        name: "Кальян Storm Mini",
        brand: "sunpipe",
        units: { uk: 5, ru: 5 }
      }
    },
    candidates: undefined,
    parentFirstPage: { uk: [], ru: [] }
  }).problems.join("\n");
  assert.match(thin, /excluded brand sunpipe/);
  assert.match(thin, /thin-stock line Storm hookahs/);
  assert.match(thin, /shows 0 cards/);
});

test("city selections differ from each other and from their section's first page", () => {
  for (const section of SECTIONS) {
    const cities = selectionCities(section);
    for (const locale of LOCALES) {
      const parent = fixture.parentFirstPage[section][locale];
      assert.equal(parent.length, SELECTION_SIZE, `${section} ${locale}`);
      const shown = Object.fromEntries(
        cities.map((city) => [city, resolved(section, city, locale)])
      );
      for (const city of cities) {
        const ids = shown[city];
        const label = `${section} ${city} ${locale}`;
        assert.ok(ids.length >= MIN_SELECTION_SIZE, label);
        assert.ok(ids.length <= SELECTION_SIZE, label);
        assert.ok(!sameSet(ids, parent), label);
        assert.ok(overlap(ids, parent) * 3 <= ids.length, label);
      }
      cities.forEach((a, index) => {
        for (const b of cities.slice(index + 1)) {
          assert.ok(
            !sameSet(shown[a], shown[b]),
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
      const shown = resolved("swipe", city, locale);
      for (const id of linked) {
        if (!(catalog[id]?.units[locale] > 0)) continue;
        assert.ok(shown.includes(id), `${city} ${locale} ${id}`);
      }
    }
  }
});
