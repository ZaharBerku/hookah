import {
  LANDING_TOTALS_QUERY,
  POD_LANDING_TOTALS_QUERY,
  landingIndexes,
  landingTotalsVariables
} from "@/query/landingTotals";

import { isDegraded, markDegraded } from "@/lib/degradedMark";
import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { fetchCatalogData } from "@/lib/server";
import { CATALOG_LANDINGS, landingPath } from "@/utils/catalog/catalogLandings";
import { getLocale } from "@/utils/helpers";

export type LandingTotals = Readonly<Record<string, number>>;

type Data = Awaited<ReturnType<typeof fetchCatalogData>>;

const zeros = (indexes: readonly number[]): LandingTotals =>
  Object.fromEntries(
    indexes.map((index) => [landingPath(CATALOG_LANDINGS[index]), 0])
  );

const totalsOf = (data: Data, indexes: readonly number[]): LandingTotals =>
  Object.fromEntries(
    indexes.map((index) => {
      const total = data?.[`l${index}`]?.meta?.pagination?.total;
      if (typeof total !== "number") {
        throw new Error("Strapi returned incomplete landing totals");
      }
      return [landingPath(CATALOG_LANDINGS[index]), total];
    })
  );

const fetchBaseTotals = async (
  locale: "uk" | "ru",
  signal: AbortSignal
): Promise<LandingTotals> => {
  const indexes = landingIndexes("base");
  const read = (picksOnly: boolean) =>
    fetchCatalogData(
      LANDING_TOTALS_QUERY,
      landingTotalsVariables(locale, { picksOnly, group: "base" }),
      signal
    );
  let data: Data;
  try {
    data = await read(false);
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the landing totals query for ${locale} (${describeRejection(error)}); counting city selections by their listed products`
    );
    try {
      data = await read(true);
    } catch (retryError) {
      if (!isRejectedQuery(retryError)) throw retryError;
      console.warn(
        `Strapi rejected the landing totals query for ${locale} again (${describeRejection(retryError)}); counting nothing`
      );
      return markDegraded(zeros(indexes));
    }
  }
  return totalsOf(data, indexes);
};

// A CMS without the pod schema rejects this query; it must not take the other landings down with it.
const fetchPodTotals = async (
  locale: "uk" | "ru",
  signal: AbortSignal
): Promise<LandingTotals> => {
  const indexes = landingIndexes("pod");
  try {
    const data = await fetchCatalogData(
      POD_LANDING_TOTALS_QUERY,
      landingTotalsVariables(locale, { group: "pod" }),
      signal
    );
    return totalsOf(data, indexes);
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the pod landing totals query for ${locale} (${describeRejection(error)}); counting nothing`
    );
    return markDegraded(zeros(indexes));
  }
};

// For the sitemap, which reads every source from Strapi, never an answer from before a publication.
export const fetchLandingTotals = async (
  locale: "uk" | "ru",
  signal: AbortSignal
): Promise<LandingTotals> => {
  const currentLocale = getLocale({ locale });
  const [base, pod] = await Promise.all([
    fetchBaseTotals(currentLocale, signal),
    fetchPodTotals(currentLocale, signal)
  ]);
  const merged = { ...base, ...pod };
  return markDegraded(
    Object.fromEntries(
      CATALOG_LANDINGS.map((landing) => [
        landingPath(landing),
        merged[landingPath(landing)]
      ])
    ),
    isDegraded(base) || isDegraded(pod)
  );
};
