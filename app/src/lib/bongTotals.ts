import { BONG_TOTALS_QUERY, bongTotalsVariables } from "@/query/bong";

import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { cachedQuery } from "@/lib/server";
import { BONG_TYPES, LANDINGS } from "@/utils/catalog/bong";
import { getLocale } from "@/utils/helpers";

export type BongTotals = {
  types: Record<string, number>;
  landings: Record<string, number>;
};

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

export const EMPTY_BONG_TOTALS: BongTotals = toTotals();

export const loadBongTotals = async (
  locale: "uk" | "ru"
): Promise<BongTotals> => {
  const currentLocale = getLocale({ locale });
  try {
    const { data } = await cachedQuery({
      query: BONG_TOTALS_QUERY,
      variables: bongTotalsVariables(currentLocale)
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

export const bongTotalsOrEmpty = (locale: "uk" | "ru"): Promise<BongTotals> =>
  loadBongTotals(locale).catch(() => EMPTY_BONG_TOTALS);
