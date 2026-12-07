import { gql } from "@apollo/client";
import type { DocumentNode } from "graphql";

// One products_connection count per alias, each filtered by its own variable.
export const totalsQuery = (
  name: string,
  aliases: string[]
): DocumentNode => gql`
  query ${name}(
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
