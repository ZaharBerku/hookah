import {
  HOOKAH_LANDING_TOTALS_QUERY,
  hookahLandingTotalsVariables
} from "@/query/hookahLandingTotals";

import { describeRejection, isRejectedQuery } from "@/lib/rejectedQuery";
import { fetchCatalogData } from "@/lib/server";
import { HOOKAH_LANDINGS } from "@/utils/catalog/hookahLandings";
import { getLocale } from "@/utils/helpers";

export type HookahLandingTotals = Readonly<Record<string, number>>;

// For the sitemap, which reads every source from Strapi, never an answer from before a publication.
export const fetchHookahLandingTotals = async (
  locale: "uk" | "ru",
  signal: AbortSignal
): Promise<HookahLandingTotals> => {
  const currentLocale = getLocale({ locale });
  let data: Awaited<ReturnType<typeof fetchCatalogData>>;
  try {
    data = await fetchCatalogData(
      HOOKAH_LANDING_TOTALS_QUERY,
      hookahLandingTotalsVariables(currentLocale),
      signal
    );
  } catch (error) {
    if (!isRejectedQuery(error)) throw error;
    console.warn(
      `Strapi rejected the hookah landing totals query for ${currentLocale} (${describeRejection(error)}); counting nothing`
    );
    return Object.fromEntries(HOOKAH_LANDINGS.map(({ slug }) => [slug, 0]));
  }
  return Object.fromEntries(
    HOOKAH_LANDINGS.map(({ slug }, index) => {
      const total = data?.[`h${index}`]?.meta?.pagination?.total;
      if (typeof total !== "number") {
        throw new Error("Strapi returned incomplete hookah landing totals");
      }
      return [slug, total];
    })
  );
};
