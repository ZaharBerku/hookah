import { gql } from "@apollo/client";

export const PRODUCT_ROUTE_LIMIT = 50;

export const GET_PRODUCT_ROUTE_QUERY = gql`
  query GetProductRoute(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput!
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      sort: "compositeId:asc"
      pagination: { page: 1, pageSize: ${PRODUCT_ROUTE_LIMIT} }
    ) {
      data {
        attributes {
          compositeId
          odId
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
      meta {
        pagination {
          total
        }
      }
    }
  }
`;
