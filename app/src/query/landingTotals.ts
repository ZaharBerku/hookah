import type { DocumentNode } from "graphql";

import {
  CATALOG_LANDINGS,
  LANDING_SECTIONS,
  landingCountFilters
} from "@/utils/catalog/catalogLandings";
import { Category } from "@/utils/types/enum";

import { totalsQuery } from "./totals";

export type LandingTotalsGroup = "base" | "pod";

export const isPodLanding = ({
  section
}: (typeof CATALOG_LANDINGS)[number]): boolean =>
  LANDING_SECTIONS[section].category === Category.POD;

export const landingIndexes = (group: LandingTotalsGroup): number[] =>
  CATALOG_LANDINGS.flatMap((landing, index) =>
    isPodLanding(landing) === (group === "pod") ? [index] : []
  );

const aliasesOf = (group: LandingTotalsGroup) =>
  landingIndexes(group).map((index) => `l${index}`);

export const LANDING_TOTALS_QUERY: DocumentNode = totalsQuery(
  "CatalogLandingTotals",
  aliasesOf("base")
);

export const POD_LANDING_TOTALS_QUERY: DocumentNode = totalsQuery(
  "PodLandingTotals",
  aliasesOf("pod")
);

export const landingTotalsVariables = (
  locale: "uk" | "ru",
  options?: { picksOnly?: boolean; group?: LandingTotalsGroup }
): Record<string, unknown> => ({
  locale,
  ...Object.fromEntries(
    CATALOG_LANDINGS.flatMap((landing, index) =>
      options?.group && isPodLanding(landing) !== (options.group === "pod")
        ? []
        : [[`l${index}`, landingCountFilters(landing, options)]]
    )
  )
});
