import {
  GET_SITEMAP_PRODUCTS_FALLBACK_QUERY,
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { type DocumentNode, print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";

const MAX_PAGES = 100;
const PAGE_CONCURRENCY = 4;
const PAGE_TIMEOUT_MS = 10_000;

export type CatalogRow = { attributes: any };

type Pagination = { pageCount: number; total?: number };

type CatalogFetch = typeof fetchCatalogData;

const fetchPage = async (
  query: DocumentNode,
  page: number,
  run: CatalogFetch
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Strapi did not answer list page ${page}`)),
      PAGE_TIMEOUT_MS
    );
  });
  try {
    const { products } = await Promise.race([run(query, { page }), timeout]);
    return products as {
      data: CatalogRow[];
      meta: { pagination: Pagination };
    };
  } finally {
    clearTimeout(timer);
  }
};

// Pages that disagree on the size of the list mean it changed while being read.
const fetchAllPages = async (
  query: DocumentNode,
  run: CatalogFetch = fetchCatalogData
) => {
  const first = await fetchPage(query, 1, run);
  const { pageCount, total } = first.meta.pagination;
  if (pageCount > MAX_PAGES) {
    throw new Error(`Strapi reported ${pageCount} sitemap pages`);
  }
  const pages = [first];
  for (let start = 2; start <= pageCount; start += PAGE_CONCURRENCY) {
    const batch = Array.from(
      { length: Math.min(PAGE_CONCURRENCY, pageCount - start + 1) },
      (_, index) => fetchPage(query, start + index, run)
    );
    pages.push(...(await Promise.all(batch)));
  }
  for (const { meta } of pages) {
    if (
      meta.pagination.pageCount !== pageCount ||
      meta.pagination.total !== total
    ) {
      throw new Error("The product list changed while it was being read");
    }
  }
  return pages.flatMap(({ data }) => data);
};

const loadProductPages = async (query: DocumentNode, run?: CatalogFetch) => {
  const [uk, ru] = await Promise.all([
    fetchAllPages(query, run),
    fetchAllPages(GET_SITEMAP_TRANSLATIONS_QUERY)
  ]);
  if (!uk.length) {
    throw new Error("Strapi returned no products for the sitemap");
  }
  return { uk, ru };
};

// Both locales come from one cache entry, so every page is from the same moment.
export const loadCatalogProducts = async () => {
  let relationRequestFailed = false;
  const fetchWithRelations: CatalogFetch = async (query, variables) => {
    try {
      return await fetchCatalogData(query, variables);
    } catch (error) {
      relationRequestFailed = true;
      throw error;
    }
  };

  try {
    return await cachedCatalog(
      [
        print(GET_SITEMAP_PRODUCTS_QUERY),
        print(GET_SITEMAP_TRANSLATIONS_QUERY)
      ],
      () => loadProductPages(GET_SITEMAP_PRODUCTS_QUERY, fetchWithRelations)
    );
  } catch (error) {
    if (!relationRequestFailed) throw error;
    // Keep degraded data outside the permanent cache so the rich query can recover.
    return loadProductPages(GET_SITEMAP_PRODUCTS_FALLBACK_QUERY);
  }
};
