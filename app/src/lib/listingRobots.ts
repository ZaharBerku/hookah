import { getInitialProductList } from "@/lib/productList";

type Listing = Pick<
  Parameters<typeof getInitialProductList>[0],
  "locale" | "category" | "type" | "brandSlug"
>;

export async function getListingRobots(listing: Listing) {
  const list = await getInitialProductList(listing);
  return list?.pagination?.total === 0
    ? { index: false, follow: true }
    : undefined;
}
