import { MetadataRoute } from "next";

import type { BongTotals } from "@/lib/bongTotals";
import { LANDINGS } from "@/utils/catalog/bong";
import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

export default function sitemapLandings(
  index: LastmodIndex,
  totals: BongTotals
): MetadataRoute.Sitemap {
  return LANDINGS.filter(({ slug }) => totals.landings[slug] > 0).flatMap(
    ({ type, slug }) =>
      (["uk", "ru"] as const).map((locale) => ({
        ...listingEntry(index, locale, `bong/${type}/${slug}`, 0.5, "monthly"),
        lastModified: index[locale].get(`bong/${type}`)
      }))
  );
}
