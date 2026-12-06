import { MetadataRoute } from "next";

import { fetchSitemapProducts } from "@/lib/catalogProducts";
import { readSitemap } from "@/lib/sitemapSnapshot";
import { loadArticleSitemap } from "@/utils/seo/articleSitemap";
import { INFO_PAGES } from "@/utils/seo/infoPages";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];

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

  return [
    listingEntry(index, "uk", "", 1, "weekly"),
    listingEntry(index, "ru", "", 1, "weekly"),
    ...CATEGORIES.flatMap((category) => [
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
    ...articles
  ];
};

export default function sitemap() {
  return readSitemap(generateSitemap);
}
