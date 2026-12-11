import {
  LANDING_TOTALS_QUERY,
  type LandingTotalsGroup,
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

// A CMS without the pod schema rejects the pod query; it must not take the other landings down with it.
const fetchGroupTotals = async (
  locale: "uk" | "ru",
  group: LandingTotalsGroup,
  signal: AbortSignal
): Promise<LandingTotals> => {
  const indexes = landingIndexes(group);
  try {
    const data = await fetchCatalogData(
      group === "pod" ? POD_LANDING_TOTALS_QUERY : LANDING_TOTALS_QUERY,
      landingTotalsVariables(locale, { group }),
      signal
    );
    return totalsOf(data, indexes);
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the ${group} landing totals query for ${locale} (${describeRejection(error)}); counting nothing`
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
    fetchGroupTotals(currentLocale, "base", signal),
    fetchGroupTotals(currentLocale, "pod", signal)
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
