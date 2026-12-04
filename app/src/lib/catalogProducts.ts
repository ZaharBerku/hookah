import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { GET_TOBACCO_BRAND_VARIANTS_QUERY } from "@/query/tobacco";
import { type DocumentNode, print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";

const MAX_PAGES = 100;
const PAGE_CONCURRENCY = 4;
const PAGE_TIMEOUT_MS = 10_000;

export type CatalogRow = { attributes: any };

type Pagination = { pageCount: number; total?: number };

const fetchPage = async (
  query: DocumentNode,
  page: number,
  variables: Record<string, unknown>
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Strapi did not answer list page ${page}`)),
      PAGE_TIMEOUT_MS
    );
  });
  try {
    const { products } = await Promise.race([
      fetchCatalogData(query, { ...variables, page }),
      timeout
    ]);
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
  variables: Record<string, unknown> = {}
) => {
  const first = await fetchPage(query, 1, variables);
  const { pageCount, total } = first.meta.pagination;
  if (pageCount > MAX_PAGES) {
    throw new Error(`Strapi reported ${pageCount} product pages`);
  }
  const pages = [first];
  for (let start = 2; start <= pageCount; start += PAGE_CONCURRENCY) {
    const batch = Array.from(
      { length: Math.min(PAGE_CONCURRENCY, pageCount - start + 1) },
      (_, index) => fetchPage(query, start + index, variables)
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
  const rows = pages.flatMap(({ data }) => data);
  if (total !== undefined && rows.length !== total) {
    throw new Error("Strapi returned an incomplete product list");
  }
  return rows;
};

export const loadTobaccoBrandProducts = (locale: "uk" | "ru", brand: string) =>
  cachedCatalog([print(GET_TOBACCO_BRAND_VARIANTS_QUERY), locale, brand], () =>
    fetchAllPages(GET_TOBACCO_BRAND_VARIANTS_QUERY, { locale, brand })
  );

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
