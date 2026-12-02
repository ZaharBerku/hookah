import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { type DocumentNode, print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";

const MAX_PAGES = 100;

export type CatalogRow = { attributes: any };

const fetchAllPages = async (query: DocumentNode) => {
  const rows: CatalogRow[] = [];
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
export const loadCatalogProducts = () =>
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
