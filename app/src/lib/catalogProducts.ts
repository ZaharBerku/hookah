import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { type DocumentNode, print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";

const MAX_PAGES = 100;

export type CatalogRow = { attributes: any };

const fetchAllPages = async (query: DocumentNode) => {
  const first = await fetchCatalogData(query, { page: 1 });
  const pageCount: number = first.products.meta.pagination.pageCount;
  if (pageCount > MAX_PAGES) {
    throw new Error(`Strapi reported ${pageCount} sitemap pages`);
  }
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
      fetchCatalogData(query, { page: index + 2 })
    )
  );
  return [first, ...rest].flatMap(
    ({ products }): CatalogRow[] => products.data
  );
};

// Both locales come from one cache entry, so every page is from the same moment.
export const loadCatalogProducts = () =>
  cachedCatalog(
    [print(GET_SITEMAP_PRODUCTS_QUERY), print(GET_SITEMAP_TRANSLATIONS_QUERY)],
    async () => {
      const [uk, ru] = await Promise.all([
        fetchAllPages(GET_SITEMAP_PRODUCTS_QUERY),
        fetchAllPages(GET_SITEMAP_TRANSLATIONS_QUERY)
      ]);
      if (!uk.length) {
        throw new Error("Strapi returned no products for the sitemap");
      }
      return { uk, ru };
    }
  );
