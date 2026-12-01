import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import type { DocumentNode } from "graphql";
import { MetadataRoute } from "next";

import { cachedQuery } from "@/lib/server";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const revalidate = 300;

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];

const fetchAllPages = async (query: DocumentNode) => {
  const rows: { attributes: any }[] = [];
  for (let page = 1, pageCount = 1; page <= pageCount; page++) {
    const { data } = await cachedQuery({ query, variables: { page } });
    rows.push(...data.products.data);
    pageCount = data.products.meta.pagination.pageCount;
  }
  return rows;
};

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const uk = await fetchAllPages(GET_SITEMAP_PRODUCTS_QUERY);
  if (!uk.length)
    throw new Error("Strapi returned no products for the sitemap");
  const ruUpdatedAt = new Map(
    (await fetchAllPages(GET_SITEMAP_TRANSLATIONS_QUERY)).map(
      ({ attributes }) => [attributes.compositeId, attributes.updatedAt]
    )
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
