import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";

const loadCategory = (category, { priceFails = false } = {}) =>
  createLoader({
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: () => null },
    "@/componets/pages/ProductsPage": { ProductsPage: () => null },
    "@/query/brand": {},
    "@/query/type": {},
    "@/lib/listingRobots": { getListingRobots: async () => undefined },
    "@/lib/bongTotals": {
      bongTotalsOrEmpty: async () => ({ types: {}, landings: {} })
    },
    "next-intl/server": {
      getTranslations: async () => (key, values) =>
        values ? `${key}:${values.price}` : key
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

for (const category of ["hookah", "tobacco", "coal", "accessory", "bong"]) {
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
      assert.equal(metadata.title, "titleWithPrice:900");
      assert.equal(metadata.description, "descriptionWithPrice:900");
      assert.equal(metadata.openGraph.title, metadata.title);

      const paged = await generateMetadata({
        params: { locale },
        searchParams: { page: "2" }
      });
      assert.equal(
        paged.alternates.canonical,
        `${BASE}/${locale}/${category}?page=2`
      );
    }
    const fallback = await loadCategory(category, {
      priceFails: true
    }).generateMetadata({ params: { locale: "uk" }, searchParams: {} });
    assert.equal(fallback.title, "title");
  });
}
