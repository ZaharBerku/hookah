import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const Null = () => null;
const stub = (name) => {
  const component = () => null;
  Object.defineProperty(component, "name", { value: name });
  return component;
};
const Head = stub("Head");
const Breadcrumb = stub("Breadcrumb");
const SectionFAQ = stub("SectionFAQ");
const SectionText = stub("SectionText");
const CityDelivery = stub("CityDelivery");
const ProductsPage = stub("ProductsPage");
const BrandPage = stub("BrandPage");
const LandingSelection = stub("LandingSelection");
const barrel = () =>
  new Proxy(
    {},
    { get: (_, name) => (name === "__esModule" ? undefined : Null) }
  );

const TOTAL = 80;
const connection = (total, data = [], page = 1) => ({
  data,
  meta: {
    pagination: {
      page,
      pageSize: 24,
      pageCount: Math.ceil(total / 24),
      total
    }
  }
});
const relation = (attributes) => ({ data: { attributes } });
const brandRow = (slug) => ({
  id: slug,
  attributes: { name: `Brand ${slug}`, slug, logo: { data: null } }
});
const product = (variables) => ({
  id: "1",
  attributes: {
    name: `Listed on ${variables.page ?? variables.start}`,
    compositeId: `${variables.start ?? variables.page ?? 0}-listed`,
    price: 1000,
    discount: 0,
    numberOf: 1,
    category: relation({ name: "accessory" }),
    type: relation({ slugType: "chasha" }),
    brand: relation({ name: "Brand", slug: "brand" }),
    previewImage: relation({ url: "https://cdn.test/7.webp" })
  }
});

const answer = ({ variables = {} }) => ({
  data: new Proxy(
    {},
    {
      get: (_, key) => {
        if (key === "then" || typeof key === "symbol") return undefined;
        const ids = variables.filters?.and?.find((part) => part.compositeId?.in)
          ?.compositeId.in;
        if (key === "products" && ids)
          return connection(
            ids.length,
            ids.map((id) => product({ start: Number.parseInt(id, 10) }))
          );
        if (key === "products")
          return connection(
            TOTAL,
            [product(variables)],
            variables.page ?? Math.floor((variables.start ?? 0) / 24) + 1
          );
        if (key === "counted")
          return connection(variables.limit === 1 ? TOTAL : 0);
        if (key === "brands")
          return {
            data: [variables.slug ?? (variables.subtype && "gorilla")]
              .filter(Boolean)
              .map(brandRow)
          };
        return connection(0);
      }
    }
  )
});

const loadRoute = (file, copy = messages, query = answer) =>
  createLoader({
    "@/componets/atoms": barrel(),
    "@/componets/molecules": barrel(),
    "@/componets/organisms": barrel(),
    "@/componets/pages": barrel(),
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/SectionArticles": { SectionArticles: Null },
    "@/componets/organisms/SiblingBrands": { SiblingBrands: Null },
    "@/componets/organisms/BrandLinks": { BrandLinks: Null },
    "@/componets/organisms/CityMenu": { CityMenu: Null },
    "@/componets/organisms/CityDelivery": { CityDelivery },
    "@/componets/organisms/LandingSelection": { LandingSelection },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "next-intl/server": {
      getMessages: async ({ locale }) => copy[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: copy[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
      }
    },
    "@/lib/server": {
      cachedQuery: async (request) => query(request),
      getCachedQuery: async (request) => answer(request)
    }
  })(resolve(src, file));

const ROUTES = [
  ["hookah hub", "app/[locale]/hookah/page.tsx", {}],
  ["hookah brand", "app/[locale]/hookah/[brand]/page.tsx", { brand: "yahya" }],
  ["hookah landing", "app/[locale]/hookah/kalyany-do-30-sm/page.tsx", {}],
  ["coal city", "app/[locale]/coal/cherkasy/page.tsx", {}],
  ["accessory hub", "app/[locale]/accessory/page.tsx", {}],
  [
    "accessory type",
    "app/[locale]/accessory/[type]/page.tsx",
    { type: "chasha" }
  ],
  [
    "accessory subtype",
    "app/[locale]/accessory/[type]/hlyniani/page.tsx",
    { type: "chasha" }
  ],
  [
    "accessory subtype brand",
    "app/[locale]/accessory/[type]/hlyniani/[brand]/page.tsx",
    { type: "chasha", brand: "gorilla" }
  ],
  [
    "accessory brand",
    "app/[locale]/accessory/[type]/[brand]/page.tsx",
    { type: "chasha", brand: "gorilla" }
  ],
  [
    "accessory kolbi",
    "app/[locale]/accessory/[type]/page.tsx",
    { type: "kolbi" }
  ],
  ["coal hub", "app/[locale]/coal/page.tsx", {}],
  ["coal type", "app/[locale]/coal/[type]/page.tsx", { type: "kokosove" }],
  [
    "coal brand",
    "app/[locale]/coal/[type]/[brand]/page.tsx",
    { type: "kokosove", brand: "yahya" }
  ],

  ["bong hub", "app/[locale]/bong/page.tsx", {}],
  ["bong type", "app/[locale]/bong/[type]/page.tsx", { type: "bonhy" }],
  [
    "bong brand",
    "app/[locale]/bong/[type]/[brand]/page.tsx",
    { type: "bonhy", brand: "storm" }
  ],
  [
    "bong landing",
    "app/[locale]/bong/[type]/sklyani/page.tsx",
    { type: "bonhy" }
  ],
  ["pod hub", "app/[locale]/pod/page.tsx", {}],
  ["pod type", "app/[locale]/pod/[type]/page.tsx", { type: "pod-systemy" }],
  [
    "pod brand",
    "app/[locale]/pod/[type]/[brand]/page.tsx",
    { type: "pod-systemy", brand: "vaporesso" }
  ],
  ["tobacco hub", "app/[locale]/tobacco/page.tsx", {}],
  [
    "tobacco brand",
    "app/[locale]/tobacco/[brand]/page.tsx",
    { brand: "swipe" }
  ],
  ["top products", "app/[locale]/top-products/page.tsx", {}],
  ["new products", "app/[locale]/new-products/page.tsx", {}],
  ["discount products", "app/[locale]/discount-products/page.tsx", {}]
];

// The stub brands of these routes have no written texts in the messages.
const WITHOUT_WRITTEN_TEXTS = ["bong brand", "pod brand"];
const WITHOUT_FAQ_DATA = [
  ...WITHOUT_WRITTEN_TEXTS,
  "accessory subtype brand",
  "accessory brand"
];

// These brands show a bare name on page 1, so later pages add the type.
const BRAND_IN_TYPE = {
  "coal brand": {
    uk: (brand) => `Кокосове вугілля ${brand} для кальяну`,
    ru: (brand) => `Кокосовый уголь ${brand} для кальяна`
  },
  "accessory brand": {
    uk: (brand) => `Чаші ${brand} для кальяну`,
    ru: (brand) => `Чаши ${brand} для кальяна`
  },
  "accessory subtype brand": {
    uk: (brand) => `Глиняні чаші ${brand} для кальяну`,
    ru: (brand) => `Глиняные чаши ${brand} для кальяна`
  }
};

const SELLING = /купи|купу|покупа/iu;

const elements = (tree) =>
  [tree?.props?.children].flat(Infinity).filter(Boolean);
const all = (tree, type) =>
  elements(tree).filter((element) => element.type === type);
const list = (tree) => all(tree, ProductsPage)[0] ?? all(tree, BrandPage)[0];
const schemaTypes = (tree) =>
  all(tree, Head)
    .map(({ props }) => props.structuredData?.["@type"])
    .filter(Boolean);
const texts = (tree) => [
  ...all(tree, SectionText),
  ...all(tree, SectionFAQ),
  ...all(tree, CityDelivery)
];

const render = (file, locale, params, searchParams) =>
  loadRoute(file).default({ params: { locale, ...params }, searchParams });

for (const locale of LOCALES) {
  const suffix = (page) =>
    messages[locale].Pagination.pageSuffix.replace("{page}", page);

  for (const [name, file, params] of ROUTES) {
    test(`${locale} ${name}: a later page keeps the list and drops the category texts`, async () => {
      const first = await render(file, locale, params, {});
      const later = await render(file, locale, params, { page: "3" });
      const nameFromBreadcrumb = all(later, Breadcrumb)[0].props.items.at(
        -1
      ).name;

      const paginated =
        name === "tobacco brand"
          ? messages[locale].Tobacco.Brands[params.brand].paginated
          : undefined;

      const firstHeading = list(first).props.label;
      assert.ok(firstHeading, name);
      const laterName =
        paginated?.heading ??
        BRAND_IN_TYPE[name]?.[locale](firstHeading) ??
        (SELLING.test(firstHeading) ? nameFromBreadcrumb : firstHeading);
      assert.equal(list(later).props.label, `${laterName} ${suffix(3)}`);
      assert.doesNotMatch(list(later).props.label, SELLING, name);
      if (!paginated) {
        const metadata = await loadRoute(file).generateMetadata({
          params: { locale, ...params },
          searchParams: { page: "3" }
        });
        assert.equal(
          metadata.title,
          `${list(later).props.label} | Hookah Store`,
          name
        );
      }
      assert.equal(list(later).props.initialList.pagination.page, 3);
      assert.deepEqual(texts(later), [], name);
      assert.equal(schemaTypes(later).includes("FAQPage"), false, name);
      assert.equal(all(later, Breadcrumb).length, 1, name);

      const itemList = all(later, Head).find(
        ({ props }) => props.structuredData?.["@type"] === "ItemList"
      );
      assert.equal(
        Boolean(itemList),
        schemaTypes(first).includes("ItemList"),
        name
      );
      if (itemList) {
        assert.match(
          JSON.stringify(itemList.props.structuredData),
          /Listed on (3|47|48)\b/
        );
      }
    });
  }

  test(`${locale} first pages keep their texts, FAQ and FAQ data`, async () => {
    for (const [name, file, params] of ROUTES) {
      const first = await render(file, locale, params, {});
      if (/products$/.test(name)) {
        assert.deepEqual(texts(first), [], name);
        continue;
      }
      assert.equal(
        all(first, SectionFAQ).length,
        WITHOUT_WRITTEN_TEXTS.includes(name) ? 0 : 1,
        name
      );
      assert.equal(
        schemaTypes(first).includes("FAQPage"),
        !WITHOUT_FAQ_DATA.includes(name),
        name
      );
    }
  });

  test(`${locale} a sorted or filtered later page keeps page 1 texts like its title`, async () => {
    for (const searchParams of [
      { page: "3", sort: "cheap" },
      { page: "3", "brand.slug.in": "gorilla" }
    ]) {
      const tree = await render(
        "app/[locale]/accessory/[type]/page.tsx",
        locale,
        { type: "chasha" },
        searchParams
      );
      assert.equal(
        list(tree).props.label,
        messages[locale].Accessory.Types.chasha.title
      );
      assert.equal(all(tree, SectionFAQ).length, 1);
      assert.ok(schemaTypes(tree).includes("FAQPage"));
    }
  });
}

const SEO_ROUTES = {
  "bong type": {
    path: "bong/bonhy",
    name: { uk: "Бонги", ru: "Бонги" },
    texts: (messages) => messages.Bong.Types.bonhy
  },
  "coal hub": {
    path: "coal",
    name: { uk: "Вугілля для кальяну", ru: "Уголь для кальяна" },
    texts: (messages) => messages.Coal
  },
  "accessory kolbi": {
    path: "accessory/kolbi",
    name: { uk: "Колби", ru: "Колбы" },
    heading: { uk: "Колби для кальяну", ru: "Колбы для кальяна" },
    texts: (messages) => messages.Accessory.Types.kolbi
  },
  "bong brand": {
    path: "bong/bonhy/storm",
    name: { uk: "Brand storm", ru: "Brand storm" },
    heading: { uk: "Бонги Brand storm", ru: "Бонги Brand storm" },
    texts: (messages) => {
      const { title, Metadata, description } = messages.Bong.Types.bonhy.Brands;
      const fill = (text) => text.replace("{name}", "Brand storm");
      return {
        title: fill(title),
        Metadata: {
          title: fill(Metadata.title),
          description: fill(description)
        }
      };
    }
  }
};

for (const locale of LOCALES) {
  for (const [route, file, params] of ROUTES) {
    if (!Object.hasOwn(SEO_ROUTES, route)) continue;
    const {
      path,
      name,
      heading: pageName = name,
      texts: firstPageTexts
    } = SEO_ROUTES[route];

    test(`${locale} ${route}: page 2 uses the unselling heading or the breadcrumb name`, async () => {
      const page = loadRoute(file);
      const request = (searchParams) => ({
        params: { locale, ...params },
        searchParams
      });
      const first = firstPageTexts(messages[locale]);
      for (const searchParams of [
        {},
        { page: "1" },
        { page: "2", sort: "cheap" }
      ]) {
        const props = request(searchParams);
        const tree = await page.default(props);
        const metadata = await page.generateMetadata(props);
        assert.equal(list(tree).props.label, first.title);
        assert.equal(metadata.title, first.Metadata.title);
        assert.equal(metadata.description, first.Metadata.description);
      }
      const number = locale === "uk" && route === "bong type" ? "3" : "2";
      for (const current of new Set(["2", number])) {
        const props = request({ page: current });
        const tree = await page.default(props);
        const metadata = await page.generateMetadata(props);
        const heading = list(tree).props.label;
        const breadcrumb = all(tree, Breadcrumb)[0].props.items.at(-1);
        const label = name[locale];
        const suffix = locale === "uk" ? "стор." : "стр.";
        const description = locale === "uk" ? "сторінка" : "страница";
        const catalog = locale === "uk" ? "каталогу" : "каталога";

        assert.equal(breadcrumb.name, label);
        assert.equal(heading, `${pageName[locale]} — ${suffix} ${current}`);
        assert.equal(metadata.title, `${heading} | Hookah Store`);
        assert.equal(
          metadata.description,
          `${pageName[locale]}: ${description} ${current} ${catalog} Hookah Store.`
        );
        for (const text of [heading, metadata.title, metadata.description]) {
          assert.doesNotMatch(text, /купити|купить|грн/iu);
        }
        assert.equal(metadata.openGraph.title, metadata.title);
        assert.equal(metadata.openGraph.description, metadata.description);
        const query = `/${path}?page=${current}`;
        assert.ok(metadata.alternates.canonical.endsWith(`/${locale}${query}`));
        assert.ok(metadata.alternates.languages.uk.endsWith(`/uk${query}`));
        assert.ok(metadata.alternates.languages.ru.endsWith(`/ru${query}`));
        assert.equal(
          metadata.alternates.languages["x-default"],
          metadata.alternates.languages.uk
        );
      }
    });
  }
}

for (const locale of LOCALES) {
  test(`${locale} a city selection is one page, so a page parameter keeps its texts`, async () => {
    const tree = await render(
      "app/[locale]/hookah/kyiv/page.tsx",
      locale,
      {},
      {
        page: "3"
      }
    );
    assert.equal(all(tree, LandingSelection).length, 1);
    assert.equal(all(tree, SectionFAQ).length, 1);
    assert.equal(all(tree, CityDelivery).length, 1);
    assert.ok(schemaTypes(tree).includes("FAQPage"));
  });

  test(`${locale} a city listing shows its delivery block on page 1 only`, async () => {
    const file = "app/[locale]/coal/cherkasy/page.tsx";
    const first = await render(file, locale, {}, {});
    const later = await render(file, locale, {}, { page: "2" });
    assert.equal(all(first, CityDelivery).length, 1);
    assert.equal(all(later, CityDelivery).length, 0);
  });

  test(`${locale} the Swipe intro sits above the list on page 1 only`, async () => {
    const file = "app/[locale]/tobacco/[brand]/page.tsx";
    const first = await render(file, locale, { brand: "swipe" }, {});
    const later = await render(file, locale, { brand: "swipe" }, { page: "2" });
    const unpriced = messages[locale].Tobacco.Brands.swipe.intro.filter(
      (sentence) => !sentence.includes("{min}")
    );
    assert.equal(list(first).props.intro, unpriced.join(" "));
    assert.equal(list(later).props.intro, undefined);
  });
}

for (const [namespace, type] of [
  ["Coal", "kokosove"],
  ["Bong", "hryndery"],
  ["Accessory"],
  ["Hookah"]
]) {
  const category = namespace.toLowerCase();
  const path = type ? `${category}/[type]` : category;
  test(`${path} shows its optional priced intro and FAQ heading on page 1 only`, async () => {
    const copy = { uk: structuredClone(messages.uk) };
    const section = copy.uk[namespace];
    const entry = type ? section.Types[type] : section.Main;
    delete entry.intro;
    if (type) delete entry.faqTitle;
    const query = (request) => {
      const filters = request.variables?.filters;
      if (
        filters?.category?.name?.eq === category &&
        filters.type?.slugType?.eq === type &&
        filters.price?.gt === 0
      )
        return {
          data: {
            cheapest: connection(1, [{ attributes: { price: 105 } }]),
            priciest: connection(1, [{ attributes: { price: 920 } }])
          }
        };
      return answer(request);
    };
    const page = loadRoute(
      `app/[locale]/${path}/page.tsx`,
      copy,
      query
    ).default;
    const view = (searchParams = {}) =>
      page({ params: { locale: "uk", type }, searchParams });
    const without = await view();
    assert.equal(list(without).props.intro, undefined);
    assert.equal(all(without, SectionFAQ)[0].props.title, undefined);
    assert.equal(list(without).props.label, type ? entry.title : section.title);
    entry.intro = ["Available.", "From {min} to {max}."];
    if (type) entry.faqTitle = "Questions";
    const first = await view();
    assert.equal(list(first).props.intro, "Available. From 105 to 920.");
    if (type) assert.equal(all(first, SectionFAQ)[0].props.title, "Questions");
    const later = await view({ page: "3" });
    assert.equal(list(later).props.intro, undefined);
    assert.deepEqual(all(later, SectionFAQ), []);
  });
}

for (const locale of LOCALES) {
  test(`${locale} accessory hub FAQ script matches its visible questions`, async () => {
    const first = await render(
      "app/[locale]/accessory/page.tsx",
      locale,
      {},
      {}
    );
    const { Head: RealHead } = createLoader({})(
      resolve(src, "componets/molecules/Head/index.tsx")
    );
    const { renderToStaticMarkup } = appRequire("react-dom/server");
    const html = all(first, Head)
      .map(({ props }) => renderToStaticMarkup(RealHead(props)))
      .join("");
    const faqs = [
      ...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)
    ]
      .map(([, json]) => JSON.parse(json))
      .filter((schema) => schema["@type"] === "FAQPage");
    assert.equal(faqs.length, 1);
    assert.deepEqual(
      faqs[0].mainEntity.map(({ name }) => name),
      messages[locale].Accessory.Main.faq.map(({ title }) => title)
    );
  });
}
