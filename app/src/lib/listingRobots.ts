import { isNotFound } from "@/lib/nextStore";
import {
  canonicalListPage,
  getInitialProductList,
  listingReadBudget
} from "@/lib/productList";
import {
  type InitialProductList,
  searchParamFilters
} from "@/utils/catalog/filters";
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

export async function getListingSnapshot({
  searchParams,
  ...listing
}: Listing): Promise<{
  list: InitialProductList | null;
  robots: typeof NOINDEX | undefined;
}> {
  if (
    listing.category === Category.BONG &&
    Object.keys(searchParamFilters(searchParams)).length
  )
    return { list: null, robots: { ...NOINDEX } };
  const { timeoutMs } = listingReadBudget(searchParams);
  if (timeoutMs === 0) return { list: null, robots: undefined };
  let list: InitialProductList | null;
  try {
    list = await getInitialProductList({
      ...listing,
      searchParams: { page: String(canonicalListPage(searchParams)) },
      timeoutMs
    });
  } catch (error) {
    // A page past the end is answered by the page itself, which knows where to send it.
    if (isNotFound(error)) return { list: null, robots: undefined };
    throw error;
  }
  return {
    list,
    robots: list?.pagination?.total === 0 ? { ...NOINDEX } : undefined
  };
}

export async function getListingRobots(input: Listing) {
  return (await getListingSnapshot(input)).robots;
}
