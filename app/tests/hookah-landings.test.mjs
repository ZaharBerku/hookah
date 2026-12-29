import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { redirectOf } from "./support/next-store.mjs";

const { createTranslator } = appRequire("next-intl");
const { print } = appRequire("graphql");
const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const loadSource = (path, stubs = {}) =>
  createLoader(stubs)(resolve(src, path));

const {
  CATALOG_LANDINGS: REGISTRY,
  catalogLandingOf,
  getCatalogLandingMessages,
  CITY_SLUGS,
  landingCities
} = loadSource("utils/catalog/catalogLandings.ts");
const HOOKAH_LANDINGS = REGISTRY.filter(({ section }) => section === "hookah");
const hookahLandingOf = (slug) => catalogLandingOf("hookah", slug);
const getHookahLandingMessages = (m, slug) =>
  getCatalogLandingMessages(m, "hookah", slug);
const SLUGS = HOOKAH_LANDINGS.map(({ slug }) => slug);
const HOOKAH_DIR = resolve(src, "app/[locale]/hookah");

const UP_TO_1500 = { field: "price", operator: "lte", value: 1500 };
const SHAFTS = { field: "name", operator: "containsi", value: "шахта" };
const STAINLESS = {
  field: "currentProduct.hookah.material",
  operator: "containsi",
  value: "stainless-steel"
};
const facet = (attribute, value) => ({
  field: `currentProduct.hookah.${attribute}`,
  operator: attribute === "material" ? "containsi" : "eq",
  value
});
const CLICK = facet("connectionType", "click");

test("the registry lists the price, material, height, connection and city hookah landings", () => {
  assert.deepEqual(
    HOOKAH_LANDINGS.map(({ slug, filter }) => [slug, filter]),
    [
      ["shakhty", SHAFTS],
      ["kalyany-dlia-domu", null],
      ["kalyany-do-1000-hrn", { field: "price", operator: "lte", value: 1000 }],
      ["kalyany-do-1500-hrn", UP_TO_1500],
      ["kalyany-do-3000-hrn", { field: "price", operator: "lte", value: 3000 }],
      ["nerzhaviyucha-stal", STAINLESS],
      ["aliuminii", facet("material", "anodized-aluminum")],
      ["derevo", facet("material", "wood")],
      ["poliatsetal", facet("material", "polyacetal")],
      ["plastyk", facet("material", "plastic")],
      ["kalyany-do-30-sm", facet("height", "to30")],
      ["kalyany-30-55-sm", facet("height", "from30-to55")],
      ["kalyany-vid-55-sm", facet("height", "from55")],
      ["kalyany-z-klik-zyednannyam", CLICK],
      ["kalyany-pid-ushchilnyuvach", facet("connectionType", "seal")],
      ...CITY_SLUGS.map((slug) => [slug, null])
    ]
  );
  assert.deepEqual([...landingCities("hookah")], CITY_SLUGS);
  assert.equal(new Set(SLUGS).size, SLUGS.length);
  assert.deepEqual(hookahLandingOf("kyiv").filter, null);
  for (const slug of ["unknown", "toString", "__proto__", "sklyani"]) {
    assert.equal(hookahLandingOf(slug), undefined, slug);
  }
});

test("the home selection lists known products within its own rule", () => {
  const { FILL_MIN_UNITS } = loadSource("utils/catalog/landingSelections.ts");
  const catalog = JSON.parse(
    readFileSync(
      new URL("./fixtures/city-selection-catalog.json", import.meta.url)
    )
  );
  const known = new Map(
    catalog.sections.hookah.map((item) => [item.odId, item])
  );
  const { city, filter, selection } = hookahLandingOf("kalyany-dlia-domu");
  assert.equal(city, false);
  assert.equal(filter, null);
  const picks = selection.products.map(({ id }) => id);
  const spares = selection.fill.flatMap(({ value }) => value);
  assert.equal(picks.length, 24);
  assert.equal(
    new Set([...picks, ...spares]).size,
    picks.length + spares.length
  );
  for (const { id, name } of selection.products) {
    assert.ok(known.get(id)?.units >= 1, `${id}`);
    assert.ok(known.get(id).price <= 4500, `${id}`);
    assert.equal(known.get(id).href, `${id}-${name}`);
  }
  for (const id of spares) {
    assert.ok(known.get(id)?.units >= FILL_MIN_UNITS, `${id}`);
    assert.ok(known.get(id).price <= 4500, `${id}`);
  }
});

test("no hookah brand slug is taken by a landing", () => {
  const brands = new Set(Object.keys(messages.uk.Hookah.Brands));
  const sitemapBrands = readFileSync(
    resolve(src, "app/sitemapBrands.ts"),
    "utf8"
  );
  for (const [, slug] of sitemapBrands.matchAll(/brand: "([^"]+)"/g)) {
    brands.add(slug);
  }
  const collect = (node) => {
    if (node === null || typeof node !== "object") return;
    if (/^\/hookah\/[^/]+$/.test(node.link ?? "")) {
      brands.add(node.link.split("/").at(-1));
    }
    Object.values(node).forEach(collect);
  };
  for (const locale of LOCALES) collect(messages[locale].Nav);
  assert.ok(brands.has("karma") && brands.size > 15, `${brands.size} brands`);
  assert.deepEqual(
    SLUGS.filter((slug) => brands.has(slug)),
    []
  );
});

test("a price landing fixes the price ceiling over any URL price", () => {
  const { buildListFilters, parseFilterParams } = loadSource(
    "utils/catalog/filters.ts"
  );
  const urlFilters = parseFilterParams([
    ["price.between", "2000,9000"],
    ["currentProduct.hookah.connectionType.in", "click"]
  ]);
  const before = structuredClone(urlFilters);
  const filters = buildListFilters({
    category: "hookah",
    landing: UP_TO_1500,
    urlFilters
  });
  assert.deepEqual(filters.price, { lte: 1500 });
  assert.deepEqual(filters.currentProduct, {
    hookah: { connectionType: { in: ["click"] } }
  });
  assert.deepEqual(filters.category, { name: { eq: "hookah" } });
  assert.deepEqual(urlFilters, before);
});

test("the material landing keeps its material over a URL one", () => {
  const { buildListFilters, parseFilterParams } = loadSource(
    "utils/catalog/filters.ts"
  );
  const filters = buildListFilters({
    category: "hookah",
    landing: STAINLESS,
    urlFilters: parseFilterParams([
      ["currentProduct.hookah.material.containsi", "wood"],
      ["currentProduct.hookah.backlighting.in", "true"]
    ])
  });
  assert.deepEqual(filters.currentProduct.hookah, {
    material: { containsi: "stainless-steel" },
    backlighting: { in: [true] }
  });
});

test("a connection landing keeps its connection and narrows by the URL material", () => {
  const { buildListFilters, parseFilterParams } = loadSource(
    "utils/catalog/filters.ts"
  );
  const filters = buildListFilters({
    category: "hookah",
    landing: CLICK,
    urlFilters: parseFilterParams([
      ["currentProduct.hookah.connectionType.in", "seal,thread"],
      ["currentProduct.hookah.material.containsi", "wood"]
    ])
  });
  assert.deepEqual(filters.currentProduct.hookah, {
    connectionType: { eq: "click" },
    material: { containsi: "wood" }
  });
});

test("a city landing lists the same catalog as /hookah", () => {
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  const urlFilters = { price: { between: [1, 2] } };
  assert.equal(
    JSON.stringify(
      buildListFilters({ category: "hookah", landing: null, urlFilters })
    ),
    JSON.stringify(buildListFilters({ category: "hookah", urlFilters }))
  );
});

const option = (value) => ({ type: "Checkbox", label: value, value });
const HOOKAH_FILTER = [
  {
    label: "Price",
    generalName: "price.between",
    generalTypeFields: "Slider",
    data: [{ type: "Slider", min: 0, max: 10000, value: [0, 10000] }]
  },
  {
    label: "Brand",
    generalName: "brand.slug.in",
    generalTypeFields: "Checkbox",
    data: [option("gramm")]
  },
  {
    label: "Connection",
    generalName: "currentProduct.hookah.connectionType.in",
    generalTypeFields: "Checkbox",
    data: [option("click"), option("seal")]
  },
  {
    label: "Material",
    generalName: "currentProduct.hookah.material.containsi",
    generalTypeFields: "Checkbox",
    data: [option("stainless-steel"), option("wood")]
  }
];

test("the sidebar hides the group a hookah landing fixes", () => {
  const { pageFilterGroups } = loadSource("utils/catalog/filterFacets.ts");
  const names = (landing) =>
    pageFilterGroups(
      HOOKAH_FILTER,
      [],
      { category: "hookah", landing },
      "B"
    ).map(({ generalName }) => generalName);
  assert.deepEqual(names(UP_TO_1500), [
    "brand.slug.in",
    "currentProduct.hookah.connectionType.in",
    "currentProduct.hookah.material.containsi"
  ]);
  assert.deepEqual(names(STAINLESS), [
    "price.between",
    "brand.slug.in",
    "currentProduct.hookah.connectionType.in"
  ]);
  assert.deepEqual(names(CLICK), [
    "price.between",
    "brand.slug.in",
    "currentProduct.hookah.material.containsi"
  ]);
  assert.deepEqual(names(facet("height", "to30")), [
    "price.between",
    "brand.slug.in",
    "currentProduct.hookah.connectionType.in",
    "currentProduct.hookah.material.containsi"
  ]);
  assert.deepEqual(names(null), [
    "price.between",
    "brand.slug.in",
    "currentProduct.hookah.connectionType.in",
    "currentProduct.hookah.material.containsi"
  ]);
});

test("landing messages exist only for a registered hookah landing", () => {
  for (const locale of LOCALES) {
    for (const slug of SLUGS) {
      const entry = getHookahLandingMessages(messages[locale], slug);
      const own = messages[locale].Hookah.Landings[slug];
      assert.equal(entry, own, slug);
      assert.equal(typeof entry.name, "string");
      assert.equal(typeof entry.Metadata.title, "string");
      assert.equal(typeof entry.Metadata.description, "string");
      assert.ok(entry.faq.length >= 1, slug);
    }
  }
  for (const slug of ["unknown", "toString", "__proto__"]) {
    assert.equal(getHookahLandingMessages(messages.uk, slug), undefined);
  }
  assert.equal(
    getHookahLandingMessages(
      { Hookah: { Landings: { kyiv: { name: "Kyiv" } } } },
      "kyiv"
    ),
    undefined
  );
  assert.equal(getHookahLandingMessages({}, "kyiv"), undefined);
});

test("landing titles and descriptions are unique across pages", () => {
  for (const locale of LOCALES) {
    const entries = SLUGS.map((slug) =>
      getHookahLandingMessages(messages[locale], slug)
    );
    for (const key of ["title", "description"]) {
      const values = [
        messages[locale].Hookah.Metadata[key],
        ...entries.map(({ Metadata }) => Metadata[key])
      ];
      assert.equal(new Set(values).size, values.length, `${locale} ${key}`);
    }
    const headings = entries.map(({ title }) => title);
    assert.equal(new Set(headings).size, headings.length, locale);
  }
});

// Routes

// Carries the digest of what `notFound()` throws.
const NOT_FOUND = Object.assign(new Error("NEXT_NOT_FOUND"), {
  digest: "NEXT_HTTP_ERROR_FALLBACK;404"
});

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const SectionArticles = () => null;
const ProductsPage = () => null;
const LandingSelection = () => null;

const connection = (total) => ({
  data: [],
  meta: {
    pagination: {
      page: 1,
      pageSize: 48,
      pageCount: Math.ceil(total / 48),
      total
    }
  }
});

const operationOf = ({ query }) =>
  query.definitions.find(({ kind }) => kind === "OperationDefinition").name
    .value;

const card = (odId) => ({
  id: String(odId),
  attributes: {
    odId,
    compositeId: `${odId}-hookah`,
    category: { data: { attributes: { name: "hookah" } } },
    brand: { data: { attributes: { slug: "brand", name: "Brand" } } }
  }
});

const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

// A selection answers with its listed products when the catalog has any.
const selectionAnswer = (total, variables) => ({
  ...(variables.picked
    ? {
        picked: {
          data: total ? pickedIds(variables.picked).map(card) : []
        }
      }
    : {}),
  ...(variables.fill
    ? { fill: { data: total ? [card(9001), card(9002)] : [] } }
    : {})
});

const strapi =
  ({ total = 0 } = {}) =>
  (request) => {
    const selection = () => selectionAnswer(total, request.variables);
    const answers = {
      GetLandingPicks: selection,
      GetLandingFill: selection,
      GetLandingSelection: selection,
      GetProductsOrder: () => ({
        products: {
          ...connection(total),
          data: Array.from({ length: total }, (_, index) => card(index + 1))
        },
        counted: connection(0)
      }),
      GetProductsRange: () => ({
        products: connection(total),
        counted: connection(0)
      }),
      GetFilterQuery: () => ({
        filters: { data: [{ attributes: { filter: HOOKAH_FILTER } }] },
        brands: { data: [] }
      })
    };
    const answer = answers[operationOf(request)];
    assert.ok(answer, `unexpected query ${operationOf(request)}`);
    return { data: answer() };
  };

const translations = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
};

const loadRoute = (slug, answer = strapi(), calls = []) =>
  createLoader({
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/LandingSelection": { LandingSelection },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage: () => null },
    "next-intl/server": translations,
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      },
      permanentRedirect: appRequire("next/navigation").permanentRedirect
    },
    "@/lib/server": {
      cachedQuery: async (request) => {
        calls.push(request);
        return answer(request);
      }
    }
  })(resolve(HOOKAH_DIR, slug, "page.tsx"));

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const request = (locale, searchParams = {}) => ({
  params: { locale },
  searchParams
});

const find = (tree, type) =>
  [tree.props.children]
    .flat(Infinity)
    .filter(Boolean)
    .find((element) => element.type === type);

// Hookah lists are read in two parts; each part wraps the list filters in `and`.
const listFilters = (calls) =>
  calls.flatMap(({ variables }) =>
    variables.filters ? [variables.filters.and?.[0] ?? variables.filters] : []
  );

const alternates = (locale, slug, suffix = "") => {
  const path = `hookah/${slug}${suffix}`;
  return {
    canonical: `${BASE}/${locale}/${path}`,
    languages: {
      uk: `${BASE}/uk/${path}`,
      ru: `${BASE}/ru/${path}`,
      "x-default": `${BASE}/uk/${path}`
    }
  };
};

const breadcrumbJsonLd = (props) => {
  const real = createLoader({
    "@/componets/atoms/Icon": { Icon: () => null },
    "next/link": ({ children }) => children
  })(resolve(src, "componets/molecules/Breadcrumb/index.tsx"));
  const markup = renderToStaticMarkup(createElement(real.Breadcrumb, props));
  const [, json] = markup.match(
    /<script type="application\/ld\+json">(.*?)<\/script>/
  );
  return JSON.parse(json);
};

test("each hookah landing has its own route folder wired to the shared module", () => {
  const folders = readdirSync(HOOKAH_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name);
  assert.deepEqual(folders.sort(), [...SLUGS, "[brand]", "_landing"].sort());
  for (const slug of SLUGS) {
    const source = readFileSync(resolve(HOOKAH_DIR, slug, "page.tsx"), "utf8");
    assert.ok(source.includes(`const SLUG = "${slug}";`), slug);
    assert.match(source, /from "\.\.\/_landing\/listing";/, slug);
    const route = loadRoute(slug);
    assert.equal(route.dynamic, "force-dynamic", slug);
    assert.equal(route.maxDuration, 45, slug);
  }
});

for (const locale of LOCALES) {
  const { Hookah, Breadcrumb: names, Pagination } = messages[locale];
  const pageSuffix = Pagination.pageSuffix.replace("{page}", 3);

  test(`every hookah filter landing lists its own filter under its own texts in ${locale}`, async (t) => {
    withBase(t);
    for (const { slug, filter } of HOOKAH_LANDINGS.filter(
      ({ city, selection }) => !city && !selection
    )) {
      const texts = Hookah.Landings[slug];
      const calls = [];
      const route = loadRoute(slug, strapi(), calls);

      const metadata = await route.generateMetadata(request(locale));
      assert.equal(metadata.title, texts.Metadata.title);
      assert.equal(metadata.description, texts.Metadata.description);
      assert.deepEqual(metadata.alternates, alternates(locale, slug));
      assert.deepEqual(metadata.robots, { index: false, follow: true });
      assert.equal(metadata.openGraph.url, `${BASE}/${locale}/hookah/${slug}`);
      assert.ok(metadata.openGraph.images.length > 0);

      const tree = await route.default(request(locale));
      const { props } = find(tree, ProductsPage);
      assert.equal(props.label, texts.title);
      assert.deepEqual(props.landing, filter ?? undefined);
      assert.equal(props.list, null);
      assert.equal(props.category, "hookah");
      assert.equal(props.type, undefined);
      assert.equal(props.defaultPageFilter, "hookah");
      assert.equal(props.filterMissing, false);
      assert.equal(
        find(tree, SectionFAQ).props.nameTranslations,
        `Hookah.Landings.${slug}`
      );
      assert.deepEqual(find(tree, SectionText).props, {
        sections: [...(texts.delivery ?? []), ...texts.sections],
        locale
      });
      assert.equal(texts.delivery, undefined, slug);
      const order = [tree.props.children]
        .flat(Infinity)
        .filter(Boolean)
        .map(({ type }) => type);
      assert.ok(order.indexOf(SectionText) < order.indexOf(SectionFAQ), slug);

      const { structuredData } = find(tree, Head).props;
      assert.equal(structuredData["@type"], "FAQPage");
      assert.equal(structuredData.mainEntity.length, texts.faq.length);

      const crumbs = breadcrumbJsonLd(
        find(tree, Breadcrumb).props
      ).itemListElement;
      assert.deepEqual(
        crumbs.map(({ name }) => name),
        [names.home, names.hookah, texts.name]
      );
      assert.equal(crumbs.at(-1).item, `${BASE}/${locale}/hookah/${slug}`);

      const lists = listFilters(calls);
      assert.ok(lists.length >= 2, slug);
      for (const filters of lists) {
        assert.deepEqual(filters.category, { name: { eq: "hookah" } });
        if (filter?.field === "price") {
          assert.deepEqual(filters.price, { lte: filter.value });
        } else if (filter?.field === "name") {
          assert.deepEqual(filters.name, { containsi: filter.value });
        } else if (filter) {
          const attribute = filter.field.split(".").at(-1);
          assert.deepEqual(filters.currentProduct.hookah, {
            [attribute]: { [filter.operator]: filter.value }
          });
        } else {
          assert.equal(filters.price, undefined);
          assert.equal(filters.currentProduct, undefined);
        }
      }
    }
  });

  test(`the home landing shows its selection above its own texts in ${locale}`, async (t) => {
    withBase(t);
    const slug = "kalyany-dlia-domu";
    const texts = Hookah.Landings[slug];
    const route = loadRoute(slug, strapi({ total: 5 }));
    const metadata = await route.generateMetadata(request(locale));
    assert.equal(metadata.title, texts.Metadata.title);
    assert.equal(metadata.description, texts.Metadata.description);
    assert.deepEqual(metadata.alternates, alternates(locale, slug));
    assert.equal(metadata.robots, undefined);
    assert.equal(metadata.openGraph.url, `${BASE}/${locale}/hookah/${slug}`);

    const tree = await route.default(request(locale));
    assert.equal(find(tree, ProductsPage), undefined);
    const { props } = find(tree, LandingSelection);
    assert.equal(props.label, texts.title);
    assert.ok(texts.selectionHeading && texts.selectionText);
    assert.equal(props.heading, texts.selectionHeading);
    assert.equal(props.text, texts.selectionText);
    assert.equal(props.intro, undefined);
    assert.ok(texts.selectionAll);
    assert.deepEqual(props.all, {
      href: `/${locale}/hookah`,
      label: texts.selectionAll
    });
    assert.deepEqual(
      props.products.map(({ attributes }) => attributes.odId),
      hookahLandingOf(slug).selection.products.map(({ id }) => id)
    );
    assert.deepEqual(find(tree, SectionText).props, {
      sections: texts.sections,
      locale
    });
    const order = [tree.props.children]
      .flat(Infinity)
      .filter(Boolean)
      .map(({ type }) => type);
    assert.ok(order.indexOf(LandingSelection) < order.indexOf(SectionText));
    assert.ok(order.indexOf(SectionText) < order.indexOf(SectionFAQ));

    assert.equal(
      find(tree, SectionFAQ).props.nameTranslations,
      `Hookah.Landings.${slug}`
    );
    const { structuredData } = find(tree, Head).props;
    assert.equal(structuredData["@type"], "FAQPage");
    assert.equal(structuredData.mainEntity.length, texts.faq.length);
    assert.deepEqual(
      breadcrumbJsonLd(find(tree, Breadcrumb).props).itemListElement.map(
        ({ name }) => name
      ),
      [names.home, names.hookah, texts.name]
    );
  });

  test(`the home landing leaves the index when its own products sell out in ${locale}`, async (t) => {
    withBase(t);
    const stocked = strapi({ total: 5 });
    const soldOut = (query) =>
      operationOf(query) === "GetLandingSelection"
        ? { data: { picked: { data: [] }, fill: { data: [] } } }
        : stocked(query);
    const metadata = await loadRoute(
      "kalyany-dlia-domu",
      soldOut
    ).generateMetadata(request(locale));
    assert.deepEqual(metadata.robots, { index: false, follow: true });
  });

  test(`a hookah landing with products is indexable in ${locale}`, async (t) => {
    withBase(t);
    for (const { slug } of HOOKAH_LANDINGS) {
      const metadata = await loadRoute(
        slug,
        strapi({ total: 5 })
      ).generateMetadata(request(locale));
      assert.equal(metadata.robots, undefined, slug);
    }
  });

  test(`a later hookah landing page numbers its title and canonical in ${locale}`, async (t) => {
    withBase(t);
    for (const slug of ["kalyany-do-3000-hrn", "shakhty"]) {
      const route = loadRoute(slug, strapi({ total: 120 }));
      const metadata = await route.generateMetadata(
        request(locale, { page: "3" })
      );
      assert.equal(
        metadata.title,
        `${Hookah.Landings[slug].title} ${pageSuffix} | Hookah Store`
      );
      assert.deepEqual(
        metadata.alternates,
        alternates(locale, slug, "?page=3")
      );
      const tree = await route.default(request(locale, { page: "3" }));
      assert.equal(
        find(tree, ProductsPage).props.label,
        `${Hookah.Landings[slug].title} ${pageSuffix}`
      );
    }
  });

  test(`a filtered hookah landing URL keeps the landing filter and canonical in ${locale}`, async (t) => {
    withBase(t);
    const calls = [];
    const route = loadRoute("kalyany-do-1500-hrn", strapi({ total: 5 }), calls);
    const query = { "price.between": "2000,9000" };
    const metadata = await route.generateMetadata(request(locale, query));
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "kalyany-do-1500-hrn")
    );
    await route.default(request(locale, { ...query }));
    const lists = listFilters(calls);
    assert.ok(lists.length >= 2);
    for (const filters of lists) {
      assert.deepEqual(filters.price, { lte: 1500 });
    }
  });

  test(`a shaft list keeps to shafts under URL filters in ${locale}`, async (t) => {
    withBase(t);
    const calls = [];
    const route = loadRoute("shakhty", strapi({ total: 5 }), calls);
    const query = { "brand.slug.in": "karma", "name.containsi": "hornet" };
    await route.default(request(locale, query));
    const lists = listFilters(calls);
    assert.ok(lists.length >= 1);
    for (const filters of lists) {
      assert.deepEqual(filters.name, { containsi: "шахта" });
      assert.deepEqual(filters.brand, { slug: { in: ["karma"] } });
    }
  });

  test(`a hookah landing page past the last one redirects to the clean landing in ${locale}`, async () => {
    const path = `/${locale}/hookah/nerzhaviyucha-stal`;
    for (const [total, page] of [
      [30, "5"],
      [0, "2"]
    ]) {
      const route = loadRoute("nerzhaviyucha-stal", strapi({ total }));
      await assert.rejects(
        route.default(request(locale, { page })),
        (error) => {
          assert.deepEqual(redirectOf(error), { url: path, status: 308 });
          return true;
        }
      );
      await route.generateMetadata(request(locale, { page }));
    }
  });

  test(`/hookah links every landing from its text and every city from its menu in ${locale}`, async () => {
    const link = ({ href, className, children }) =>
      createElement("a", { href, className }, children);
    const page = createLoader({
      "next/link": link,
      "@/componets/molecules/Head": { Head },
      "@/componets/molecules/Breadcrumb": { Breadcrumb },
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/organisms/SectionText": { SectionText },
      "@/componets/organisms/SectionArticles": { SectionArticles },
      "@/componets/pages/ProductsPage": { ProductsPage },
      "next-intl/server": translations,
      "@/lib/server": {
        cachedQuery: async (request) =>
          operationOf(request) === "GetCategoryMinPrice"
            ? {
                data: {
                  cheapest: { data: [{ attributes: { price: 450 } }] },
                  discounted: { data: [] },
                  priciest: { data: [{ attributes: { price: 13000 } }] },
                  priciestDiscounted: { data: [] }
                }
              }
            : strapi({ total: 5 })(request),
        getCachedQuery: async () => ({
          data: { brands: { data: [] } },
          loading: false
        })
      }
    })(resolve(HOOKAH_DIR, "page.tsx"));
    const tree = await page.default(request(locale));
    const { sections, ...textProps } = find(tree, SectionText).props;
    assert.deepEqual(textProps, { locale });
    const filled = (text) =>
      text.replaceAll("{min}", "450").replaceAll("{max}", "13000");
    assert.deepEqual(
      sections,
      Hookah.Main.sections.map((section) => ({
        ...section,
        paragraphs: section.paragraphs.map(filled)
      }))
    );
    assert.ok(
      sections
        .flatMap(({ paragraphs }) => paragraphs)
        .some((text) => text.includes("450") && text.includes("13000"))
    );
    const [paragraph] = sections.at(-1).paragraphs;
    const cityLinks = [...paragraph.matchAll(/\]\(([^)]+)\)/g)]
      .map(([, href]) => href)
      .filter((href) => !href.endsWith("/delivery-payment"));
    assert.deepEqual(
      [...cityLinks].sort(),
      CITY_SLUGS.map((slug) => `/${locale}/hookah/${slug}`).sort()
    );
    const text = [
      ...sections.flatMap(({ paragraphs }) => paragraphs),
      ...Hookah.Main.faq.map(({ subtitle }) => subtitle)
    ].join(" ");
    for (const slug of SLUGS)
      assert.ok(text.includes(`](/${locale}/hookah/${slug})`), slug);
  });
}

// Sitemap

test("the totals query counts every hookah landing with its list filters", () => {
  const {
    LANDING_TOTALS_QUERY,
    POD_LANDING_TOTALS_QUERY,
    landingTotalsVariables
  } = loadSource("query/landingTotals.ts");
  const { CATALOG_LANDINGS } = loadSource("utils/catalog/catalogLandings.ts");
  const { buildListFilters } = loadSource("utils/catalog/filters.ts");
  const query = print(LANDING_TOTALS_QUERY);
  assert.match(query, /^query CatalogLandingTotals\(\$locale: I18NLocaleCode!/);
  assert.equal(
    query.match(/products_connection\(/g).length +
      print(POD_LANDING_TOTALS_QUERY).match(/products_connection\(/g).length,
    CATALOG_LANDINGS.length
  );
  assert.doesNotMatch(query, /pod/i);
  const variables = landingTotalsVariables("ru");
  assert.equal(variables.locale, "ru");
  let counted = 0;
  CATALOG_LANDINGS.forEach((landing, index) => {
    const { section, slug, filter } = landing;
    if (section !== "hookah") return;
    counted++;
    assert.deepEqual(filter, hookahLandingOf(slug).filter, slug);
    const listing = buildListFilters({ category: "hookah", landing: filter });
    if (!landing.selection) {
      assert.deepEqual(variables[`l${index}`], listing, slug);
      return;
    }
    const [picked, fill] = variables[`l${index}`].or;
    assert.deepEqual(picked.and[0], listing, slug);
    assert.deepEqual(picked.and.at(-1), {
      odId: { in: landing.selection.products.map(({ id }) => id) }
    });
    assert.deepEqual(fill.and[0], listing, slug);
  });
  assert.equal(counted, SLUGS.length);
});

test("the product queries the hookah page ships to the browser leave the totals query out", () => {
  assert.deepEqual(Object.keys(loadSource("query/hookah.ts")).sort(), [
    "GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY",
    "GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY"
  ]);
  const source = readFileSync(resolve(src, "query/hookah.ts"), "utf8");
  assert.doesNotMatch(
    source,
    /hookahLandings|catalogLandings|catalog\/filters|landingTotals/
  );
});

test("landing totals come straight from Strapi and must be complete", async () => {
  const answers = [];
  const { CATALOG_LANDINGS, landingPath } = loadSource(
    "utils/catalog/catalogLandings.ts"
  );
  const { fetchLandingTotals } = loadSource("lib/landingTotals.ts", {
    "@/lib/server": {
      fetchCatalogData: async (query, variables, signal) => {
        assert.ok(signal instanceof AbortSignal);
        assert.equal(variables.locale, "uk");
        const answer = answers[0];
        const wanted = Object.keys(variables).filter((key) => key !== "locale");
        return Object.fromEntries(
          Object.entries(answer).filter(([key]) => wanted.includes(key))
        );
      }
    }
  });
  const signal = new AbortController().signal;
  answers.push(
    Object.fromEntries(
      CATALOG_LANDINGS.map((_, index) => [
        `l${index}`,
        { meta: { pagination: { total: index } } }
      ])
    )
  );
  const totals = await fetchLandingTotals("uk", signal);
  assert.deepEqual(
    totals,
    Object.fromEntries(
      CATALOG_LANDINGS.map((landing, index) => [landingPath(landing), index])
    )
  );
  for (const slug of SLUGS) {
    assert.equal(typeof totals[`hookah/${slug}`], "number", slug);
  }
  answers.length = 0;
  answers.push({ l0: { meta: { pagination: { total: 1 } } } });
  await assert.rejects(
    fetchLandingTotals("uk", signal),
    /incomplete landing totals/
  );
});

test("the base and pod totals for a locale share one read slot", async () => {
  const calls = [];
  const base = Promise.withResolvers();
  const { fetchLandingTotals } = loadSource("lib/landingTotals.ts", {
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        const operation = query.definitions[0].name.value;
        calls.push(operation);
        if (operation === "CatalogLandingTotals") await base.promise;
        return Object.fromEntries(
          Object.keys(variables)
            .filter((key) => key !== "locale")
            .map((key) => [key, { meta: { pagination: { total: 1 } } }])
        );
      }
    }
  });
  const requested = fetchLandingTotals("uk", new AbortController().signal);
  assert.deepEqual(calls, ["CatalogLandingTotals"]);
  base.resolve();
  await requested;
  assert.deepEqual(calls, ["CatalogLandingTotals", "PodLandingTotals"]);
});

test("a rejected pod totals query zeroes only the pod landings", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { CATALOG_LANDINGS, landingPath } = loadSource(
    "utils/catalog/catalogLandings.ts"
  );
  const { fetchLandingTotals } = loadSource("lib/landingTotals.ts", {
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        if (print(query).includes("PodLandingTotals")) {
          throw { networkError: { statusCode: 400 } };
        }
        return Object.fromEntries(
          Object.keys(variables)
            .filter((key) => key !== "locale")
            .map((key) => [key, { meta: { pagination: { total: 4 } } }])
        );
      }
    }
  });
  const totals = await fetchLandingTotals("uk", new AbortController().signal);
  for (const landing of CATALOG_LANDINGS) {
    const pod = ["pod", "cartridge"].includes(landing.section);
    assert.equal(totals[landingPath(landing)], pod ? 0 : 4, landing.slug);
  }
});

test("a rejected landing totals query counts nothing instead of failing the sitemap", async (t) => {
  t.mock.method(console, "warn", () => {});
  let failure;
  const { CATALOG_LANDINGS, landingPath } = loadSource(
    "utils/catalog/catalogLandings.ts"
  );
  const { fetchLandingTotals } = loadSource("lib/landingTotals.ts", {
    "@/lib/server": {
      fetchCatalogData: async () => {
        throw failure;
      }
    }
  });
  const signal = new AbortController().signal;
  failure = {
    graphQLErrors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
  };
  assert.deepEqual(
    await fetchLandingTotals("uk", signal),
    Object.fromEntries(
      CATALOG_LANDINGS.map((landing) => [landingPath(landing), 0])
    )
  );
  failure = new Error("socket hang up");
  await assert.rejects(fetchLandingTotals("uk", signal), /socket hang up/);
});

const product = (id, category, brand) => ({
  attributes: {
    compositeId: id,
    updatedAt: "2026-03-01T10:00:00.000Z",
    category: { data: { attributes: { name: category } } },
    type: null,
    brand: { data: { attributes: { slug: brand } } }
  }
});

const loadSitemap = (t, products, totals) => {
  withBase(t);
  const calls = [];
  const sitemap = createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({ uk: products, ru: [] })
    },
    "@/lib/landingTotals": {
      fetchLandingTotals: async (locale, signal) => {
        assert.ok(signal instanceof AbortSignal);
        calls.push(locale);
        return totals(locale);
      }
    }
  })(resolve(src, "app/sitemapEntries.ts")).default;
  return { sitemap, calls };
};

const landingPaths = (entries) =>
  entries
    .map(({ url }) => new URL(url).pathname)
    .filter((path) => SLUGS.includes(path.split("/").at(-1)))
    .sort();

test("hookah landings are listed only in locales where they have products", async (t) => {
  const { sitemap, calls } = loadSitemap(
    t,
    [product("1-yahya", "hookah", "yahya")],
    async (locale) =>
      locale === "uk"
        ? {
            "hookah/kyiv": 3,
            "hookah/kalyany-do-1500-hrn": 2,
            "hookah/nerzhaviyucha-stal": 0,
            "hookah/rivne": 3,
            "hookah/odesa": 3
          }
        : { "hookah/kyiv": 3, "hookah/lviv": 0 }
  );
  const entries = await sitemap();
  assert.deepEqual(calls.sort(), ["ru", "uk"]);
  assert.deepEqual(landingPaths(entries), [
    "/ru/hookah/kyiv",
    "/uk/hookah/kalyany-do-1500-hrn",
    "/uk/hookah/kyiv",
    "/uk/hookah/odesa",
    "/uk/hookah/rivne"
  ]);
  const kyiv = entries.find(({ url }) => url === `${BASE}/uk/hookah/kyiv`);
  assert.equal(kyiv.priority, 0.5);
  assert.equal(kyiv.changeFrequency, "monthly");
  const parentDate = entries
    .find(({ url }) => url === `${BASE}/uk/hookah`)
    .lastModified.toISOString();
  assert.equal(
    kyiv.lastModified.toISOString(),
    loadSource(
      "utils/catalog/catalogLandings.ts"
    ).CITY_PAGES_EDITED_AT.toISOString()
  );
  assert.equal(
    entries
      .find(({ url }) => url === `${BASE}/uk/hookah/kalyany-do-1500-hrn`)
      .lastModified.toISOString(),
    parentDate
  );
});

test("a catalog without landing sections does not count landings", async (t) => {
  const { sitemap, calls } = loadSitemap(
    t,
    [product("2-crown", "coal", "crown")],
    () => assert.fail("totals are not needed")
  );
  assert.deepEqual(landingPaths(await sitemap()), []);
  assert.deepEqual(calls, []);
});

test("a failing hookah totals read fails the sitemap", async (t) => {
  const { sitemap } = loadSitemap(
    t,
    [product("1-yahya", "hookah", "yahya")],
    async () => {
      throw new Error("Strapi is down");
    }
  );
  await assert.rejects(sitemap(), /Strapi is down/);
});

test("a hookah landing with no products is not indexed", async (t) => {
  withBase(t);
  const metadata = await loadRoute(
    "kharkiv",
    strapi({ total: 0 })
  ).generateMetadata(request("uk"));
  assert.deepEqual(metadata.robots, { index: false, follow: true });
});

test("totals are marked degraded only when a query was rejected", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { isDegraded } = loadSource("lib/degradedMark.ts");
  const load = (rejectPods) =>
    loadSource("lib/landingTotals.ts", {
      "@/lib/server": {
        fetchCatalogData: async (query, variables) => {
          if (rejectPods && print(query).includes("PodLandingTotals")) {
            throw { networkError: { statusCode: 400 } };
          }
          return Object.fromEntries(
            Object.keys(variables)
              .filter((key) => key !== "locale")
              .map((key) => [key, { meta: { pagination: { total: 0 } } }])
          );
        }
      }
    }).fetchLandingTotals;
  const signal = new AbortController().signal;
  assert.equal(isDegraded(await load(false)("uk", signal)), false);
  assert.equal(isDegraded(await load(true)("uk", signal)), true);
});
