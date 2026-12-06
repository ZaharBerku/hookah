import {
  GET_SITEMAP_PRODUCTS_QUERY,
  GET_SITEMAP_TRANSLATIONS_QUERY
} from "@/query/schema";
import { GET_TOBACCO_BRAND_VARIANTS_QUERY } from "@/query/tobacco";
import { type DocumentNode, print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";

const MAX_PAGES = 100;
const PAGE_TIMEOUT_MS = 10_000;

export type CatalogRow = { attributes: any };

type Pagination = { pageCount: number; total?: number };

const fetchPage = async (
  query: DocumentNode,
  page: number,
  variables: Record<string, unknown>,
  signal?: AbortSignal
) => {
  const { products } = await withReadDeadline(
    (deadline) => fetchCatalogData(query, { ...variables, page }, deadline),
    PAGE_TIMEOUT_MS,
    `Strapi did not answer list page ${page}`,
    signal
  );
  return products as {
    data: CatalogRow[];
    meta: { pagination: Pagination };
  };
};

// Pages that disagree on the size of the list mean it changed while being read.
const fetchAllPages = async (
  query: DocumentNode,
  variables: Record<string, unknown> = {},
  signal?: AbortSignal
) => {
  const first = await fetchPage(query, 1, variables, signal);
  const { pageCount, total } = first.meta.pagination;
  if (pageCount > MAX_PAGES) {
    throw new Error(`Strapi reported ${pageCount} product pages`);
  }
  const pages = [first];
  for (let page = 2; page <= pageCount; page++) {
    pages.push(await fetchPage(query, page, variables, signal));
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

export const loadTobaccoBrandProducts = (
  locale: "uk" | "ru",
  brand: string,
  signal?: AbortSignal
) =>
  cachedCatalog(
    [print(GET_TOBACCO_BRAND_VARIANTS_QUERY), locale, brand],
    (loadSignal) =>
      fetchAllPages(
        GET_TOBACCO_BRAND_VARIANTS_QUERY,
        { locale, brand },
        loadSignal
      ),
    { signal, storeWhen: (rows) => (rows.length ? "store" : "known") }
  );

// Both locales come from one cache entry, so every page is from the same moment.
export const loadCatalogProducts = () =>
  cachedCatalog(
    [print(GET_SITEMAP_PRODUCTS_QUERY), print(GET_SITEMAP_TRANSLATIONS_QUERY)],
    async (signal) => {
      const controller = new AbortController();
      const stop = () => controller.abort(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      try {
        const [uk, ru] = await Promise.all([
          fetchAllPages(GET_SITEMAP_PRODUCTS_QUERY, {}, controller.signal),
          fetchAllPages(GET_SITEMAP_TRANSLATIONS_QUERY, {}, controller.signal)
        ]);
        if (!uk.length) {
          throw new Error("Strapi returned no products for the sitemap");
        }
        return { uk, ru };
      } finally {
        signal.removeEventListener("abort", stop);
        controller.abort();
      }
    }
  );
