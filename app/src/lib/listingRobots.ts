import {
  canonicalListPage,
  getInitialProductList,
  listingReadBudget
} from "@/lib/productList";
import { searchParamFilters } from "@/utils/catalog/filters";
import { Category } from "@/utils/types/enum";

type Listing = Pick<
  Parameters<typeof getInitialProductList>[0],
  | "locale"
  | "category"
  | "type"
  | "subtype"
  | "brandSlug"
  | "landing"
  | "searchParams"
>;

const NOINDEX = { index: false, follow: true };

export async function getListingRobots({ searchParams, ...listing }: Listing) {
  if (
    listing.category === Category.BONG &&
    Object.keys(searchParamFilters(searchParams)).length
  )
    return { ...NOINDEX };
  const { timeoutMs } = listingReadBudget(searchParams);
  if (timeoutMs === 0) return undefined;
  const list = await getInitialProductList({
    ...listing,
    searchParams: { page: String(canonicalListPage(searchParams)) },
    timeoutMs
  });
  return list?.pagination?.total === 0 ? { ...NOINDEX } : undefined;
}
