import type { DocumentNode } from "graphql";

import { buildListFilters } from "@/utils/catalog/filters";
import { HOOKAH_LANDINGS } from "@/utils/catalog/hookahLandings";

import { totalsQuery } from "./totals";

const landingAliases = HOOKAH_LANDINGS.map((_, index) => `h${index}`);

export const HOOKAH_LANDING_TOTALS_QUERY: DocumentNode = totalsQuery(
  "HookahLandingTotals",
  landingAliases
);

export const hookahLandingTotalsVariables = (
  locale: "uk" | "ru"
): Record<string, unknown> => ({
  locale,
  ...Object.fromEntries(
    HOOKAH_LANDINGS.map(({ filter }, index) => [
      landingAliases[index],
      buildListFilters({ category: "hookah", landing: filter })
    ])
  )
});
