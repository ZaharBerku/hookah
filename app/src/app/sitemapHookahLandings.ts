import { MetadataRoute } from "next";

import type { HookahLandingTotals } from "@/lib/hookahTotals";
import { HOOKAH_LANDINGS } from "@/utils/catalog/hookahLandings";
import { buildAlternates } from "@/utils/seo/alternates";
import type { LastmodIndex, SitemapLocale } from "@/utils/seo/sitemapLastmod";

export default function sitemapHookahLandings(
  index: LastmodIndex,
  totals: Record<SitemapLocale, HookahLandingTotals>
): MetadataRoute.Sitemap {
  return HOOKAH_LANDINGS.flatMap(({ slug }) =>
    (["uk", "ru"] as const)
      .filter((locale) => totals[locale][slug] > 0)
      .map((locale) => ({
        url: buildAlternates(locale, `hookah/${slug}`).canonical,
        lastModified: index[locale].get("hookah"),
        priority: 0.5,
        changeFrequency: "monthly" as const
      }))
  );
}
