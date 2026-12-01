import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { type DocumentNode, print } from "graphql";
import { MetadataRoute } from "next";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";
import { buildLastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import sitemapBrands from "./sitemapBrands";
import sitemapProducts from "./sitemapProducts";
import sitemapTypes from "./sitemapTypes";

export const dynamic = "force-dynamic";

const CATEGORIES = ["hookah", "tobacco", "coal", "accessory"];
const MAX_PAGES = 100;

type Row = { attributes: any };

const fetchAllPages = async (query: DocumentNode) => {
  const rows: Row[] = [];
  for (let page = 1, pageCount = 1; page <= pageCount; page++) {
    const { products } = await fetchCatalogData(query, { page });
    rows.push(...products.data);
    pageCount = products.meta.pagination.pageCount;
    if (pageCount > MAX_PAGES) {
      throw new Error(`Strapi reported ${pageCount} sitemap pages`);
    }
  }
  return rows;
};

// Both locales come from one cache entry, so every page is from the same moment.
const loadProducts = () =>
  cachedCatalog(
    [print(GET_SITEMAP_PRODUCTS_QUERY), print(GET_SITEMAP_TRANSLATIONS_QUERY)],
    async () => {
      const uk = await fetchAllPages(GET_SITEMAP_PRODUCTS_QUERY);
      if (!uk.length) {
        throw new Error("Strapi returned no products for the sitemap");
      }
      return { uk, ru: await fetchAllPages(GET_SITEMAP_TRANSLATIONS_QUERY) };
    }
  );

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { uk, ru } = await loadProducts();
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
