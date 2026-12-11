import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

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
const INDEXABLE = ["kyiv", "kharkiv", "lviv", "odesa", "dnipro"];

// The registry with bong cities switched on, as the one config entry would do.
const withBongCities = (code, options) =>
  runInThisContext(
    options.filename.endsWith(`${sep}catalogLandings.ts`)
      ? code.replace(
          /(namespace: "CityLandings\.bong\.Cities",[\s\S]*?cities: )\[[^\]]*\]/,
          "$1exports.CITY_SLUGS"
        )
      : code,
    options
  );

// The registry with one section's indexable cities narrowed, as the config field would do.
const withIndexable = (path, cities) => (code, options) =>
  runInThisContext(
    options.filename.endsWith(`${sep}catalogLandings.ts`)
      ? code.replace(
          new RegExp(`(path: "${path}",[\\s\\S]*?indexable: )[A-Z_]+`),
          `$1${JSON.stringify(cities)}`
        )
      : code,
    options
  );
const withSwipeIndexable = (cities) => withIndexable("tobacco/swipe", cities);
const withHookahIndexable = (cities) => withIndexable("hookah", cities);

const cityTexts = (city, prefix) => ({
  name: `${prefix} ${city}`,
  title: `${prefix} ${city} heading`,
  Metadata: {
    title: `${prefix} ${city} title | Hookah Store`,
    description: `${prefix} ${city} description`
  },
  delivery: [{ title: `Delivery ${city}`, paragraphs: ["Delivery text"] }],
  sections: [{ title: `About ${city}`, paragraphs: ["About text"] }],
  faq: [
    { title: "Question one?", subtitle: "Answer one." },
    { title: "Question two?", subtitle: "Answer two." }
  ]
});

const sectionTexts = (prefix, crumb) => ({
  ...(crumb ? { crumb } : {}),
  Links: {
    label: `${prefix} cities`,
    sections: [{ title: `${prefix} in cities`, paragraphs: ["Links text"] }]
  },
  Cities: Object.fromEntries(
    CITY_SLUGS.map((city) => [city, cityTexts(city, prefix)])
  )
});

// Real messages plus landing texts for both new sections, so routing is checked apart from the copy.
const markdownLinks = (text) =>
  [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, name, href]) => [
    href,
    name
  ]);

const messagesWithTexts = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    {
      ...realMessages[locale],
      CityLandings: {
        ...realMessages[locale].CityLandings,
        swipe: realMessages[locale].CityLandings?.swipe ?? {
          ...sectionTexts("Swipe", "Swipe")
        },
        bong: sectionTexts("Bong")
      }
    }
  ])
);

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
  assert.deepEqual([...landingCities("swipe")], [...CITY_SLUGS]);
  for (const key of ["bong", "coal"]) {
    assert.deepEqual([...landingCities(key)], ["kyiv"], key);
    assert.deepEqual([...registry.indexableLandingCities(key)], ["kyiv"], key);
  }
  assert.equal(new Set(CITY_SLUGS).size, 12);
  for (const key of ["hookah", "swipe"])
    assert.deepEqual([...registry.indexableLandingCities(key)], INDEXABLE);
  assert.deepEqual([...registry.indexableLandingCities("pod")], ["kyiv"]);
  for (const { section, city, slug, indexable } of registry.CATALOG_LANDINGS)
    assert.equal(
      indexable,
      !city || (section === "pod" ? slug === "kyiv" : INDEXABLE.includes(slug)),
      `${section}/${slug}`
    );
  assert.ok(
    registry.CATALOG_LANDINGS.filter(({ city }) => city).every(
      ({ filter }) => filter === null
    )
  );
  const closed = createLoader(
    {},
    withSwipeIndexable(["kyiv"])
  )(resolve(src, LANDINGS_MODULE));
  assert.deepEqual([...closed.indexableLandingCities("swipe")], ["kyiv"]);
  assert.deepEqual([...closed.landingCities("swipe")], [...CITY_SLUGS]);
  assert.deepEqual([...closed.indexableLandingCities("hookah")], INDEXABLE);
  const { parseOdId, parseProductUrl } = createLoader({})(
    resolve(src, "utils/seo/productRoute.ts")
  );
  for (const city of CITY_SLUGS) {
    assert.match(city, /^[a-z]+$/, city);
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

test("a city page links the same city's pages of other sections only while they are indexable", () => {
  const sameCity = (loaded, section, slug) =>
    loaded
      .sameCityLandings(loaded.catalogLandingOf(section, slug))
      .map(({ section: other }) => other);
  assert.deepEqual(sameCity(registry, "hookah", "kyiv"), [
    "swipe",
    "bong",
    "coal",
    "pod"
  ]);
  assert.deepEqual(sameCity(registry, "swipe", "rivne"), []);
  assert.deepEqual(sameCity(registry, "pod", "lviv"), ["hookah", "swipe"]);
  const closed = createLoader(
    {},
    withSwipeIndexable(["kyiv"])
  )(resolve(src, LANDINGS_MODULE));
  assert.deepEqual(sameCity(closed, "hookah", "kyiv"), [
    "swipe",
    "bong",
    "coal",
    "pod"
  ]);
  assert.deepEqual(sameCity(closed, "hookah", "odesa"), []);
  assert.deepEqual(sameCity(closed, "hookah", "rivne"), []);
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
      GetLandingPicks: selection,
      GetLandingFill: selection,
      GetLandingSelection: selection,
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
  messages = messagesWithTexts,
  answer = strapi(),
  calls = [],
  bongCities = false,
  transform = bongCities ? withBongCities : undefined
} = {}) =>
  createLoader(
    pageStubs(messages, answer, calls),
    transform
  )(resolve(src, "lib/catalogLanding.tsx"));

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

const alternates = (locale, path, suffix = "") => ({
  canonical: `${BASE}/${locale}/${path}${suffix}`,
  languages: {
    uk: `${BASE}/uk/${path}${suffix}`,
    ru: `${BASE}/ru/${path}${suffix}`,
    "x-default": `${BASE}/uk/${path}${suffix}`
  }
});

const listFilters = (calls) =>
  calls.flatMap(({ variables }) =>
    variables?.filters ? [variables.filters.and?.[0] ?? variables.filters] : []
  );

for (const locale of LOCALES) {
  const messages = messagesWithTexts[locale];
  const { Breadcrumb: names } = messages;
  const menu = Object.fromEntries(
    messages.Nav.menu.map(({ link, name, list }) => [link, { name, list }])
  );

  test(`a Swipe city page shows its selection, or the whole Swipe section where it is noindex, then its delivery block, texts and FAQ in ${locale}`, async (t) => {
    withBase(t);
    for (const city of CITY_SLUGS) {
      const texts = messages.CityLandings.swipe.Cities[city];
      const calls = [];
      const route = loadLanding({
        calls,
        answer: strapi({ total: 30 })
      }).catalogLandingRoute("swipe", city);
      const path = `tobacco/swipe/${city}`;

      const indexable = INDEXABLE.includes(city);
      const metadata = await route.generateMetadata(request(locale));
      assert.deepEqual(
        metadata.robots,
        indexable ? undefined : { index: false, follow: true },
        city
      );
      assert.deepEqual(metadata.alternates, alternates(locale, path));
      assert.equal(metadata.openGraph.url, `${BASE}/${locale}/${path}`);
      assert.doesNotMatch(metadata.description, /\{\w+\}/);
      const second = await route.generateMetadata(
        request(locale, { page: "2" })
      );
      assert.deepEqual(
        second.alternates,
        alternates(locale, path, indexable ? "" : "?page=2")
      );

      const tree = await route.Page(request(locale));
      const order = [tree.props.children]
        .flat(Infinity)
        .filter(Boolean)
        .map(({ type }) => type);
      assert.deepEqual(
        order,
        indexable
          ? [
              Head,
              Breadcrumb,
              LandingSelection,
              CityDelivery,
              SectionText,
              SectionFAQ
            ]
          : [
              Head,
              Breadcrumb,
              Head,
              BrandPage,
              CityDelivery,
              SectionText,
              SectionFAQ
            ]
      );
      if (indexable) {
        const selection = find(tree, LandingSelection).props;
        assert.equal(selection.label, texts.title);
        assert.deepEqual(
          selection.products.map(({ attributes }) => attributes.odId),
          registry
            .catalogLandingOf("swipe", city)
            .selection.products.map(({ id }) => id)
        );
        assert.match(
          selection.subtitle,
          new RegExp(messages.CityDelivery.Cities[city].of)
        );
        assert.deepEqual(selection.all, {
          href: `/${locale}/tobacco/swipe`,
          label: messages.CityDelivery.all.swipe
        });
      } else {
        const listing = find(tree, BrandPage).props;
        assert.equal(listing.label, texts.title);
        assert.equal(listing.slugBrand, "swipe");
      }
      const delivery = find(tree, CityDelivery).props;
      assert.equal(delivery.locale, locale);
      assert.equal(delivery.block.items.length, 5);
      if (indexable)
        assert.match(
          delivery.sameCity,
          new RegExp(`/${locale}/hookah/${city}\\)`)
        );
      else assert.equal(delivery.sameCity, undefined, city);
      const { sections } = find(tree, SectionText).props;
      assert.equal(sections.length, texts.sections.length);
      assert.doesNotMatch(JSON.stringify(sections), /\{\w+\}/);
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

  test(`a city left out of the indexable list renders noindex, follow in ${locale}`, async (t) => {
    withBase(t);
    const load = (cities) =>
      loadLanding({
        answer: strapi({ total: 60 }),
        transform: cities && withSwipeIndexable(cities)
      });
    const open = await load()
      .catalogLandingRoute("swipe", "lviv")
      .generateMetadata(request(locale));
    assert.equal(open.robots, undefined);
    const closed = load(["kyiv"]);
    for (const query of [{}, { page: "2" }]) {
      const metadata = await closed
        .catalogLandingRoute("swipe", "lviv")
        .generateMetadata(request(locale, query));
      assert.deepEqual(metadata.robots, { index: false, follow: true });
      assert.deepEqual(
        metadata.alternates,
        alternates(locale, "tobacco/swipe/lviv")
      );
    }
    const kept = await closed
      .catalogLandingRoute("swipe", "kyiv")
      .generateMetadata(request(locale));
    assert.equal(kept.robots, undefined);
    const hookah = await closed
      .catalogLandingRoute("hookah", "lviv")
      .generateMetadata(request(locale));
    assert.equal(hookah.robots, undefined);
  });

  test(`a hookah city left out of its indexable list renders noindex, follow and leaves the others open in ${locale}`, async (t) => {
    withBase(t);
    const open = [
      "kyiv",
      "kharkiv",
      "lviv",
      "odesa",
      "dnipro",
      "zaporizhzhia",
      "vinnytsia",
      "poltava"
    ];
    const closed = loadLanding({
      answer: strapi({ total: 60 }),
      transform: withHookahIndexable(open)
    });
    const closedRegistry = createLoader(
      {},
      withHookahIndexable(open)
    )(resolve(src, LANDINGS_MODULE));
    assert.deepEqual(
      [...closedRegistry.indexableLandingCities("hookah")],
      open
    );
    assert.deepEqual(
      [...closedRegistry.indexableLandingCities("swipe")],
      INDEXABLE
    );
    for (const slug of CITY_SLUGS) {
      const metadata = await closed
        .catalogLandingRoute("hookah", slug)
        .generateMetadata(request(locale));
      assert.deepEqual(
        metadata.robots,
        open.includes(slug) ? undefined : { index: false, follow: true },
        slug
      );
      assert.deepEqual(
        metadata.alternates,
        alternates(locale, `hookah/${slug}`),
        slug
      );
    }
  });

  test(`a section without city texts or config has no city landing in ${locale}`, async () => {
    const withoutTexts = {
      ...messagesWithTexts,
      [locale]: { ...messages, CityLandings: {} }
    };
    for (const [section, slug, options] of [
      ["swipe", "kyiv", { messages: withoutTexts }],
      ["bong", "odesa", {}],
      ["bong", "kyiv", { messages: withoutTexts }],
      ["bong", "odesa", { messages: withoutTexts, bongCities: true }],
      ["coal", "odesa", {}],
      ["coal", "kyiv", { messages: withoutTexts }]
    ]) {
      const { catalogLandingRoute } = loadLanding({
        ...options,
        answer: strapi({ total: 5 })
      });
      const route = catalogLandingRoute(section, slug);
      await assert.rejects(route.Page(request(locale)), isNotFound, section);
      await assert.rejects(
        route.generateMetadata(request(locale)),
        isNotFound,
        section
      );
    }
    const { catalogLandingRoute } = loadLanding();
    await assert.rejects(
      catalogLandingRoute("swipe", "london").Page(request(locale)),
      isNotFound
    );
  });

  test(`bong city landings render once their config entry and texts exist in ${locale}`, async (t) => {
    withBase(t);
    const calls = [];
    const { catalogLandingRoute } = loadLanding({
      bongCities: true,
      answer: strapi({ total: 5 }),
      calls
    });
    const texts = messages.CityLandings.bong.Cities.odesa;
    const route = catalogLandingRoute("bong", "odesa");
    const metadata = await route.generateMetadata(request(locale));
    assert.equal(metadata.title, texts.Metadata.title);
    assert.equal(metadata.robots, undefined);
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "bong/bonhy/odesa")
    );
    const tree = await route.Page(request(locale));
    const { props } = find(tree, ProductsPage);
    assert.equal(props.label, texts.title);
    assert.equal(props.category, "bong");
    assert.equal(props.type, "bonhy");
    assert.equal(props.defaultPageFilter, "bong:bonhy");
    assert.equal(props.landing, undefined);
    const crumbs = breadcrumbJsonLd(
      find(tree, Breadcrumb).props
    ).itemListElement;
    assert.deepEqual(
      crumbs.map(({ item }) => item),
      [
        `${BASE}/${locale}`,
        `${BASE}/${locale}/bong`,
        `${BASE}/${locale}/bong/bonhy`,
        `${BASE}/${locale}/bong/bonhy/odesa`
      ]
    );
    assert.equal(crumbs.at(-1).name, texts.name);
    for (const filters of listFilters(calls)) {
      assert.deepEqual(filters.category, { name: { eq: "bong" } });
      assert.deepEqual(filters.type, { slugType: { eq: "bonhy" } });
    }
    const empty = await loadLanding({ bongCities: true })
      .catalogLandingRoute("bong", "odesa")
      .generateMetadata(request(locale));
    assert.deepEqual(empty.robots, { index: false, follow: true });
  });
}

const loadBrandPage = (messages, transform) =>
  createLoader(
    {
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
    },
    transform
  )(resolve(src, "app/[locale]/tobacco/[brand]/page.tsx"));

for (const locale of LOCALES) {
  test(`the Swipe brand page links its Kyiv page in its text and every city from a menu below the grid in ${locale}`, async () => {
    const messages = messagesWithTexts[locale];
    const page = loadBrandPage(messagesWithTexts);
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
      INDEXABLE.map((city) => ({
        href: `/${locale}/tobacco/swipe/${city}`,
        name: messages.CityDelivery.Cities[city].name
      }))
    );
    const other = await page.default({
      params: { locale, brand: "darkside" },
      searchParams: {}
    });
    assert.equal(find(other, SectionText), undefined);

    const closed = await loadBrandPage(
      messagesWithTexts,
      withSwipeIndexable(["kyiv", "odesa"])
    ).default({ params: { locale, brand: "swipe" }, searchParams: {} });
    assert.deepEqual(
      find(closed, SectionText).props.children.props.links.map(
        ({ href }) => href
      ),
      [`/${locale}/tobacco/swipe/kyiv`, `/${locale}/tobacco/swipe/odesa`]
    );
  });
}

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
        for (const query of ["?page=2", "?sort=cheap"]) {
          const listed = await middleware(
            new NextRequest(`https://store.example${path}${query}`)
          );
          if (INDEXABLE.includes(city)) {
            assert.equal(listed.status, 308, path);
            assert.equal(
              listed.headers.get("location"),
              `https://store.example${path}`
            );
          } else {
            assert.notEqual(listed.status, 308, path);
            assert.equal(listed.headers.get("location"), null);
          }
        }
        const tracked = `https://store.example${path}?utm_source=x`;
        const dynamic = await middleware(new NextRequest(tracked));
        assert.equal(dynamic.headers.get("x-middleware-rewrite"), tracked);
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
    INDEXABLE.filter((city) => city !== "lviv" && hasTexts("uk", city)).map(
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
  const closedEntries = createLoader(
    {},
    withSwipeIndexable(["kyiv"])
  )(resolve(src, "app/sitemapCatalogLandings.ts")).default(index, {
    uk: totals,
    ru: totals
  });
  assert.deepEqual(
    closedEntries.map(({ url }) => url),
    [`${BASE}/uk/tobacco/swipe/kyiv`, `${BASE}/ru/tobacco/swipe/kyiv`]
  );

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
        INDEXABLE.includes(city) && hasTexts(locale, city),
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

const KYIV_LISTINGS = [
  {
    section: "bong",
    path: "bong/bonhy/kyiv",
    category: "bong",
    type: "bonhy",
    filterPage: "bong:bonhy",
    crumbs: ["bong", "bong/bonhy"]
  },
  {
    section: "coal",
    path: "coal/kyiv",
    category: "coal",
    type: undefined,
    filterPage: "coal",
    crumbs: ["coal"]
  }
];

for (const locale of LOCALES) {
  test(`the Kyiv bong and coal pages list their whole section under their own texts in ${locale}`, async (t) => {
    withBase(t);
    for (const {
      section,
      path,
      category,
      type,
      filterPage,
      crumbs
    } of KYIV_LISTINGS) {
      const texts = realMessages[locale].CityLandings[section].Cities.kyiv;
      const calls = [];
      const route = loadLanding({
        messages: realMessages,
        answer: strapi({ total: 5 }),
        calls
      }).catalogLandingRoute(section, "kyiv");
      const metadata = await route.generateMetadata(request(locale));
      assert.equal(metadata.title, texts.Metadata.title, path);
      assert.equal(metadata.description, texts.Metadata.description, path);
      assert.equal(metadata.robots, undefined, path);
      assert.deepEqual(metadata.alternates, alternates(locale, path));

      const tree = await route.Page(request(locale));
      const { props } = find(tree, ProductsPage);
      assert.equal(props.label, texts.title, path);
      assert.equal(props.category, category, path);
      assert.equal(props.type, type, path);
      assert.equal(props.landing, undefined, path);
      assert.equal(props.defaultPageFilter, filterPage, path);
      const heads = [tree.props.children]
        .flat(Infinity)
        .filter((element) => element?.type === Head);
      assert.equal(heads[0].props.structuredData["@type"], "FAQPage", path);
      assert.equal(
        heads[0].props.structuredData.mainEntity.length,
        texts.faq.length
      );
      assert.ok(
        heads.some(({ key }) => key === "item-list"),
        `${path} renders the ItemList slot`
      );
      assert.deepEqual(find(tree, SectionText).props.sections, texts.sections);
      const delivery = find(tree, CityDelivery).props;
      assert.equal(delivery.block.items.length >= 4, true, path);
      assert.deepEqual(
        delivery.paragraphs,
        texts.delivery.flatMap(({ paragraphs }) => paragraphs)
      );
      const crumbItems = breadcrumbJsonLd(
        find(tree, Breadcrumb).props
      ).itemListElement;
      assert.deepEqual(
        crumbItems.map(({ item }) => item),
        [
          `${BASE}/${locale}`,
          ...crumbs.map((crumb) => `${BASE}/${locale}/${crumb}`),
          `${BASE}/${locale}/${path}`
        ]
      );
      assert.equal(crumbItems.at(-1).name, texts.name);
      assert.ok(listFilters(calls).length > 0, path);
      for (const filters of listFilters(calls)) {
        assert.deepEqual(filters.category, { name: { eq: category } });
        assert.deepEqual(filters.type, { slugType: { eq: type } });
      }

      const empty = await loadLanding({ messages: realMessages })
        .catalogLandingRoute(section, "kyiv")
        .generateMetadata(request(locale));
      assert.deepEqual(empty.robots, { index: false, follow: true }, path);

      const later = await loadLanding({
        messages: realMessages,
        answer: strapi({ total: 60 })
      })
        .catalogLandingRoute(section, "kyiv")
        .generateMetadata(request(locale, { page: "2" }));
      assert.deepEqual(later.robots, { index: false, follow: true }, path);
      assert.deepEqual(later.alternates, alternates(locale, path, "?page=2"));
    }
  });
}

test("clean Kyiv bong and coal URLs are served from their static copy", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const { NextRequest } = appRequire("next/server");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  try {
    const middleware = createLoader({})(join(src, "middleware.ts")).default;
    for (const locale of LOCALES) {
      for (const { path } of KYIV_LISTINGS) {
        const response = await middleware(
          new NextRequest(`https://store.example/${locale}/${path}`)
        );
        assert.equal(
          response.headers.get("x-middleware-rewrite"),
          `https://store.example/${locale}/cached-listing/${path}`
        );
        const copy = join(
          appDir,
          "[locale]",
          "cached-listing",
          path,
          "page.tsx"
        );
        assert.match(
          readFileSync(copy, "utf8"),
          new RegExp(`from "@/app/\\[locale\\]/${path}/page";`)
        );
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a city page that lists its whole section is never dated before the city texts", (t) => {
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
