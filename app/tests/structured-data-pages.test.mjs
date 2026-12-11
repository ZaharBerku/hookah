import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const BASE = "https://hookahstore.com.ua";
const STORE_ID = `${BASE}/#store`;
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
    )
  ])
);

const Null = () => null;
const Pass = ({ children }) =>
  React.createElement(React.Fragment, null, children);
const layer = (components = {}) =>
  new Proxy(components, {
    get: (target, name) =>
      name === "__esModule" ? undefined : target[name] ?? Null
  });

const intl = (locale) => ({
  getMessages: async (options) => messages[options?.locale ?? locale],
  getTranslations: async ({ locale: current = locale, namespace }) =>
    createTranslator({
      locale: current,
      messages: messages[current],
      namespace
    }),
  unstable_setRequestLocale: () => {}
});

const notFound = {
  notFound: () => {
    throw new Error("not found");
  }
};

const pageStubs = (locale, stubs) => ({
  "@/componets/atoms": layer(),
  "@/componets/organisms": layer(),
  "@/componets/pages": layer(),
  "next/link": ({ children }) => children,
  "next/navigation": notFound,
  "next-intl/server": intl(locale),
  ...stubs
});

const loadPage = (path, locale, stubs = {}) =>
  createLoader(pageStubs(locale, stubs))(resolve(src, "app/[locale]", path));

const renderDocument = async (locale, page) => {
  const { default: RootLayout } = createLoader({
    "@/componets/molecules": layer(),
    "@/componets/organisms": layer(),
    "@/componets/templates": layer({ RootMain: Pass }),
    "@nextui-org/system": { NextUIProvider: Pass },
    "@vercel/speed-insights/next": { SpeedInsights: Null },
    "next-intl": { NextIntlClientProvider: Pass },
    "next-intl/server": intl(locale),
    "nextjs-toploader": Null,
    "react-hot-toast": { Toaster: Null },
    "@/lib/client": { ApolloWrapper: Pass },
    "@/lib/clientMessages": { pickClientMessages: () => ({}) }
  })(resolve(src, "app/[locale]/layout.tsx"));
  const html = renderToStaticMarkup(
    await RootLayout({ children: page, params: { locale } })
  );
  assert.match(html, /^<html lang="(uk|ru)"/);
  return [
    ...html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
    )
  ].map((match) => JSON.parse(match[1]));
};

const renderHome = (locale) =>
  loadPage("page.tsx", locale, {
    "@/lib/catalogRead": {
      LISTS_PAGE_TAG: "lists",
      confirmCatalogRender: async () => {}
    },
    "@/lib/landingCityLinks": {
      withLandingCityFaq: async (_locale, _section, faq) => faq
    },
    "@/lib/server": {
      getCachedQuery: async () => ({ loading: false, data: {} })
    }
  }).default({ params: { locale } });

const listStubs = {
  "@/lib/listPageText": { listPageText: async (_l, _s, text) => text },
  "@/lib/productList": {
    canonicalListPage: () => undefined,
    getInitialProductList: async () => null
  }
};

const renderCategory = (locale) =>
  loadPage("hookah/page.tsx", locale, {
    ...listStubs,
    "@/lib/categoryPrice": { categoryMetadataText: async () => ({}) },
    "@/lib/landingCityLinks": {
      withLandingCitySections: async (_locale, _section, sections) => sections
    },
    "@/lib/server": {
      getCachedQuery: async () => ({
        loading: false,
        data: { brands: { data: [] } }
      })
    }
  }).default({ params: { locale }, searchParams: {} });

const renderBrand = (locale) =>
  loadPage("hookah/[brand]/page.tsx", locale, {
    ...listStubs,
    "@/lib/brandTexts": {
      getBrandTexts: async () => ({
        faq: [{ title: "Question", subtitle: "Answer" }],
        hasFaq: true
      })
    },
    "@/lib/listingRobots": { getListingRobots: async () => ({}) },
    "@/lib/server": {
      cachedQuery: async () => ({
        loading: false,
        data: { brands: { data: [{ attributes: { name: "Karma" } }] } }
      })
    }
  }).default({ params: { locale, brand: "karma" }, searchParams: {} });

const relation = (attributes) => ({ data: { attributes } });
const renderProduct = (locale) =>
  loadPage("accessory/[type]/[brand]/[accessoryId]/page.tsx", locale, {
    "@/lib/compatibleParts": { loadCompatibleParts: async () => [] },
    "@/lib/server": {
      getCachedQuery: async () => ({
        data: {
          products: {
            data: [
              {
                id: "1",
                attributes: {
                  name: "Test Accessory",
                  compositeId: "7-test-accessory",
                  price: 300,
                  numberOf: 2,
                  category: relation({ name: "accessory" }),
                  type: relation({ slugType: "chasha" }),
                  brand: relation({ name: "Test Brand", slug: "test-brand" })
                }
              }
            ]
          }
        }
      }),
      productReadSettings: () => ({})
    }
  }).default({
    params: {
      locale,
      type: "chasha",
      brand: "test-brand",
      accessoryId: "7-test-accessory"
    }
  });

const renderArticle = (locale) => {
  const article = {
    slug: "test-article",
    title: "Test article",
    metaDescription: "Test description.",
    cover: null,
    publishedOn: "2026-01-01",
    updatedAt: "2026-01-02T00:00:00.000Z",
    localizations: [],
    faq: [{ question: "Question", answer: "Answer" }]
  };
  return loadPage("blog/[slug]/page.tsx", locale, {
    "@/lib/articles": {
      getArticle: async () => article,
      listArticles: async () => [article],
      pickRelated: () => []
    },
    "@/lib/catalogRead": { confirmCatalogRender: async () => {} }
  }).default({ params: { locale, slug: article.slug } });
};

const PAGES = {
  category: renderCategory,
  brand: renderBrand,
  product: renderProduct,
  article: renderArticle
};

const withBase = (t) => {
  const saved = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = saved;
  });
};

const nodes = (value) =>
  value && typeof value === "object"
    ? [
        ...(Array.isArray(value) ? [] : [value]),
        ...Object.values(value).flatMap(nodes)
      ]
    : [];

const types = (objects) => objects.map((object) => object["@type"]);

const assertNoDanglingIds = (objects, label) => {
  const all = objects.flatMap(nodes).filter((node) => "@id" in node);
  const described = new Set(
    all.filter((node) => "@type" in node).map((node) => node["@id"])
  );
  for (const node of all) {
    assert.ok(described.has(node["@id"]), `${label}: ${node["@id"]}`);
    if ("@type" in node) {
      assert.equal(typeof node.name, "string", `${label}: ${node["@id"]}`);
      assert.equal(typeof node.url, "string", `${label}: ${node["@id"]}`);
    }
  }
};

const PHYSICAL_SHOP_KEYS = [
  "address",
  "geo",
  "openingHours",
  "openingHoursSpecification",
  "hasMap"
];
const PHYSICAL_SHOP_TYPES = [
  "LocalBusiness",
  "Store",
  "PostalAddress",
  "GeoCoordinates"
];
const assertNoPhysicalShop = (objects, label) => {
  for (const node of objects.flatMap(nodes)) {
    for (const key of PHYSICAL_SHOP_KEYS) {
      assert.equal(key in node, false, `${label}: ${key}`);
    }
    assert.ok(
      !PHYSICAL_SHOP_TYPES.includes(node["@type"]),
      `${label}: ${node["@type"]}`
    );
  }
};

for (const locale of LOCALES) {
  test(`the ${locale} home page carries the online store and the website`, async (t) => {
    withBase(t);
    const objects = await renderDocument(locale, await renderHome(locale));
    assert.deepEqual(types(objects), ["OnlineStore", "WebSite"]);
    const [store, website] = objects;
    assert.equal(store["@id"], STORE_ID);
    assert.equal(store.name, "Hookah Store");
    assert.equal(store.url, `${BASE}/uk`);
    assert.equal(store.description, messages[locale].Metadata.description);
    assert.match(
      store.hasMerchantReturnPolicy.merchantReturnLink,
      new RegExp(`/${locale}/returns$`)
    );
    assert.equal(website.url, `${BASE}/${locale}`);
    assert.equal(website.inLanguage, locale);
    assertNoDanglingIds(objects, `${locale} home`);
    assertNoPhysicalShop(objects, `${locale} home`);
  });

  for (const [kind, render] of Object.entries(PAGES)) {
    test(`the ${locale} ${kind} page carries neither the store nor the website`, async (t) => {
      withBase(t);
      const objects = await renderDocument(locale, await render(locale));
      assert.ok(objects.length > 0, kind);
      const all = types(objects);
      assert.equal(all.includes("OnlineStore"), false, kind);
      assert.equal(all.includes("WebSite"), false, kind);
      assert.equal(JSON.stringify(objects).includes('"WebSite"'), false);
      assertNoDanglingIds(objects, `${locale} ${kind}`);
      assertNoPhysicalShop(objects, `${locale} ${kind}`);
    });
  }

  test(`${locale} listing, brand and product pages keep their breadcrumbs`, async (t) => {
    withBase(t);
    const expected = {
      category: ["FAQPage", "BreadcrumbList"],
      brand: ["FAQPage", "BreadcrumbList"],
      product: ["Product", "BreadcrumbList"],
      article: ["BlogPosting", "FAQPage"]
    };
    for (const [kind, render] of Object.entries(PAGES)) {
      const objects = await renderDocument(locale, await render(locale));
      assert.deepEqual(types(objects), expected[kind], kind);
      const crumbs = objects.find(
        (object) => object["@type"] === "BreadcrumbList"
      );
      if (kind === "article") continue;
      assert.equal(crumbs.itemListElement[0].item, `${BASE}/${locale}`, kind);
    }
  });

  test(`the ${locale} product offer is new and the article names its publisher inline`, async (t) => {
    withBase(t);
    const [product] = await renderDocument(locale, await renderProduct(locale));
    assert.equal(
      product.offers.itemCondition,
      "https://schema.org/NewCondition"
    );
    assert.equal("aggregateRating" in product, false);
    assert.equal("review" in product, false);

    const [posting] = await renderDocument(locale, await renderArticle(locale));
    for (const role of ["author", "publisher"]) {
      assert.deepEqual(posting[role], {
        "@type": "OnlineStore",
        "@id": STORE_ID,
        name: "Hookah Store",
        url: `${BASE}/uk`
      });
    }
  });
}

test("only the home page builds the store and website objects", () => {
  const users = execFileSync("grep", ["-rlE", "homeJsonLd", src], {
    encoding: "utf8"
  })
    .trim()
    .split("\n")
    .map((path) => path.slice(src.length))
    .sort();
  assert.deepEqual(users, ["app/[locale]/page.tsx", "utils/seo/jsonLd.tsx"]);
});
