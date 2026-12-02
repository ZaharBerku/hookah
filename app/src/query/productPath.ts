import { gql } from "@apollo/client";

export const GET_PRODUCT_PATH_QUERY = gql`
  query GetProductPath(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput!
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      pagination: { limit: 1 }
    ) {
      data {
        attributes {
          compositeId
          category {
            data {
              attributes {
                name
              }
            }
          }
          type {
            data {
              attributes {
                slugType
              }
            }
          }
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
  }
`;
