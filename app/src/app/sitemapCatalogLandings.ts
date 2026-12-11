import { MetadataRoute } from "next";

import type { LandingTotals } from "@/lib/landingTotals";
import {
  CATALOG_LANDINGS,
  CITY_PAGES_EDITED_AT,
  type CatalogLanding,
  LANDING_SECTIONS,
  getCatalogLandingMessages,
  landingPath
} from "@/utils/catalog/catalogLandings";
import { buildAlternates } from "@/utils/seo/alternates";
import {
  type LastmodIndex,
  type SitemapLocale,
  productDates
} from "@/utils/seo/sitemapLastmod";

import ruMessages from "../../messages/ru.json";
import ukMessages from "../../messages/uk.json";

const MESSAGES = { uk: ukMessages, ru: ruMessages };

type SitemapProduct = {
  attributes: Parameters<typeof productDates>[0];
};

const datesByOdId = (products: SitemapProduct[]) =>
  new Map(
    products.map(({ attributes }) => [
      Number(attributes.compositeId?.split("-")[0]),
      productDates(attributes)
    ])
  );

const selectionLastmod = (
  { selection }: CatalogLanding,
  locale: SitemapLocale,
  dates: ReturnType<typeof datesByOdId>
) =>
  (selection?.products ?? []).reduce((latest, { id }) => {
    const date = dates.get(id)?.[locale];
    return date && date > latest ? date : latest;
  }, CITY_PAGES_EDITED_AT);

const listingLastmod = (
  { section, city }: CatalogLanding,
  dates: LastmodIndex[SitemapLocale]
) => {
  const listed = dates.get(LANDING_SECTIONS[section].path);
  if (!city) return listed;
  return listed && listed > CITY_PAGES_EDITED_AT
    ? listed
    : CITY_PAGES_EDITED_AT;
};

export default function sitemapCatalogLandings(
  index: LastmodIndex,
  totals: Record<SitemapLocale, LandingTotals>,
  products: SitemapProduct[] = []
): MetadataRoute.Sitemap {
  const dates = datesByOdId(products);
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
        lastModified: landing.selection
          ? selectionLastmod(landing, locale, dates)
          : listingLastmod(landing, index[locale]),
        priority: 0.5,
        changeFrequency: "monthly" as const
      }));
  });
}
