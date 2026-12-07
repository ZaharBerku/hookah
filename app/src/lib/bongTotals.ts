import { BONG_TOTALS_QUERY, bongTotalsVariables } from "@/query/bong";

import { type ListSearchParams, listingReadBudget } from "@/lib/productList";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { BONG_TYPES, LANDINGS } from "@/utils/catalog/bong";
import { getLocale } from "@/utils/helpers";

export type BongTotals = Readonly<{
  types: Readonly<Record<string, number>>;
  landings: Readonly<Record<string, number>>;
}>;

const toTotals = (data?: Record<string, any>): BongTotals => {
  const total = (alias: string): number => {
    if (!data) return 0;
    const value = data[alias]?.meta?.pagination?.total;
    if (typeof value !== "number") {
      throw new Error("Strapi returned incomplete bong totals");
    }
    return value;
  };
  return {
    types: Object.fromEntries(
      BONG_TYPES.map((type, index) => [type, total(`t${index}`)])
    ),
    landings: Object.fromEntries(
      LANDINGS.map(({ slug }, index) => [slug, total(`l${index}`)])
    )
  };
};

const freeze = ({ types, landings }: BongTotals): BongTotals =>
  Object.freeze({
    types: Object.freeze(types),
    landings: Object.freeze(landings)
  });

export const EMPTY_BONG_TOTALS = freeze(toTotals());

export const loadBongTotals = async (
  locale: "uk" | "ru"
): Promise<BongTotals> => {
  const currentLocale = getLocale({ locale });
  try {
    const { data } = await cachedQuery({
      query: BONG_TOTALS_QUERY,
      variables: bongTotalsVariables(currentLocale),
      // Counts have no rows, and one fixed key per locale may keep zeros too.
      storeWhen: () => "store"
    });
    return toTotals(data ?? {});
  } catch (error) {
    // A Strapi without the bong fields rejects the query: nothing matches.
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the bong totals query for ${currentLocale} (${describeRejection(error)}); counting nothing`
    );
    return EMPTY_BONG_TOTALS;
  }
};

export const bongTotalsOrEmpty = (
  locale: "uk" | "ru",
  searchParams?: ListSearchParams
): Promise<BongTotals> =>
  withTimeout(
    loadBongTotals(locale),
    listingReadBudget(searchParams).timeoutMs,
    "Strapi bong totals timed out"
  ).catch((error) => {
    console.error(
      `Failed to load bong totals for ${getLocale({ locale })}`,
      error
    );
    return EMPTY_BONG_TOTALS;
  });
