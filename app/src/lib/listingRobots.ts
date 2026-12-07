import {
  canonicalListPage,
  getInitialProductList,
  listingReadBudget
} from "@/lib/productList";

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

export async function getListingRobots({ searchParams, ...listing }: Listing) {
  const { timeoutMs } = listingReadBudget(searchParams);
  if (timeoutMs === 0) return undefined;
  const list = await getInitialProductList({
    ...listing,
    searchParams: { page: String(canonicalListPage(searchParams)) },
    timeoutMs
  });
  return list?.pagination?.total === 0
    ? { index: false, follow: true }
    : undefined;
}
