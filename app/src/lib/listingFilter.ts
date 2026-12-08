import { GET_FILTER_QUERY } from "@/query/filter";

import { markCatalogDegraded } from "@/lib/catalogRead";
import { type ListSearchParams, listingReadBudget } from "@/lib/productList";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { brandFiltersForPage } from "@/utils/catalog/filterBrands";
import { getLocale } from "@/utils/helpers";

// The same request the client filter sends; a page without a record can then
// render without the filter column instead of removing it after load.
export const listingFilterMissing = async ({
  locale,
  page,
  type,
  searchParams
}: {
  locale: "uk" | "ru";
  page: string;
  type?: string;
  searchParams?: ListSearchParams;
}): Promise<boolean> => {
  try {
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
    return !data?.filters?.data?.at(0)?.attributes?.filter;
  } catch (error) {
    console.error(`Failed to load the filter record for ${page}`, error);
    markCatalogDegraded();
    return false;
  }
};
