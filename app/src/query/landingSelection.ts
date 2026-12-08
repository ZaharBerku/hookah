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

export const CANDIDATE_LIMIT = 250;

// Read in both locales so a product shows only where it exists in both.
export const GET_LANDING_CANDIDATES_QUERY: DocumentNode = gql`
  query GetLandingCandidates(
    $primary: I18NLocaleCode!
    $secondary: I18NLocaleCode!
    $candidates: ProductFiltersInput!
  ) {
    primary: products_connection(
      locale: $primary
      filters: $candidates
      sort: ["likes:desc", "odId:desc"]
      pagination: { limit: ${CANDIDATE_LIMIT} }
    ) {
      data {
        attributes {
          odId
          productOdId
          name
          price
          discount
          likes
          brand {
            data {
              attributes {
                slug
              }
            }
          }
        }
      }
    }
    secondary: products_connection(
      locale: $secondary
      filters: $candidates
      sort: ["likes:desc", "odId:desc"]
      pagination: { limit: ${CANDIDATE_LIMIT} }
    ) {
      data {
        attributes {
          odId
        }
      }
    }
  }
`;

export const landingCandidatesVariables = (candidates: unknown) => ({
  primary: "uk",
  secondary: "ru",
  candidates
});
