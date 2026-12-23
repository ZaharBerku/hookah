import { GET_FILTER_QUERY } from "@/query/filter";

import { markCatalogDegraded } from "@/lib/catalogRead";
import { type ListSearchParams, listingReadBudget } from "@/lib/productList";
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
  searchParams?: ListSearchParams;
}

export interface ListingFilter {
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
}

// Same query and variables as the browser filter, so the server's read is the one it would make.
const readFilter = async ({
  locale,
  page,
  type,
  subtype,
  searchParams
}: FilterRead): Promise<InitialFilter | null> => {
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
    listingReadBudget(searchParams).timeoutMs,
    "Strapi filter record timed out"
  );
  const filter = data?.filters?.data?.at(0)?.attributes?.filter;
  if (!filter) return null;
  const brands: FilterBrand[] = (data?.brands?.data ?? []).map(
    ({ attributes }: { attributes: FilterBrand }) => ({
      name: attributes.name,
      slug: attributes.slug
    })
  );
  return { filter, brands };
};

// A page without a record renders without the filter column, and a failed read
// leaves the filter to the browser as before.
export const listingFilter = async (
  read: FilterRead
): Promise<ListingFilter> => {
  if (!serverReadsFilter(read.category)) return {};
  try {
    const initialFilter = await readFilter(read);
    return { filterMissing: !initialFilter, initialFilter };
  } catch (error) {
    console.error(`Failed to load the filter record for ${read.page}`, error);
    markCatalogDegraded();
    return { filterMissing: false, initialFilter: null };
  }
};

export const listingFilterOrShared = async ({
  fallback,
  ...read
}: FilterRead & { fallback: string }): Promise<
  ListingFilter & { page: string }
> => {
  const own = await listingFilter(read);
  if (own.initialFilter) return { page: read.page, ...own };
  if (!own.filterMissing) return { page: fallback, ...own };
  return {
    page: fallback,
    ...(await listingFilter({ ...read, page: fallback }))
  };
};
