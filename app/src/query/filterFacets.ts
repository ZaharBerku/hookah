import { gql } from "@apollo/client";

export const PRODUCT_FACETS_QUERY = gql`
  query GetProductFacets(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput!
    $groups: [ProductFacetGroupInput!]!
  ) {
    productFacets(locale: $locale, filters: $filters, groups: $groups) {
      total
      groups {
        field
        counts {
          value
          count
        }
      }
    }
  }
`;
