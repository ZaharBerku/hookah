import {
  LANDING_TOTALS_QUERY,
  landingTotalsVariables
} from "@/query/landingTotals";

import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { fetchCatalogData } from "@/lib/server";
import { CATALOG_LANDINGS, landingPath } from "@/utils/catalog/catalogLandings";
import { getLocale } from "@/utils/helpers";

export type LandingTotals = Readonly<Record<string, number>>;

// For the sitemap, which reads every source from Strapi, never an answer from before a publication.
export const fetchLandingTotals = async (
  locale: "uk" | "ru",
  signal: AbortSignal
): Promise<LandingTotals> => {
  const currentLocale = getLocale({ locale });
  const read = (picksOnly: boolean) =>
    fetchCatalogData(
      LANDING_TOTALS_QUERY,
      landingTotalsVariables(currentLocale, { picksOnly }),
      signal
    );
  let data: Awaited<ReturnType<typeof fetchCatalogData>>;
  try {
    data = await read(false);
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the landing totals query for ${currentLocale} (${describeRejection(error)}); counting city selections by their listed products`
    );
    try {
      data = await read(true);
    } catch (retryError) {
      if (!isRejectedQuery(retryError)) throw retryError;
      console.warn(
        `Strapi rejected the landing totals query for ${currentLocale} again (${describeRejection(retryError)}); counting nothing`
      );
      return Object.fromEntries(
        CATALOG_LANDINGS.map((landing) => [landingPath(landing), 0])
      );
    }
  }
  return Object.fromEntries(
    CATALOG_LANDINGS.map((landing, index) => {
      const total = data?.[`l${index}`]?.meta?.pagination?.total;
      if (typeof total !== "number") {
        throw new Error("Strapi returned incomplete landing totals");
      }
      return [landingPath(landing), total];
    })
  );
};
