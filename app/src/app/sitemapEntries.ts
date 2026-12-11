import { MetadataRoute } from "next";

import { fetchBongTotals } from "@/lib/bongTotals";
import { fetchSitemapProducts } from "@/lib/catalogProducts";
import { isDegraded, markDegraded } from "@/lib/degradedMark";
import { fetchLandingTotals } from "@/lib/landingTotals";
import { readSitemap } from "@/lib/sitemapSnapshot";
import { withReadDeadline } from "@/lib/withTimeout";
import { hasLandingSection } from "@/utils/catalog/catalogLandings";
import { buildAlternates } from "@/utils/seo/alternates";
import { loadArticleSitemap } from "@/utils/seo/articleSitemap";
import { INFO_PAGES } from "@/utils/seo/infoPages";
import { getProductPath } from "@/utils/seo/productPath";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapCatalogLandings from "./sitemapCatalogLandings";
import sitemapLandings from "./sitemapLandings";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];
const SOURCES_TIMEOUT_MS = 45_000;
const LANDING_TOTALS_TIMEOUT_MS = 8_000;

const fetchSitemapSources = async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SOURCES_TIMEOUT_MS);
  try {
    return await Promise.all([
      fetchSitemapProducts(controller.signal),
      loadArticleSitemap(controller.signal)
    ]);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
};

const generateSitemap = async (): Promise<MetadataRoute.Sitemap> => {
  const [{ uk, ru }, articles] = await fetchSitemapSources();
  const ruUpdatedAt = new Map(
    ru.map(({ attributes }) => [attributes.compositeId, attributes.updatedAt])
  );
  const products = uk.map(({ attributes }) => ({
    attributes: {
      ...attributes,
      ruUpdatedAt: ruUpdatedAt.get(attributes.compositeId)
    }
  }));
  const index = buildLastmodIndex(products);
  const populated = new Set(
    products.flatMap(({ attributes }) => {
      const path = getProductPath(attributes);
      if (!path) return [];
      const { languages } = buildAlternates("uk", path.slice(0, -1));
      return [languages.uk, languages.ru];
    })
  );
  const hasBongs = products.some(
    ({ attributes }) => getProductPath(attributes)?.[0] === "bong"
  );
  const hasPods = products.some(
    ({ attributes }) => getProductPath(attributes)?.[0] === "pod"
  );
  const categories = [
    ...CATEGORIES,
    ...(hasBongs ? ["bong"] : []),
    ...(hasPods ? ["pod"] : [])
  ];
  const hasLandings = products.some(({ attributes }) =>
    hasLandingSection(getProductPath(attributes))
  );
  const [bongTotals, landingTotals] = await withReadDeadline(
    (signal) =>
      Promise.all([
        hasBongs
          ? Promise.all([
              fetchBongTotals("uk", signal),
              fetchBongTotals("ru", signal)
            ])
          : undefined,
        hasLandings
          ? Promise.all([
              fetchLandingTotals("uk", signal),
              fetchLandingTotals("ru", signal)
            ])
          : undefined
      ]),
    LANDING_TOTALS_TIMEOUT_MS,
    "Strapi landing totals timed out"
  );

  const entries: MetadataRoute.Sitemap = [
    listingEntry(index, "uk", "", 1, "weekly"),
    listingEntry(index, "ru", "", 1, "weekly"),
    ...categories.flatMap((category) => [
      listingEntry(index, "uk", category, 0.8, "weekly"),
      listingEntry(index, "ru", category, 0.8, "weekly")
    ]),
    ...Object.keys(INFO_PAGES).flatMap((path) => [
      listingEntry(index, "uk", path, 0.3, "monthly"),
      listingEntry(index, "ru", path, 0.3, "monthly")
    ]),
    ...sitemapProducts(products),
    ...sitemapBrands(index).filter(({ url }) => populated.has(url)),
    ...sitemapTypes(index, products),
    ...(bongTotals
      ? sitemapLandings(index, { uk: bongTotals[0], ru: bongTotals[1] })
      : []),
    ...(landingTotals
      ? sitemapCatalogLandings(
          index,
          { uk: landingTotals[0], ru: landingTotals[1] },
          products
        )
      : []),
    ...articles
  ];
  return markDegraded(entries, landingTotals?.some(isDegraded) ?? false);
};

export default function sitemap() {
  return readSitemap(generateSitemap);
}
