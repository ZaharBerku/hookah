import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { getSortedRoutes } = appRequire(
  "next/dist/shared/lib/router/utils/sorted-routes"
);
const { getRouteRegex } = appRequire(
  "next/dist/shared/lib/router/utils/route-regex"
);

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const realMessages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const LANDINGS_MODULE = "utils/catalog/catalogLandings.ts";
const registry = createLoader({})(resolve(src, LANDINGS_MODULE));
const { CITY_SLUGS, LANDING_SECTIONS, LANDING_SECTION_KEYS, landingCities } =
  registry;
const { MAIN_CITIES } = registry;
const fresh = [
  "ivano-frankivsk",
  "ternopil",
  "lutsk",
  "uzhhorod",
  "chernivtsi"
];

const markdownLinks = (text) =>
  [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, name, href]) => [
    href,
    name
  ]);

const appDir = join(src, "app");
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const pageRoutes = walk(appDir)
  .filter((path) => path.endsWith(`${sep}page.tsx`))
  .map((path) => `/${relative(appDir, dirname(path)).split(sep).join("/")}`)
  .filter((route) => route.startsWith("/[locale]/"));
const matchers = getSortedRoutes(pageRoutes).map((route) => [
  route,
  getRouteRegex(route).re
]);
const routeFor = (pathname) =>
  matchers.find(([, regex]) => regex.test(pathname))?.[0];

test("the registry keeps every section's landings on unique, product-free slugs", () => {
  assert.deepEqual(LANDING_SECTION_KEYS, [
    "hookah",
    "swipe",
    "bong",
    "coal",
    "pod",
    "cartridge"
  ]);
  assert.deepEqual(
    Object.fromEntries(
      LANDING_SECTION_KEYS.map((key) => [key, LANDING_SECTIONS[key].path])
    ),
    {
      hookah: "hookah",
      swipe: "tobacco/swipe",
      bong: "bong/bonhy",
      coal: "coal",
      pod: "pod/pod-systemy",
      cartridge: "pod/kartrydzhi"
    }
  );
  assert.deepEqual(
    [...MAIN_CITIES],
    ["kyiv", "kharkiv", "odesa", "dnipro", "lviv"]
  );
  assert.equal(new Set(CITY_SLUGS).size, CITY_SLUGS.length);
  for (const key of ["hookah", "swipe", "bong", "coal", "pod"]) {
    assert.equal(LANDING_SECTIONS[key].cities, CITY_SLUGS, key);
    assert.deepEqual(landingCities(key), CITY_SLUGS, key);
  }
  assert.ok(
    registry.CATALOG_LANDINGS.filter(({ city }) => city).every(
      ({ filter }) => filter === null
    )
  );
  const { parseOdId, parseProductUrl } = createLoader({})(
    resolve(src, "utils/seo/productRoute.ts")
  );
  for (const city of CITY_SLUGS) {
    assert.match(city, /^[a-z]+(?:-[a-z]+)*$/, city);
    assert.equal(parseOdId(city), undefined, city);
    for (const locale of LOCALES) {
      assert.equal(
        parseProductUrl(`/${locale}/tobacco/swipe/${city}`),
        undefined
      );
    }
  }
  assert.deepEqual(
    parseProductUrl("/uk/tobacco/swipe/126-beztyutyunova-sumish-swipe")?.path,
    ["tobacco", "swipe", "126-beztyutyunova-sumish-swipe"]
  );
});

test("city pages require nonempty fields, paragraphs, answers and selection copy", () => {
  const messages = structuredClone(realMessages.uk);
  const original = messages.Hookah.Landings.rivne;
  for (const patch of [
    { name: " " },
    { title: " " },
    { Metadata: { ...original.Metadata, description: "" } },
    { Metadata: { ...original.Metadata, title: " " } },
    { sections: [{ paragraphs: ["  "] }] },
    { faq: [{ title: "Question", subtitle: "" }] },
    { faq: [{ title: "", subtitle: "Answer" }] },
    { selectionText: " " }
  ]) {
    messages.Hookah.Landings.rivne = { ...original, ...patch };
    assert.equal(
      registry.getCatalogLandingMessages(messages, "hookah", "rivne"),
      undefined,
      JSON.stringify(patch)
    );
  }
});

test("every static city link in hub texts leads to a ready translation", () => {
  for (const locale of LOCALES) {
    const m = realMessages[locale];
    const hubs = [
      m.Hookah.Main,
      m.Coal.Main,
      m.Tobacco.Brands.swipe,
      m.Bong.Types.bonhy,
      m.Pod.Types["pod-systemy"],
      ...Object.values(m.CityLandings).map(({ Links }) => Links)
    ];
    const links = new Set(
      hubs.flatMap((hub) =>
        markdownLinks(
          JSON.stringify([hub?.sections, hub?.faq, hub?.intro])
        ).map(([href]) => href)
      )
    );
    for (const landing of registry.CATALOG_LANDINGS.filter(
      ({ city }) => city
    )) {
      const href = `/${locale}/${registry.landingPath(landing)}`;
      if (landing.section === "hookah") assert.ok(links.has(href), href);
      if (links.has(href))
        assert.ok(
          registry.getCatalogLandingMessages(m, landing.section, landing.slug),
          href
        );
    }
  }
});

test("same-city links only lead to translated pages in other sections", () => {
  const messages = structuredClone(realMessages.uk);
  const landing = registry.catalogLandingOf("hookah", "odesa");
  const linked = () =>
    registry.sameCityLandings(landing, messages).map(({ section }) => section);
  assert.deepEqual(linked(), ["swipe", "bong", "coal", "pod"]);
  delete messages.CityLandings.swipe.Cities.odesa;
  assert.deepEqual(linked(), ["bong", "coal", "pod"]);
});

test("a city URL reaches its landing route and a product URL beside it still reaches the product", () => {
  for (const locale of LOCALES) {
    for (const city of landingCities("swipe")) {
      assert.equal(
        routeFor(`/${locale}/tobacco/swipe/${city}`),
        `/[locale]/tobacco/swipe/${city}`
      );
      assert.equal(
        routeFor(`/${locale}/tobacco/darkside/${city}`),
        "/[locale]/tobacco/[brand]/[tobaccoId]"
      );
    }
    for (const path of [
      "/tobacco/swipe/126-beztyutyunova-sumish-swipe-mint-50-g",
      "/tobacco/swipe/7",
      "/tobacco/swipe/unknown-city"
    ]) {
      assert.equal(
        routeFor(`/${locale}${path}`),
        "/[locale]/tobacco/[brand]/[tobaccoId]",
        path
      );
    }
    assert.equal(
      routeFor(`/${locale}/tobacco/swipe`),
      "/[locale]/tobacco/[brand]"
    );
    assert.equal(routeFor(`/${locale}/tobacco`), "/[locale]/tobacco");
    assert.equal(routeFor(`/${locale}/hookah/kyiv`), "/[locale]/hookah/kyiv");
    for (const [path, route] of [
      ["/bong/bonhy/kyiv", "/[locale]/bong/bonhy/kyiv"],
      ["/bong/bonhy", "/[locale]/bong/[type]"],
      ["/bong/bonhy/sklyani", "/[locale]/bong/[type]/sklyani"],
      ["/bong/bonhy/mistiq", "/[locale]/bong/[type]/[brand]"],
      ["/bong/trubky/kyiv", "/[locale]/bong/[type]/[brand]"],
      ["/coal/kyiv", "/[locale]/coal/kyiv"],
      ["/coal/kokosove", "/[locale]/coal/[type]"],
      ["/coal/kokosove/yahya", "/[locale]/coal/[type]/[brand]"]
    ])
      assert.equal(routeFor(`/${locale}${path}`), route, path);
  }
});

test("each enabled city landing has one route folder wired to the shared module, and only those", () => {
  const routes = walk(appDir)
    .filter((path) => path.endsWith(`${sep}page.tsx`))
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  const wired = [
    ...routes.matchAll(/catalogLandingRoute\("([a-z]+)", "([a-z0-9-]+)"\)/g)
  ].map(([, section, slug]) => `${section}/${slug}`);
  assert.deepEqual(
    wired.sort(),
    [
      ...LANDING_SECTION_KEYS.filter((key) => key !== "hookah").flatMap((key) =>
        landingCities(key).map((city) => `${key}/${city}`)
      ),
      ...["pod", "cartridge"].flatMap((key) =>
        LANDING_SECTIONS[key].extra.map(({ slug }) => `${key}/${slug}`)
      )
    ].sort()
  );
  for (const key of LANDING_SECTION_KEYS.filter((key) => key !== "hookah")) {
    const dir = join(appDir, "[locale]", LANDING_SECTIONS[key].path);
    for (const city of CITY_SLUGS) {
      const file = join(dir, city, "page.tsx");
      assert.equal(existsSync(file), landingCities(key).includes(city), file);
      if (!existsSync(file)) continue;
      const source = readFileSync(file, "utf8");
      assert.match(
        source,
        new RegExp(`catalogLandingRoute\\("${key}", "${city}"\\)`),
        file
      );
      assert.match(source, /export const dynamic = "force-dynamic";/, file);
      assert.match(source, /export const maxDuration = 45;/, file);
    }
  }
});

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
const isNotFound = (error) => error === NOT_FOUND;

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;
const CityDelivery = () => null;
const LandingSelection = () => null;

const connection = (total) => ({
  data: [],
  meta: {
    pagination: {
      page: 1,
      pageSize: 24,
      pageCount: Math.ceil(total / 24),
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
    compositeId: `${odId}-product`,
    category: { data: { attributes: { name: "tobacco" } } },
    brand: { data: { attributes: { slug: "swipe", name: "Swipe" } } }
  }
});

const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

const strapi =
  ({ total = 0 } = {}) =>
  (request) => {
    const selection = () => ({
      ...(request.variables.picked
        ? {
            picked: {
              data: total ? pickedIds(request.variables.picked).map(card) : []
            }
          }
        : {}),
      ...(request.variables.fill ? { fill: { data: [] } } : {})
    });
    const answers = {
      GetCityReviews: () => ({ cityReviews: [] }),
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
      GetProductsQuery: () => ({ products: connection(total) }),
      GetFilterQuery: () => ({
        filters: { data: [{ attributes: { filter: [] } }] },
        brands: { data: [] }
      })
    };
    const answer = answers[operationOf(request)];
    assert.ok(answer, `unexpected query ${operationOf(request)}`);
    return { data: answer() };
  };

const translationsOf = (messages) => ({
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
});

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const pageStubs = (messages, answer, calls) => ({
  "@/componets/molecules/Head": { Head },
  "@/componets/molecules/Breadcrumb": { Breadcrumb },
  "@/componets/organisms/CityDelivery": { CityDelivery },
  "@/componets/organisms/LandingSelection": { LandingSelection },
  "@/componets/organisms/SectionFAQ": { SectionFAQ },
  "@/componets/organisms/SectionText": { SectionText },
  "@/componets/pages/ProductsPage": { ProductsPage },
  "@/componets/pages/BrandPage": { BrandPage },
  "next-intl/server": translationsOf(messages),
  "next/navigation": {
    notFound: () => {
      throw NOT_FOUND;
    }
  },
  "@/lib/server": {
    cachedQuery: async (request) => {
      calls.push(request);
      return answer(request);
    },
    getCachedQuery: async (request) => {
      calls.push(request);
      return { ...answer(request), loading: false };
    }
  }
});

const loadLanding = ({
  messages = realMessages,
  answer = strapi(),
  calls = []
} = {}) =>
  createLoader(pageStubs(messages, answer, calls))(
    resolve(src, "lib/catalogLanding.tsx")
  );

const request = (locale, searchParams = {}) => ({
  params: { locale },
  searchParams
});

const find = (tree, type) =>
  [tree.props.children]
    .flat(Infinity)
    .filter(Boolean)
    .find((element) => element.type === type);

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

test("city selection HTML lists every card URL in display order and omits an empty list", async (t) => {
  withBase(t);
  const stubs = pageStubs(realMessages, strapi({ total: 10 }), []);
  delete stubs["@/componets/molecules/Head"];
  delete stubs["@/componets/organisms/LandingSelection"];
  const load = createLoader({
    ...stubs,
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": {},
    "@/componets/atoms/Typography": createLoader({})(
      resolve(src, "componets/atoms/Typography/index.tsx")
    ),
    "@/componets/atoms/TextLinks": { TextLinks: () => null },
    "@/componets/atoms/Button/index.constants": { colorClasses: {} },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "@/utils/navigation/link": "a",
    "@/utils/navigation": {
      locales: LOCALES,
      Link: ({ href, children }) =>
        createElement("a", { href: "/uk" + href }, children)
    },
    "./CardHeader": { CardHeader: () => null },
    "./CardBody": { CardBody: () => null },
    "./CardFooter": { CardFooter: () => null },
    "./DisabledCape": { DisabledCape: () => null }
  });
  const { LandingSelection } = load(
    resolve(src, "componets/organisms/LandingSelection/index.tsx")
  );
  const checkCards = (html, count) => {
    const lists = [
      ...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)
    ]
      .map(([, json]) => JSON.parse(json))
      .filter((data) => data["@type"] === "ItemList");
    const selection = html.match(
      /<section data-landing-selection=""[^>]*>(.*?)<\/section>/s
    )?.[1];
    assert.ok(selection);
    const grid =
      selection.match(/<ul\b[^>]*data-product-list[^>]*>(.*?)<\/ul>/s)?.[1] ??
      "";
    const urls = Array.from(
      grid.matchAll(
        /<li\b[^>]*data-composite-id[^>]*><article\b[^>]*><a\b[^>]*href="([^"]+)"/g
      ),
      ([, href]) => new URL(href, BASE).href
    );
    assert.equal(urls.length, count);
    assert.equal(lists.length, count ? 1 : 0);
    if (count) {
      assert.equal(lists[0].numberOfItems, count);
      assert.deepEqual(
        lists[0].itemListElement.map(({ url }) => url),
        urls
      );
    }
    return lists;
  };
  const render = (products) => {
    const html = renderToStaticMarkup(
      createElement(LandingSelection, {
        label: "Swipe in Kyiv",
        locale: "uk",
        products,
        all: { href: "/uk/tobacco/swipe", label: "All Swipe" }
      })
    );
    assert.match(html, /<h1\b[^>]*>Swipe in Kyiv<\/h1>/);
    assert.match(
      html,
      /<a\b[^>]*href="\/uk\/tobacco\/swipe"[^>]*>All Swipe<\/a>/
    );
    return checkCards(html, products.length);
  };
  const lists = render([card(2), card(1)]);
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].itemListElement, [
    {
      "@type": "ListItem",
      position: 1,
      url: BASE + "/uk/tobacco/swipe/2-product"
    },
    {
      "@type": "ListItem",
      position: 2,
      url: BASE + "/uk/tobacco/swipe/1-product"
    }
  ]);
  assert.deepEqual(render([]), []);
  const { catalogLandingRoute } = load(resolve(src, "lib/catalogLanding.tsx"));
  const route = catalogLandingRoute("swipe", "ternopil");
  const page = await route.Page(request("uk"));
  checkCards(renderToStaticMarkup(page), 10);
});

test("five new cities have complete routes, selections and sitemap pairs", (t) => {
  withBase(t);
  const all = registry.CATALOG_LANDINGS;
  const cities = all.filter((x) => x.city);
  assert.equal(cities.length, 85);
  assert.equal(all.length, 106);
  assert.equal(cities.filter((x) => x.selection).length, 64);
  assert.deepEqual(CITY_SLUGS.slice(-5), fresh);
  const totals = Object.fromEntries(
    all.map((x) => [registry.landingPath(x), 1])
  );
  const sitemap = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const entries = sitemap(
    { uk: new Map(), ru: new Map() },
    { uk: totals, ru: totals }
  );
  assert.equal(new Set(entries.map((e) => e.url)).size, 212);
  assert.equal(entries.length, 212);
  for (const landing of cities) {
    const { section, slug } = landing;
    const path = registry.landingPath(landing);
    if (fresh.includes(slug)) assert.ok(landing.selection, path);
    for (const locale of LOCALES) {
      const m = realMessages[locale];
      assert.ok(registry.getCatalogLandingMessages(m, section, slug), path);
      assert.equal(registry.sameCityLandings(landing, m).length, 4);
      assert.equal(routeFor("/" + locale + "/" + path), "/[locale]/" + path);
      assert.equal(
        routeFor("/" + locale + "/cached-listing/" + path),
        "/[locale]/cached-listing/" + path
      );
      assert.ok(
        entries.some((e) => e.url === BASE + "/" + locale + "/" + path),
        path
      );
    }
  }

  const { renderSitemapXml } = createLoader({})(
    resolve(src, "utils/seo/sitemapXml.ts")
  );
  const path = "tobacco/swipe/ivano-frankivsk";
  const xml = renderSitemapXml(
    sitemap(
      { uk: new Map(), ru: new Map() },
      { uk: { [path]: 1 }, ru: { [path]: 0 } }
    )
  );
  assert.ok(xml.includes(`<loc>${BASE}/uk/${path}</loc>`));
  assert.doesNotMatch(xml, /\/ru\/|hreflang=/);
});

test("each new selection links its parent and four localized siblings", async (t) => {
  withBase(t);
  const { catalogLandingRoute } = loadLanding({ answer: strapi({ total: 5 }) });
  for (const landing of registry.CATALOG_LANDINGS.filter((x) =>
    fresh.includes(x.slug)
  )) {
    const { section, slug } = landing;
    const route = catalogLandingRoute(section, slug);
    for (const locale of LOCALES) {
      const tree = await route.Page(request(locale));
      assert.equal(
        find(tree, LandingSelection).props.all.href,
        `/${locale}/${LANDING_SECTIONS[section].path}`
      );
      const expected = ["hookah", "swipe", "coal", "bong", "pod"]
        .filter((key) => key !== section)
        .map((key) => `/${locale}/${LANDING_SECTIONS[key].path}/${slug}`);
      assert.deepEqual(
        markdownLinks(find(tree, CityDelivery).props.sameCity)
          .map(([href]) => href)
          .sort(),
        expected.sort()
      );
    }
  }
});

test("landing totals have distinct aliases and complete filters across both groups", () => {
  const {
    landingIndexes,
    landingTotalsVariables,
    LANDING_TOTALS_QUERY,
    POD_LANDING_TOTALS_QUERY
  } = createLoader({})(resolve(src, "query/landingTotals.ts"));
  const aliases = [];
  for (const [group, count, query] of [
    ["base", 83, LANDING_TOTALS_QUERY],
    ["pod", 23, POD_LANDING_TOTALS_QUERY]
  ]) {
    const indexes = landingIndexes(group);
    assert.equal(indexes.length, count);
    const names = query.definitions[0].selectionSet.selections.map(
      (field) => field.alias.value
    );
    assert.deepEqual(
      names,
      indexes.map((i) => "l" + i)
    );
    aliases.push(...names);
    for (const locale of LOCALES) {
      const variables = landingTotalsVariables(locale, { group });
      assert.deepEqual(Object.keys(variables), ["locale", ...names]);
      for (const i of indexes) {
        const filters = variables["l" + i];
        const landing = registry.CATALOG_LANDINGS[i];
        assert.ok(filters);
        assert.deepEqual(filters, registry.landingCountFilters(landing));
        if (landing.section === "hookah" && fresh.includes(landing.slug)) {
          const { picked, fill } = registry.landingSelectionFilters(landing);
          assert.deepEqual(filters, { or: [picked, fill] });
        }
      }
    }
  }
  assert.equal(new Set(aliases).size, registry.CATALOG_LANDINGS.length);
});

const alternates = (locale, path, suffix = "") => ({
  canonical: `${BASE}/${locale}/${path}${suffix}`,
  languages: {
    uk: `${BASE}/uk/${path}${suffix}`,
    ru: `${BASE}/ru/${path}${suffix}`,
    "x-default": `${BASE}/uk/${path}${suffix}`
  }
});

for (const locale of LOCALES) {
  const messages = realMessages[locale];
  const { Breadcrumb: names } = messages;
  const menu = Object.fromEntries(
    messages.Nav.menu.map(({ link, name, list }) => [link, { name, list }])
  );

  test(`a Swipe city page shows its selection, delivery block, texts and FAQ in ${locale}`, async (t) => {
    withBase(t);
    for (const city of CITY_SLUGS) {
      const texts = messages.CityLandings.swipe.Cities[city];
      const calls = [];
      const route = loadLanding({
        calls,
        answer: strapi({ total: 30 })
      }).catalogLandingRoute("swipe", city);
      const path = `tobacco/swipe/${city}`;

      assert.ok(registry.catalogLandingOf("swipe", city).selection, city);
      const metadata = await route.generateMetadata(request(locale));
      assert.equal(metadata.robots, undefined, city);
      assert.deepEqual(metadata.alternates, alternates(locale, path));
      assert.equal(metadata.openGraph.url, `${BASE}/${locale}/${path}`);
      assert.doesNotMatch(metadata.description, /\{\w+\}/);
      const second = await route.generateMetadata(
        request(locale, { page: "2" })
      );
      assert.deepEqual(second.alternates, alternates(locale, path));

      const tree = await route.Page(request(locale));
      const order = [tree.props.children]
        .flat(Infinity)
        .filter(Boolean)
        .map(({ type }) => type);
      assert.deepEqual(order, [
        Head,
        Breadcrumb,
        LandingSelection,
        CityDelivery,
        SectionFAQ
      ]);
      const selection = find(tree, LandingSelection).props;
      assert.equal(selection.label, texts.title);
      assert.deepEqual(
        selection.products.map(({ attributes }) => attributes.odId),
        registry
          .catalogLandingOf("swipe", city)
          .selection.products.map(({ id }) => id)
      );
      assert.match(
        selection.heading,
        new RegExp(messages.CityDelivery.Cities[city].of)
      );
      assert.deepEqual(selection.all, {
        href: `/${locale}/tobacco/swipe`,
        label: messages.CityDelivery.all.swipe
      });
      const delivery = find(tree, CityDelivery).props;
      assert.equal(delivery.locale, locale);
      assert.equal(delivery.block.items.length, 5);
      assert.match(
        delivery.sameCity,
        new RegExp(`/${locale}/hookah/${city}\\)`)
      );
      const copy = selection.intro;
      assert.ok(copy.length);
      assert.doesNotMatch(JSON.stringify(copy), /\{\w+\}/);
      assert.equal(
        find(tree, SectionFAQ).props.nameTranslations,
        `CityLandings.swipe.Cities.${city}`
      );
      const { structuredData } = find(tree, Head).props;
      assert.equal(structuredData["@type"], "FAQPage");
      assert.equal(structuredData.mainEntity.length, texts.faq.length);

      const crumbs = breadcrumbJsonLd(
        find(tree, Breadcrumb).props
      ).itemListElement;
      assert.deepEqual(
        crumbs.map(({ name }) => name),
        [
          names.home,
          menu["/tobacco"].name,
          messages.CityLandings.swipe.crumb,
          texts.name
        ]
      );
      assert.deepEqual(
        crumbs.map(({ item }) => item),
        [
          `${BASE}/${locale}`,
          `${BASE}/${locale}/tobacco`,
          `${BASE}/${locale}/tobacco/swipe`,
          `${BASE}/${locale}/${path}`
        ]
      );
      assert.ok(calls.length > 0, city);
    }
  });

  test(`a Swipe city selection with nothing in stock is noindex in ${locale}`, async (t) => {
    withBase(t);
    const route = loadLanding({
      answer: strapi({ total: 0 })
    }).catalogLandingRoute("swipe", "lviv");
    const metadata = await route.generateMetadata(request(locale));
    assert.deepEqual(metadata.robots, { index: false, follow: true });
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "tobacco/swipe/lviv")
    );
    const tree = await route.Page(request(locale));
    assert.deepEqual(find(tree, LandingSelection).props.products, []);
  });

  test(`city listings without selections require translated texts and products in ${locale}`, async (t) => {
    withBase(t);
    const load = createLoader(
      pageStubs(realMessages, strapi({ total: 60 }), [])
    );
    const sitemap = load(resolve(src, "app/sitemapCatalogLandings.ts")).default;
    const { landingCityMenu } = load(resolve(src, "lib/landingCityLinks.ts"));
    const empty = loadLanding();
    for (const section of ["bong", "coal", "pod"]) {
      const menu = landingCityMenu(messages, locale, section);
      for (const city of CITY_SLUGS.filter(
        (slug) => !MAIN_CITIES.includes(slug) && !fresh.includes(slug)
      )) {
        const path = `${LANDING_SECTIONS[section].path}/${city}`;
        const route = load(join(appDir, "[locale]", path, "page.tsx"));
        const metadata = await route.generateMetadata(request(locale));
        const totals = { [path]: 5 };
        const urls = sitemap(
          { uk: new Map(), ru: new Map() },
          { uk: totals, ru: totals }
        ).map(({ url }) => url);
        const href = `/${locale}/${path}`;
        const translated = Boolean(
          registry.getCatalogLandingMessages(messages, section, city)
        );
        assert.equal(urls.includes(BASE + href), translated, path);
        assert.equal(
          menu.links.some((item) => item.href === href),
          translated,
          path
        );
        if (!translated) {
          assert.equal(metadata.robots.index, false, path);
          await assert.rejects(
            route.default(request(locale)),
            isNotFound,
            path
          );
          continue;
        }
        assert.equal(metadata.robots, undefined, path);
        assert.deepEqual(metadata.alternates, alternates(locale, path));
        const tree = await route.default(request(locale));
        const listing = find(tree, ProductsPage).props;
        assert.equal(listing.category, LANDING_SECTIONS[section].category);
        assert.equal(listing.type, LANDING_SECTIONS[section].type);
        assert.equal(listing.landing, undefined, path);
        const later = await route.generateMetadata(
          request(locale, { page: "2" })
        );
        assert.equal(later.robots.index, false, path);
        const unavailable = await empty
          .catalogLandingRoute(section, city)
          .generateMetadata(request(locale));
        assert.equal(unavailable.robots.index, false, path);
      }
    }
  });

  for (const [scenario, incomplete, slug = "rivne", onlySection] of [
    [
      "missing selection copy",
      (entry) => ({ ...entry, selectionText: undefined }),
      "ivano-frankivsk",
      "swipe"
    ],
    ["missing", () => undefined],
    ["blank heading only", () => ({ title: "" })],
    [
      "metadata without content",
      (entry) => ({ ...entry, sections: [], faq: [] })
    ]
  ]) {
    test(`${scenario} city texts prevent indexing and links only in the affected locale in ${locale}`, async (t) => {
      withBase(t);
      const other = locale === "uk" ? "ru" : "uk";
      const localized = structuredClone(realMessages);
      const m = localized[locale];
      const entries = {
        hookah: m.Hookah.Landings,
        swipe: m.CityLandings.swipe.Cities,
        bong: m.CityLandings.bong.Cities,
        coal: m.CityLandings.coal.Cities,
        pod: m.Pod.Types["pod-systemy"].Landings
      };
      const sections = onlySection ? [onlySection] : Object.keys(entries);
      for (const section of sections) {
        const entriesByCity = entries[section];
        const entry = incomplete(entriesByCity[slug]);
        if (entry) entriesByCity[slug] = entry;
        else delete entriesByCity[slug];
      }
      const loader = createLoader({
        ...pageStubs(localized, strapi({ total: 5 }), []),
        "../../messages/uk.json": localized.uk,
        "../../messages/ru.json": localized.ru
      });
      const sitemap = loader(
        resolve(src, "app/sitemapCatalogLandings.ts")
      ).default;
      const { landingCityMenu } = loader(
        resolve(src, "lib/landingCityLinks.ts")
      );
      const { catalogLandingRoute } = loader(
        resolve(src, "lib/catalogLanding.tsx")
      );
      for (const section of sections) {
        const landing = registry.catalogLandingOf(section, slug);
        const path = registry.landingPath(landing);
        const sibling = registry.catalogLandingOf(
          section === "hookah" ? "swipe" : "hookah",
          slug
        );
        for (const language of LOCALES) {
          assert.equal(
            registry
              .sameCityLandings(sibling, localized[language])
              .some((x) => x.section === section),
            language === other,
            path
          );
        }
        const totals = { [path]: 5 };
        assert.deepEqual(
          sitemap(
            { uk: new Map(), ru: new Map() },
            { uk: totals, ru: totals }
          ).map(({ url }) => url),
          [`${BASE}/${other}/${path}`],
          path
        );
        const route = catalogLandingRoute(section, slug);
        const missing = await route.generateMetadata(request(locale));
        assert.equal(missing.robots.index, false, path);
        assert.equal(missing.alternates, undefined, path);
        await assert.rejects(route.Page(request(locale)), isNotFound, path);
        const translated = await route.generateMetadata(request(other));
        assert.equal(translated.robots, undefined, path);
        assert.equal(
          translated.alternates.canonical,
          `${BASE}/${other}/${path}`
        );
        assert.equal(translated.alternates.languages, undefined);
        if (["bong", "coal", "pod"].includes(section)) {
          const tree = await route.Page(request(other));
          assert.equal(
            find(tree, ProductsPage).props.category,
            LANDING_SECTIONS[section].category
          );
          assert.equal(find(tree, LandingSelection), undefined);
        }
        if (section !== "hookah") {
          for (const language of LOCALES) {
            const menu = landingCityMenu(
              localized[language],
              language,
              section
            );
            assert.equal(
              menu.links.some(({ href }) => href === `/${language}/${path}`),
              language === other,
              path
            );
          }
        }
      }
    });
  }

  test(`unregistered city routes return not found in ${locale}`, async () => {
    const route = loadLanding().catalogLandingRoute("swipe", "london");
    await assert.rejects(route.Page(request(locale)), isNotFound);
    await assert.rejects(route.generateMetadata(request(locale)), isNotFound);
  });
}

const loadBrandPage = (messages) =>
  createLoader({
    ...pageStubs(messages, strapi({ total: 5 }), []),
    "@/lib/server": {
      cachedQuery: async (request) =>
        operationOf(request) === "GetBrandBySlug"
          ? {
              loading: false,
              data: {
                brands: {
                  data: [
                    { attributes: { name: "Swipe", logo: { data: null } } }
                  ]
                }
              }
            }
          : strapi({ total: 5 })(request)
    }
  })(resolve(src, "app/[locale]/tobacco/[brand]/page.tsx"));

for (const locale of LOCALES) {
  test(`the Swipe brand page links its Kyiv page in its text and every city from a menu below the grid in ${locale}`, async () => {
    const messages = realMessages[locale];
    const page = loadBrandPage(realMessages);
    const tree = await page.default({
      params: { locale, brand: "swipe" },
      searchParams: {}
    });
    const order = [tree.props.children]
      .flat(Infinity)
      .filter(Boolean)
      .map(({ type }) => type);
    const text = find(tree, SectionText);
    assert.ok(order.indexOf(BrandPage) < order.indexOf(SectionText));
    assert.ok(order.indexOf(SectionText) < order.indexOf(SectionFAQ));
    const guide = messages.Tobacco.Brands.swipe.sections;
    const { sections, summary } = messages.CityLandings.swipe.Links;
    assert.deepEqual(text.props.sections, [...guide, ...sections]);
    const links = markdownLinks(sections[0].paragraphs.join(" ")).map(
      ([href]) => href
    );
    assert.deepEqual(links, [
      `/${locale}/tobacco/swipe/kyiv`,
      `/${locale}/delivery-payment`
    ]);
    const menu = text.props.children.props;
    assert.equal(menu.summary, summary);
    assert.deepEqual(
      menu.links,
      CITY_SLUGS.map((city) => ({
        href: `/${locale}/tobacco/swipe/${city}`,
        name: messages.CityDelivery.Cities[city].name
      }))
    );
    const other = await page.default({
      params: { locale, brand: "darkside" },
      searchParams: {}
    });
    assert.equal(find(other, SectionText), undefined);
  });
}

test("one-page selections reject further pages before loading any cards", async () => {
  for (const locale of LOCALES) {
    for (const [section, slug] of [
      ["swipe", "kyiv"],
      ["hookah", "kalyany-dlia-domu"],
      ["hookah", "lviv"]
    ]) {
      const calls = [];
      const route = loadLanding({ calls }).catalogLandingRoute(section, slug);
      for (const page of ["2", ["1", "3"], "10000", "9".repeat(500)]) {
        await assert.rejects(
          route.Page(request(locale, { page, sort: "cheap" })),
          isNotFound,
          `${locale}/${section}/${slug}`
        );
        const metadata = await route.generateMetadata(
          request(locale, { page, sort: "cheap" })
        );
        assert.equal(metadata.robots, undefined);
      }
      assert.deepEqual(calls, []);
    }
  }
});

test("clean Swipe city URLs are served from their static copy, and a selection moves its list parameters to its clean URL", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const { NextRequest } = appRequire("next/server");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  try {
    const middleware = createLoader({})(join(src, "middleware.ts")).default;
    for (const locale of LOCALES) {
      for (const city of CITY_SLUGS) {
        const path = `/${locale}/tobacco/swipe/${city}`;
        const response = await middleware(
          new NextRequest(`https://store.example${path}`)
        );
        assert.equal(
          response.headers.get("x-middleware-rewrite"),
          `https://store.example/${locale}/cached-listing/tobacco/swipe/${city}`
        );
        for (const query of ["?page=1", "?sort=cheap"]) {
          const listed = await middleware(
            new NextRequest(`https://store.example${path}${query}`)
          );
          assert.equal(listed.status, 308, path);
          assert.equal(
            listed.headers.get("location"),
            `https://store.example${path}`
          );
        }
        const tracked = await middleware(
          new NextRequest(`https://store.example${path}?utm_source=x`)
        );
        assert.equal(
          tracked.headers.get("x-middleware-rewrite"),
          `https://store.example/${locale}/cached-listing/tobacco/swipe/${city}`
        );
        const direct = await middleware(
          new NextRequest(
            `https://store.example/${locale}/cached-listing/tobacco/swipe/${city}`
          )
        );
        assert.equal(direct.status, 404);
      }
      const product = `https://store.example/${locale}/tobacco/swipe/126-beztyutyunova-sumish`;
      const response = await middleware(new NextRequest(product));
      assert.equal(response.headers.get("x-middleware-rewrite"), product);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the home landing moves list parameters to its clean URL", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const { NextRequest } = appRequire("next/server");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  try {
    const middleware = createLoader({})(join(src, "middleware.ts")).default;
    for (const locale of LOCALES) {
      const url = `https://store.example/${locale}/hookah/kalyany-dlia-domu`;
      const clean = await middleware(new NextRequest(url));
      assert.equal(
        clean.headers.get("x-middleware-rewrite"),
        `https://store.example/${locale}/cached-listing/hookah/kalyany-dlia-domu`
      );
      for (const query of ["?page=1", "?sort=cheap"]) {
        const listed = await middleware(new NextRequest(url + query));
        assert.equal(listed.status, 308, query);
        assert.equal(listed.headers.get("location"), url, query);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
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

test("city landings enter the sitemap only with products and texts in that locale", async (t) => {
  withBase(t);
  const { landingPath, CATALOG_LANDINGS } = registry;
  const swipePaths = CATALOG_LANDINGS.filter(
    ({ section }) => section === "swipe"
  ).map(landingPath);
  const sitemapLandings = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const index = { uk: new Map(), ru: new Map() };
  const date = new Date("2026-03-01T10:00:00.000Z");
  index.uk.set("tobacco/swipe", date);
  const totals = Object.fromEntries(swipePaths.map((path) => [path, 4]));
  const entries = sitemapLandings(index, {
    uk: { ...totals, "tobacco/swipe/lviv": 0 },
    ru: {}
  });
  const hasTexts = (locale, city) =>
    typeof realMessages[locale].CityLandings?.swipe?.Cities?.[city]?.title ===
    "string";
  assert.deepEqual(
    entries.map(({ url }) => url),
    CITY_SLUGS.filter((city) => city !== "lviv" && hasTexts("uk", city)).map(
      (city) => `${BASE}/uk/tobacco/swipe/${city}`
    )
  );
  for (const entry of entries) {
    assert.equal(
      entry.lastModified.toISOString(),
      registry.CITY_PAGES_EDITED_AT.toISOString()
    );
    assert.equal(entry.priority, 0.5);
  }
  const sitemap = createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({
        uk: [product("2-swipe-mint", "tobacco", "swipe")],
        ru: []
      })
    },
    "@/lib/landingTotals": {
      fetchLandingTotals: async () => totals
    }
  })(resolve(src, "app/sitemapEntries.ts")).default;
  const urls = (await sitemap()).map(({ url }) => url);
  for (const city of CITY_SLUGS) {
    for (const locale of LOCALES) {
      assert.equal(
        urls.includes(`${BASE}/${locale}/tobacco/swipe/${city}`),
        hasTexts(locale, city),
        `${locale} ${city}`
      );
    }
  }
});

test("the sitemap skips landing totals when no product sits under a landing section", async (t) => {
  withBase(t);
  let totalsRequested = false;
  const sitemap = createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({
        uk: [product("3-darkside-mint", "tobacco", "darkside")],
        ru: []
      })
    },
    "@/lib/landingTotals": {
      fetchLandingTotals: async () => {
        totalsRequested = true;
        return {};
      }
    }
  })(resolve(src, "app/sitemapEntries.ts")).default;
  const urls = (await sitemap()).map(({ url }) => url);
  assert.equal(totalsRequested, false);
  assert.ok(urls.includes(`${BASE}/uk/tobacco/darkside/3-darkside-mint`));
});

const EXPANDED_SECTIONS = ["bong", "coal"];

test("city landings remain indexable and render when the CMS predates city reviews", async (t) => {
  withBase(t);
  const oldCms = strapi({ total: 5 });
  const calls = [];
  const route = loadLanding({
    messages: realMessages,
    calls,
    answer: (request) => {
      if (operationOf(request) === "GetCityReviews") {
        throw new (appRequire("@apollo/client").ApolloError)({
          graphQLErrors: [
            {
              message: 'Cannot query field "cityReviews" on type "Query".',
              extensions: { code: "GRAPHQL_VALIDATION_FAILED" }
            }
          ]
        });
      }
      return oldCms(request);
    }
  }).catalogLandingRoute("coal", "kharkiv");

  const props = request("uk");
  const metadata = await route.generateMetadata(props);
  assert.equal(metadata.robots, undefined);
  const page = await route.Page(props);
  assert.deepEqual(
    page.props.children.filter(Boolean).map(({ type }) => type),
    [Head, Breadcrumb, LandingSelection, CityDelivery, SectionFAQ]
  );
  assert.ok(find(page, LandingSelection).props.products.length > 0);
  assert.equal(
    calls.filter((request) => operationOf(request) === "GetCityReviews").length,
    1
  );
});

for (const locale of LOCALES) {
  test(`bong and coal city pages select their own products and metadata in ${locale}`, async (t) => {
    withBase(t);
    for (const section of EXPANDED_SECTIONS) {
      for (const city of [...MAIN_CITIES, ...fresh]) {
        const landing = registry.catalogLandingOf(section, city);
        const path = registry.landingPath(landing);
        const texts = realMessages[locale].CityLandings[section].Cities[city];
        const calls = [];
        const route = loadLanding({
          messages: realMessages,
          answer: strapi({ total: 5 }),
          calls
        }).catalogLandingRoute(section, city);
        const metadata = await route.generateMetadata(request(locale));
        assert.equal(metadata.title, texts.Metadata.title, path);
        assert.doesNotMatch(metadata.description, /\{\w+\}/, path);
        assert.equal(metadata.robots, undefined, path);
        assert.deepEqual(metadata.alternates, alternates(locale, path));
        const tree = await route.Page(request(locale));
        const selection = find(tree, LandingSelection).props;
        assert.equal(selection.label, texts.title);
        assert.deepEqual(
          selection.products.map(({ attributes }) => attributes.odId),
          landing.selection.products.map(({ id }) => id)
        );
        assert.equal(
          selection.all.href,
          `/${locale}/${registry.LANDING_SECTIONS[section].path}`
        );
        assert.equal(
          find(tree, Head).props.structuredData.mainEntity.length,
          texts.faq.length
        );
        const delivery = find(tree, CityDelivery).props;
        assert.equal(delivery.block.items.length, section === "bong" ? 5 : 4);
        assert.equal(
          registry.sameCityLandings(landing, realMessages[locale]).length,
          4
        );
        assert.ok(
          calls.some(
            ({ variables }) =>
              variables.city === city && variables.section === section
          )
        );
        const empty = await loadLanding({ messages: realMessages })
          .catalogLandingRoute(section, city)
          .generateMetadata(request(locale));
        assert.deepEqual(empty.robots, { index: false, follow: true }, path);
      }
    }
  });
}

test("city routes serve cached copies and only selections strip list parameters", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const { NextRequest } = appRequire("next/server");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  try {
    const middleware = createLoader({})(join(src, "middleware.ts")).default;
    for (const locale of LOCALES) {
      for (const section of [...EXPANDED_SECTIONS, "pod", "hookah"]) {
        for (const city of CITY_SLUGS) {
          const path = registry.landingPath(
            registry.catalogLandingOf(section, city)
          );
          const url = `https://store.example/${locale}/${path}`;
          const response = await middleware(new NextRequest(url));
          assert.equal(
            response.headers.get("x-middleware-rewrite"),
            `https://store.example/${locale}/cached-listing/${path}`
          );
          const redirect = await middleware(
            new NextRequest(`${url}?page=1&sort=cheap&utm_source=test`)
          );
          if (
            section === "hookah" ||
            MAIN_CITIES.includes(city) ||
            fresh.includes(city)
          ) {
            assert.equal(redirect.status, 308);
            assert.equal(
              redirect.headers.get("location"),
              `${url}?utm_source=test`
            );
          } else {
            assert.equal(redirect.headers.get("location"), null, path);
          }
          const copy = join(
            appDir,
            "[locale]",
            "cached-listing",
            path,
            "page.tsx"
          );
          assert.ok(
            readFileSync(copy, "utf8").includes(
              `from "@/app/[locale]/${path}/page";`
            )
          );
        }
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("city sitemap entries are never dated before the city texts", (t) => {
  withBase(t);
  const sitemapLandings = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const edited = registry.CITY_PAGES_EDITED_AT;
  const before = new Date(edited.getTime() - 86_400_000);
  const after = new Date(edited.getTime() + 86_400_000);
  const index = {
    uk: new Map([
      ["bong/bonhy", before],
      ["coal", after]
    ]),
    ru: new Map()
  };
  const totals = {
    "bong/bonhy/kyiv": 3,
    "coal/kyiv": 2
  };
  const entries = sitemapLandings(index, {
    uk: totals,
    ru: { ...totals, "coal/kyiv": 0 }
  }).filter(({ url }) => /\/(bong\/bonhy|coal)\/kyiv$/.test(url));
  assert.deepEqual(
    entries.map(({ url, lastModified }) => [url, lastModified.toISOString()]),
    [
      [`${BASE}/uk/bong/bonhy/kyiv`, edited.toISOString()],
      [`${BASE}/ru/bong/bonhy/kyiv`, edited.toISOString()],
      [`${BASE}/uk/coal/kyiv`, after.toISOString()]
    ]
  );
  const facet = sitemapLandings(
    { uk: new Map([["hookah", before]]), ru: new Map() },
    {
      uk: { "hookah/kalyany-do-1500-hrn": 4 },
      ru: {}
    }
  ).find(({ url }) => url.endsWith("/uk/hookah/kalyany-do-1500-hrn"));
  assert.equal(facet.lastModified, before);
});
