import { MetadataRoute } from "next";

import type { LandingTotals } from "@/lib/landingTotals";
import {
  CATALOG_LANDINGS,
  LANDING_SECTIONS,
  getCatalogLandingMessages,
  landingPath
} from "@/utils/catalog/catalogLandings";
import { buildAlternates } from "@/utils/seo/alternates";
import type { LastmodIndex, SitemapLocale } from "@/utils/seo/sitemapLastmod";

import ruMessages from "../../messages/ru.json";
import ukMessages from "../../messages/uk.json";

const MESSAGES = { uk: ukMessages, ru: ruMessages };

export default function sitemapCatalogLandings(
  index: LastmodIndex,
  totals: Record<SitemapLocale, LandingTotals>
): MetadataRoute.Sitemap {
  return CATALOG_LANDINGS.flatMap((landing) => {
    if (!landing.indexable) return [];
    const path = landingPath(landing);
    return (["uk", "ru"] as const)
      .filter(
        (locale) =>
          totals[locale][path] > 0 &&
          getCatalogLandingMessages(
            MESSAGES[locale],
            landing.section,
            landing.slug
          )
      )
      .map((locale) => ({
        url: buildAlternates(locale, path).canonical,
        lastModified: index[locale].get(LANDING_SECTIONS[landing.section].path),
        priority: 0.5,
        changeFrequency: "monthly" as const
      }));
  });
}
