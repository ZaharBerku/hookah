import { GET_ALL_PRODUCTS_SITEMAP_QUERY } from "@/query/schema";
import { MetadataRoute } from "next";

import { cachedQuery } from "@/lib/server";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const revalidate = 300;

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { data } = await cachedQuery({ query: GET_ALL_PRODUCTS_SITEMAP_QUERY });
  const products = data.products.data;
  if (!products?.length)
    throw new Error("Strapi returned no products for the sitemap");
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
