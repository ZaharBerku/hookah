import { gql } from "@apollo/client";
import type { DocumentNode } from "graphql";

import { buildListFilters } from "@/utils/catalog/filters";
import { HOOKAH_LANDINGS } from "@/utils/catalog/hookahLandings";

import {
  PRODUCT_ATTRIBUTES_FRAGMENT,
  HOOKAH_PRODUCT_FRAGMENT
} from "./fragments";
import { totalsQuery } from "./totals";

export const GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
  ${HOOKAH_PRODUCT_FRAGMENT}
  query GetProductByCompositeId(
    $locale: I18NLocaleCode!
    $compositeId: String!
  ) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { eq: $compositeId } }
    ) {
      data {
        ...ProductAttributes
        attributes {
          descriptions
          details
          gallery: gallery_connection {
            data {
              attributes {
                url
                previewUrl
                formats
                alternativeText
              }
            }
          }
          productOdId
          product {
            ...HookahProduct
          }
          additionalInfo {
            ... on ComponentAdditionalColor {
              colors: colors_connection {
                data {
                  attributes {
                    name
                    imageColor {
                      data {
                        attributes {
                          url
                          previewUrl
                          formats
                          alternativeText
                        }
                      }
                    }
                    color
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

export const GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY = gql`
  query GetHookahsByProductOdId($locale: I18NLocaleCode!, $productOdId: Int!) {
    products: products_connection(
      locale: $locale
      filters: {
        productOdId: { eq: $productOdId }
        category: { name: { eq: "hookah" } }
      }
      sort: ["createdAt:asc", "compositeId:asc"]
    ) {
      data {
        attributes {
          compositeId
          category {
            data {
              id
              attributes {
                name
              }
            }
          }
          brand {
            data {
              attributes {
                name
                slug
              }
            }
          }
          additionalInfo {
            ... on ComponentAdditionalColor {
              colors: colors_connection {
                data {
                  attributes {
                    name
                    imageColor {
                      data {
                        attributes {
                          previewUrl
                          url
                          alternativeText
                        }
                      }
                    }
                    color
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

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
