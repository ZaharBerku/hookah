import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";
const menus = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    ).Nav.menu
  ])
);

const loadCategory = (category, { priceFails = false } = {}) =>
  createLoader({
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "@/componets/pages/ProductsPage": { ProductsPage: () => null },
    "@/query/brand": {},
    "@/query/type": {},
    "@/lib/listingRobots": { getListingRobots: async () => undefined },
    "next-intl/server": {
      getTranslations: async ({ locale, namespace }) => {
        const t = (key, values) => (values ? `${key}:${values.price}` : key);
        t.raw = (key) => {
          assert.equal(namespace, "Nav");
          assert.equal(key, "menu");
          return menus[locale];
        };
        return t;
      }
    },
    "@/lib/server": {
      cachedQuery: async () => {
        if (priceFails) throw new Error("strapi down");
        return {
          data: {
            cheapest: { data: [{ attributes: { price: 900, discount: 0 } }] },
            discounted: { data: [] }
          }
        };
      },
      getCachedQuery: async () => ({ data: {} })
    }
  })(resolve(src, `app/[locale]/${category}/page.tsx`));

for (const category of [
  "hookah",
  "tobacco",
  "coal",
  "accessory",
  "bong",
  "pod"
]) {
  test(`${category} pages are their own canonical in both locales, never the site root`, async (t) => {
    const previous = process.env.NEXT_PUBLIC_BASE_URL;
    process.env.NEXT_PUBLIC_BASE_URL = BASE;
    t.after(() => {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
      else process.env.NEXT_PUBLIC_BASE_URL = previous;
    });
    const { generateMetadata } = loadCategory(category);
    for (const locale of ["uk", "ru"]) {
      const metadata = await generateMetadata({
        params: { locale },
        searchParams: {}
      });
      assert.equal(
        metadata.alternates.canonical,
        `${BASE}/${locale}/${category}`
      );
      assert.deepEqual(metadata.alternates.languages, {
        uk: `${BASE}/uk/${category}`,
        ru: `${BASE}/ru/${category}`,
        "x-default": `${BASE}/uk/${category}`
      });
      assert.equal(
        metadata.title,
        category === "pod" ? "title" : "titleWithPrice:900"
      );
      assert.equal(
        metadata.description,
        category === "pod" ? "description" : "descriptionWithPrice:900"
      );
      assert.equal(metadata.openGraph.title, metadata.title);

      const paged = await generateMetadata({
        params: { locale },
        searchParams: { page: "2" }
      });
      assert.equal(
        paged.alternates.canonical,
        `${BASE}/${locale}/${category}?page=2`
      );
      assert.deepEqual(paged.alternates.languages, {
        uk: `${BASE}/uk/${category}?page=2`,
        ru: `${BASE}/ru/${category}?page=2`,
        "x-default": `${BASE}/uk/${category}?page=2`
      });
    }
    const fallback = await loadCategory(category, {
      priceFails: true
    }).generateMetadata({ params: { locale: "uk" }, searchParams: {} });
    assert.equal(fallback.title, "title");
  });
}
