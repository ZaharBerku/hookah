import { GET_FILTER_QUERY } from "@/query/filter";

import { markCatalogDegraded } from "@/lib/catalogRead";
import { type ListSearchParams, listingReadBudget } from "@/lib/productList";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { brandFiltersForPage } from "@/utils/catalog/filterBrands";
import { getLocale } from "@/utils/helpers";

interface FilterRecordRead {
  locale: "uk" | "ru";
  page: string;
  type?: string;
  searchParams?: ListSearchParams;
}

// The same request the client filter sends, so both share one cached answer.
const hasFilterRecord = async ({
  locale,
  page,
  type,
  searchParams
}: FilterRecordRead): Promise<boolean> => {
  const { data } = await withTimeout(
    cachedQuery({
      query: GET_FILTER_QUERY,
      variables: {
        locale: getLocale({ locale }),
        page,
        brandFilters: brandFiltersForPage(page, type, undefined)
      },
      // Callers pass only known pages, so an answer without a record is kept too.
      storeWhen: () => "store"
    }),
    listingReadBudget(searchParams).timeoutMs,
    "Strapi filter record timed out"
  );
  return Boolean(data?.filters?.data?.at(0)?.attributes?.filter);
};

// A page without a record can then render without the filter column instead
// of removing it after load.
export const listingFilterMissing = async (
  read: FilterRecordRead
): Promise<boolean> => {
  try {
    return !(await hasFilterRecord(read));
  } catch (error) {
    console.error(`Failed to load the filter record for ${read.page}`, error);
    markCatalogDegraded();
    return false;
  }
};

// The page's own record when it has one, otherwise the shared fallback.
export const listingFilterPage = async ({
  fallback,
  ...read
}: FilterRecordRead & { fallback: string }): Promise<string> => {
  try {
    return (await hasFilterRecord(read)) ? read.page : fallback;
  } catch (error) {
    console.error(`Failed to load the filter record for ${read.page}`, error);
    markCatalogDegraded();
    return fallback;
  }
};
