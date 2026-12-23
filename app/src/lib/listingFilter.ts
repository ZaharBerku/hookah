import { GET_FILTER_QUERY } from "@/query/filter";

import { markCatalogDegraded } from "@/lib/catalogRead";
import {
  CLIENT_LIST_TIMEOUT_MS,
  type ListSearchParams,
  listingReadBudget
} from "@/lib/productList";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  type FilterBrand,
  type InitialFilter,
  brandFiltersForPage
} from "@/utils/catalog/filterBrands";
import { serverReadsFilter } from "@/utils/catalog/productPage";
import { getLocale } from "@/utils/helpers";

interface FilterRead {
  locale: "uk" | "ru";
  category?: string | null;
  page: string;
  type?: string | null;
  subtype?: string | null;
  brandSlug?: string | null;
  searchParams?: ListSearchParams;
}

export interface ListingFilter {
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
}

// The filter has a browser fallback, so it waits no longer than a listing that has one. A late answer
// is still stored for the next render.
const filterTimeout = (
  searchParams: ListSearchParams | undefined,
  startedAt: number
) =>
  Math.max(
    0,
    Math.min(
      listingReadBudget(searchParams).timeoutMs,
      CLIENT_LIST_TIMEOUT_MS - (Date.now() - startedAt)
    )
  );

// Same query and variables as the browser filter, so the server's read is the one it would make.
const readFilter = async (
  { locale, page, type, subtype, brandSlug, searchParams }: FilterRead,
  startedAt: number
): Promise<InitialFilter | null> => {
  const { data } = await withTimeout(
    cachedQuery({
      query: GET_FILTER_QUERY,
      variables: {
        locale: getLocale({ locale }),
        page,
        brandFilters: brandFiltersForPage(page, type, subtype)
      },
      // Callers pass only known pages, so an answer without a record is kept too.
      storeWhen: () => "store"
    }),
    filterTimeout(searchParams, startedAt),
    "Strapi filter record timed out"
  );
  const groups = data?.filters?.data?.at(0)?.attributes?.filter;
  if (!groups) return null;
  // A brand page shows no brand group.
  const brands: FilterBrand[] = brandSlug
    ? []
    : (data?.brands?.data ?? []).map(
        ({ attributes }: { attributes: FilterBrand }) => ({
          name: attributes.name,
          slug: attributes.slug
        })
      );
  return { filter: groups, brands };
};

const filterBy = async (
  read: FilterRead,
  startedAt: number
): Promise<ListingFilter> => {
  try {
    const initialFilter = await readFilter(read, startedAt);
    return { filterMissing: !initialFilter, initialFilter };
  } catch (error) {
    console.error(`Failed to load the filter record for ${read.page}`, error);
    markCatalogDegraded();
    return { filterMissing: false, initialFilter: null };
  }
};

// A page without a record renders without the filter column, and a failed read
// leaves the filter to the browser.
export const listingFilter = async (
  read: FilterRead
): Promise<ListingFilter> =>
  serverReadsFilter(read.category) ? filterBy(read, Date.now()) : {};

export const listingFilterOrShared = async ({
  fallback,
  ...read
}: FilterRead & { fallback: string }): Promise<
  ListingFilter & { page: string }
> => {
  if (!serverReadsFilter(read.category)) return { page: fallback };
  const startedAt = Date.now();
  const own = await filterBy(read, startedAt);
  if (own.initialFilter) return { page: read.page, ...own };
  if (!own.filterMissing) return { page: fallback, ...own };
  return {
    page: fallback,
    ...(await filterBy({ ...read, page: fallback }, startedAt))
  };
};
