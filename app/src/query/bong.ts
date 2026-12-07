import { gql } from "@apollo/client";
import type { DocumentNode } from "graphql";

import { BONG_TYPES, LANDINGS } from "@/utils/catalog/bong";
import { buildListFilters } from "@/utils/catalog/filters";

const typeAliases = BONG_TYPES.map((_, index) => `t${index}`);
const landingAliases = LANDINGS.map((_, index) => `l${index}`);
const aliases = [...typeAliases, ...landingAliases];

export const BONG_TOTALS_QUERY: DocumentNode = gql`
  query BongTotals(
    $locale: I18NLocaleCode!
    ${aliases.map((alias) => `$${alias}: ProductFiltersInput`).join("\n")}
  ) {
    ${aliases
      .map(
        (alias) => `${alias}: products_connection(
          locale: $locale
          filters: $${alias}
          pagination: { limit: 1 }
        ) {
          meta {
            pagination {
              total
            }
          }
        }`
      )
      .join("\n")}
  }
`;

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
