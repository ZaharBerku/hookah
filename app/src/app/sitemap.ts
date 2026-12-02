import { MetadataRoute } from "next";

import { loadCatalogProducts } from "@/lib/catalogProducts";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const dynamic = "force-dynamic";

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { uk, ru } = await loadCatalogProducts();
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
    ...sitemapProducts(products),
    ...sitemapBrands(index),
    ...sitemapTypes(index)
  ];
}
