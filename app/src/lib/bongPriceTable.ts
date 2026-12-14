import { getInitialProductList } from "@/lib/productList";
import { landingOf } from "@/utils/catalog/bong";
import type { LandingFilter } from "@/utils/catalog/filters";
import { type PriceRow, rolePriceRows } from "@/utils/catalog/priceTable";
import { SORT_PARAM, type SortOption } from "@/utils/catalog/sort";
import { Category } from "@/utils/types";

const PRICE_TABLE_TIMEOUT_MS = 40_000;

export const BONG_PRICE_ROLES = [
  "cheapest",
  "popular",
  "percolator",
  "ice",
  "premium"
] as const;

export type BongPriceRole = (typeof BONG_PRICE_ROLES)[number];

const ICE_NOTCHES: LandingFilter = {
  field: "currentProduct.bong.iceNotches",
  operator: "eq",
  value: true
};

const ROLE_LISTS: Record<
  BongPriceRole,
  { sort: SortOption; landing?: LandingFilter }
> = {
  cheapest: { sort: "cheap" },
  popular: { sort: "popular" },
  percolator: {
    sort: "popular",
    landing: landingOf("bonhy", "z-perkolyatorom")?.filter
  },
  ice: { sort: "popular", landing: ICE_NOTCHES },
  premium: { sort: "expensive" }
};

export async function bongPriceRows(
  locale: "uk" | "ru",
  type: string,
  roleName: (role: BongPriceRole) => string
): Promise<PriceRow[]> {
  const lists = await Promise.all(
    BONG_PRICE_ROLES.map(async (role) => {
      const { sort, landing } = ROLE_LISTS[role];
      try {
        return await getInitialProductList({
          locale,
          searchParams: { [SORT_PARAM]: sort },
          category: Category.BONG,
          type,
          landing,
          timeoutMs: PRICE_TABLE_TIMEOUT_MS
        });
      } catch {
        return null;
      }
    })
  );
  return rolePriceRows(
    locale,
    BONG_PRICE_ROLES.map((role, index) => ({
      role: roleName(role),
      products: lists[index]?.products
    }))
  );
}
