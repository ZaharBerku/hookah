import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";
const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const getTranslations = async ({ locale, namespace }) => {
  const lookup = (path) =>
    path.split(".").reduce((node, part) => node?.[part], messages[locale]);
  return (key, values = {}) =>
    String(lookup(`${namespace}.${key}`)).replace(
      /\{(\w+)\}/g,
      (_, name) => values[name]
    );
};

const brandAnswer = {
  data: {
    brands: {
      data: [
        {
          attributes: {
            name: "Karma",
            logo: { data: { attributes: { url: "x.png" } } }
          }
        }
      ]
    },
    cheapest: { data: [{ attributes: { price: 900, discount: 0 } }] },
    discounted: { data: [] }
  }
};

const loadRoute = (route) =>
  createLoader({
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "@/componets/pages/ProductsPage": { ProductsPage: () => null },
    "@/componets/pages/BrandPage": { BrandPage: () => null },
    "@/query/brand": {},
    "next-intl/server": {
      getTranslations,
      getMessages: async ({ locale }) => messages[locale]
    },
    "@/lib/server": {
      cachedQuery: async () => brandAnswer,
      getCachedQuery: async () => ({ data: {} })
    }
  })(resolve(src, `app/[locale]/${route}/page.tsx`));

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const SUFFIX = { uk: "— сторінка 3", ru: "— страница 3" };

const metadataFor = (route, locale, searchParams, params = {}) =>
  loadRoute(route).generateMetadata({
    params: { locale, ...params },
    searchParams
  });

for (const [route, params] of [
  ["hookah", {}],
  ["hookah/[brand]", { brand: "karma" }]
]) {
  for (const locale of ["uk", "ru"]) {
    test(`${route} page 3 gets its own title and description in ${locale}`, async (t) => {
      withBase(t);
      const first = await metadataFor(route, locale, {}, params);
      const third = await metadataFor(route, locale, { page: "3" }, params);

      assert.match(
        third.title,
        new RegExp(` ${SUFFIX[locale]} \\| Hookah Store$`)
      );
      assert.equal(
        third.title,
        first.title.replace(
          " | Hookah Store",
          ` ${SUFFIX[locale]} | Hookah Store`
        )
      );
      assert.equal(third.description, `${first.description} ${SUFFIX[locale]}`);
      assert.equal(third.openGraph.title, third.title);
      assert.equal(third.openGraph.description, third.description);
      assert.notEqual(third.title, first.title);
      assert.notEqual(third.description, first.description);
    });

    test(`${route} keeps page 1 and filtered URLs on the base texts in ${locale}`, async (t) => {
      withBase(t);
      const first = await metadataFor(route, locale, {}, params);
      for (const searchParams of [
        { page: "1" },
        { page: "abc" },
        { page: "3", "brand.slug.in": "karma" }
      ]) {
        const metadata = await metadataFor(route, locale, searchParams, params);
        assert.equal(metadata.title, first.title, JSON.stringify(searchParams));
        assert.equal(metadata.description, first.description);
      }
      const filtered = await metadataFor(
        route,
        locale,
        { page: "3", "brand.slug.in": "karma" },
        params
      );
      assert.equal(filtered.alternates.canonical, first.alternates.canonical);
    });
  }
}

for (const [route, label] of [
  ["new-products", { uk: "Новинки", ru: "Новинки" }],
  ["top-products", { uk: "Топ товарів", ru: "Топ товаров" }],
  ["discount-products", { uk: "Акції", ru: "Акции" }]
]) {
  for (const locale of ["uk", "ru"]) {
    test(`${route} page 3 gets a title and description, page 1 and filters do not, in ${locale}`, async (t) => {
      withBase(t);
      const third = await metadataFor(route, locale, { page: "3" });
      assert.equal(
        third.title,
        `${label[locale]} ${SUFFIX[locale]} | Hookah Store`
      );
      assert.match(third.description, new RegExp(` ${SUFFIX[locale]}$`));
      assert.equal(
        third.alternates.canonical,
        `${BASE}/${locale}/${route}?page=3`
      );

      for (const searchParams of [
        {},
        { page: "1" },
        { page: "3", "price.gt": "5" }
      ]) {
        const metadata = await metadataFor(route, locale, searchParams);
        assert.equal("title" in metadata, false, JSON.stringify(searchParams));
        assert.equal("description" in metadata, false);
      }
    });
  }
}

test("only top-products is noindex with follow enabled", async (t) => {
  withBase(t);
  for (const locale of ["uk", "ru"]) {
    for (const searchParams of [{}, { page: "3" }]) {
      const top = await metadataFor("top-products", locale, searchParams);
      assert.deepEqual(top.robots, { index: false, follow: true });
      const newest = await metadataFor("new-products", locale, searchParams);
      const discounted = await metadataFor(
        "discount-products",
        locale,
        searchParams
      );
      assert.equal(newest.robots, undefined);
      assert.equal(discounted.robots, undefined);
    }
  }
});
