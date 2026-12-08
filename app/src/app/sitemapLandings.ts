import { MetadataRoute } from "next";

import type { BongTotals } from "@/lib/bongTotals";
import { LANDINGS, landingKey } from "@/utils/catalog/bong";
import { buildAlternates } from "@/utils/seo/alternates";
import type { LastmodIndex, SitemapLocale } from "@/utils/seo/sitemapLastmod";

export default function sitemapLandings(
  index: LastmodIndex,
  totals: Record<SitemapLocale, BongTotals>
): MetadataRoute.Sitemap {
  return LANDINGS.flatMap(({ type, slug }) =>
    (["uk", "ru"] as const)
      .filter(
        (locale) => totals[locale].landings[landingKey({ type, slug })] > 0
      )
      .map((locale) => ({
        url: buildAlternates(locale, `bong/${type}/${slug}`).canonical,
        lastModified: index[locale].get(`bong/${type}`),
        priority: 0.5,
        changeFrequency: "monthly" as const
      }))
  );
}
