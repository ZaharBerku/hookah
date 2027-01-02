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

export type CatalogRow = { documentId?: string; attributes: any };

type Pagination = { pageCount: number; total: number };

const fetchPage = async (
  query: DocumentNode,
  page: number,
  variables: Record<string, unknown>,
  signal?: AbortSignal,
  pageTimeoutMs?: number
) => {
  const read = (pageSignal?: AbortSignal) =>
    fetchCatalogData(query, { ...variables, page }, pageSignal);
  const { products } = await (pageTimeoutMs === undefined
    ? read(signal)
    : withReadDeadline(
        read,
        pageTimeoutMs,
        `Strapi did not answer list page ${page}`,
        signal
      ));
  return products as {
    data: CatalogRow[];
    meta: { pagination: Pagination };
  };
};

// Pages that disagree on the size of the list mean it changed while being read.
export const fetchAllPages = async (
  query: DocumentNode,
  variables: Record<string, unknown> = {},
  signal?: AbortSignal,
  pageTimeoutMs?: number,
  options?: { rejectDocumentOverlap: boolean }
) => {
  const first = await fetchPage(query, 1, variables, signal, pageTimeoutMs);
  const { pageCount, total } = first.meta.pagination;
  if (pageCount > MAX_PAGES) {
    throw new Error(`Strapi reported ${pageCount} product pages`);
  }
  if (
    !Number.isSafeInteger(pageCount) ||
    pageCount < 0 ||
    !Number.isSafeInteger(total) ||
    total < 0
  ) {
    throw new Error("Invalid product pagination");
  }
  const pages = [first];
  for (let page = 2; page <= pageCount; page++) {
    pages.push(await fetchPage(query, page, variables, signal, pageTimeoutMs));
  }
  const pageById = new Map<string, number>();
  for (let page = 0; page < pages.length; page++) {
    const { meta, data } = pages[page];
    if (
      meta.pagination.pageCount !== pageCount ||
      meta.pagination.total !== total
    ) {
      throw new Error("The product list changed while it was being read");
    }
    if (!options?.rejectDocumentOverlap || pages.length === 1) continue;
    for (const row of data) {
      const id = row?.documentId;
      if (
        typeof id !== "string" ||
        !id.trim() ||
        row.attributes?.locale !== variables.locale
      )
        continue;
      const previous = pageById.get(id);
      if (previous !== undefined && previous !== page) {
        throw new Error("Strapi returned overlapping product pages");
      }
      pageById.set(id, page);
    }
  }
  const rows = pages.flatMap(({ data }) => data);
  if (rows.length !== total) {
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
        loadSignal,
        PAGE_TIMEOUT_MS
      ),
    { signal, storeWhen: (rows) => (rows.length ? "store" : "known") }
  );

const readSitemapProducts = async (
  signal: AbortSignal | undefined,
  pageTimeoutMs?: number
) => {
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [uk, ru] = await Promise.all([
      fetchAllPages(
        GET_SITEMAP_PRODUCTS_QUERY,
        {},
        controller.signal,
        pageTimeoutMs
      ),
      fetchAllPages(
        GET_SITEMAP_TRANSLATIONS_QUERY,
        {},
        controller.signal,
        pageTimeoutMs
      )
    ]);
    if (!uk.length) {
      throw new Error("Strapi returned no products for the sitemap");
    }
    return { uk, ru };
  } finally {
    signal?.removeEventListener("abort", stop);
    controller.abort();
  }
};

// A caller's own signal bounds the whole read; without one every page has a deadline.
export const fetchSitemapProducts = (signal?: AbortSignal) =>
  readSitemapProducts(signal, signal ? undefined : PAGE_TIMEOUT_MS);

// Both locales come from one cache entry, so every page is from the same moment.
export const loadCatalogProducts = () =>
  cachedCatalog(
    [print(GET_SITEMAP_PRODUCTS_QUERY), print(GET_SITEMAP_TRANSLATIONS_QUERY)],
    (signal) => readSitemapProducts(signal, PAGE_TIMEOUT_MS)
  );
