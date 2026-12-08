import type { DocumentNode } from "graphql";

import {
  CATALOG_LANDINGS,
  landingCountFilters
} from "@/utils/catalog/catalogLandings";

import { totalsQuery } from "./totals";

const landingAliases = CATALOG_LANDINGS.map((_, index) => `l${index}`);

export const LANDING_TOTALS_QUERY: DocumentNode = totalsQuery(
  "CatalogLandingTotals",
  landingAliases
);

export const landingTotalsVariables = (
  locale: "uk" | "ru",
  options?: { picksOnly?: boolean }
): Record<string, unknown> => ({
  locale,
  ...Object.fromEntries(
    CATALOG_LANDINGS.map((landing, index) => [
      landingAliases[index],
      landingCountFilters(landing, options)
    ])
  )
});
