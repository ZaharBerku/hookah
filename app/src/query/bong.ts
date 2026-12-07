import type { DocumentNode } from "graphql";

import { BONG_TYPES, LANDINGS } from "@/utils/catalog/bong";
import { buildListFilters } from "@/utils/catalog/filters";

import { totalsQuery } from "./totals";

const typeAliases = BONG_TYPES.map((_, index) => `t${index}`);
const landingAliases = LANDINGS.map((_, index) => `l${index}`);
const aliases = [...typeAliases, ...landingAliases];

export const BONG_TOTALS_QUERY: DocumentNode = totalsQuery(
  "BongTotals",
  aliases
);

export const bongTotalsVariables = (
  locale: "uk" | "ru"
): Record<string, unknown> => ({
  locale,
  ...Object.fromEntries(
    BONG_TYPES.map((type, index) => [
      typeAliases[index],
      buildListFilters({ category: "bong", type })
    ])
  ),
  ...Object.fromEntries(
    LANDINGS.map(({ type, filter }, index) => [
      landingAliases[index],
      buildListFilters({ category: "bong", type, landing: filter })
    ])
  )
});
