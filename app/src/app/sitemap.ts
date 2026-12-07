import { MetadataRoute } from "next";

import { fetchBongTotals } from "@/lib/bongTotals";
import { fetchSitemapProducts } from "@/lib/catalogProducts";
import { fetchHookahLandingTotals } from "@/lib/hookahTotals";
import { readSitemap } from "@/lib/sitemapSnapshot";
import { withReadDeadline } from "@/lib/withTimeout";
import { loadArticleSitemap } from "@/utils/seo/articleSitemap";
import { INFO_PAGES } from "@/utils/seo/infoPages";
import { getProductPath } from "@/utils/seo/productPath";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapHookahLandings from "./sitemapHookahLandings";
import sitemapLandings from "./sitemapLandings";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];
const BONG_TOTALS_TIMEOUT_MS = 8_000;
const HOOKAH_TOTALS_TIMEOUT_MS = 8_000;

const fetchSitemapSources = async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 50_000);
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
  const hasBongs = products.some(
    ({ attributes }) => getProductPath(attributes)?.[0] === "bong"
  );
  const categories = hasBongs ? [...CATEGORIES, "bong"] : CATEGORIES;
  const bongTotals = hasBongs
    ? await withReadDeadline(
        (signal) =>
          Promise.all([
            fetchBongTotals("uk", signal),
            fetchBongTotals("ru", signal)
          ]),
        BONG_TOTALS_TIMEOUT_MS,
        "Strapi bong totals timed out"
      )
    : undefined;
  const hasHookahs = products.some(
    ({ attributes }) => getProductPath(attributes)?.[0] === "hookah"
  );
  const hookahTotals = hasHookahs
    ? await withReadDeadline(
        (signal) =>
          Promise.all([
            fetchHookahLandingTotals("uk", signal),
            fetchHookahLandingTotals("ru", signal)
          ]),
        HOOKAH_TOTALS_TIMEOUT_MS,
        "Strapi hookah landing totals timed out"
      )
    : undefined;

  return [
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
    ...sitemapBrands(index),
    ...sitemapTypes(index, products),
    ...(bongTotals
      ? sitemapLandings(index, { uk: bongTotals[0], ru: bongTotals[1] })
      : []),
    ...(hookahTotals
      ? sitemapHookahLandings(index, {
          uk: hookahTotals[0],
          ru: hookahTotals[1]
        })
      : []),
    ...articles
  ];
};

export default function sitemap() {
  return readSitemap(generateSitemap);
}
