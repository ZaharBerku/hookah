import { gql } from "@apollo/client";
import type { DocumentNode } from "graphql";

import { PRODUCT_CARD_FRAGMENT } from "./fragments";

const SELECTION_LIMIT = 24;

const selectionQuery = (name: string, picked: boolean, fill: boolean) => gql`
  ${PRODUCT_CARD_FRAGMENT}
  query ${name}(
    $locale: I18NLocaleCode!
    ${picked ? "$picked: ProductFiltersInput" : ""}
    ${fill ? "$fill: ProductFiltersInput\n$sort: [String]" : ""}
  ) {
    ${
      picked
        ? `picked: products_connection(
            locale: $locale
            filters: $picked
            pagination: { limit: ${SELECTION_LIMIT} }
          ) {
            data {
              ...ProductCard
            }
          }`
        : ""
    }
    ${
      fill
        ? `fill: products_connection(
            locale: $locale
            filters: $fill
            sort: $sort
            pagination: { limit: ${SELECTION_LIMIT} }
          ) {
            data {
              ...ProductCard
            }
          }`
        : ""
    }
  }
`;

// Server-only reads of a city landing's selection; the browser never sends them.
export const GET_LANDING_PICKS_QUERY: DocumentNode = selectionQuery(
  "GetLandingPicks",
  true,
  false
);
export const GET_LANDING_FILL_QUERY: DocumentNode = selectionQuery(
  "GetLandingFill",
  false,
  true
);
export const GET_LANDING_SELECTION_QUERY: DocumentNode = selectionQuery(
  "GetLandingSelection",
  true,
  true
);
