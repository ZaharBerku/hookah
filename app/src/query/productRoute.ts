import { gql } from "@apollo/client";

export const GET_PRODUCT_ROUTE_QUERY = gql`
  query GetProductRoute($locale: I18NLocaleCode!, $compositeId: String!) {
    productRoute(locale: $locale, compositeId: $compositeId) {
      exact {
        compositeId
        number
        path
      }
      byNumber {
        compositeId
        number
        path
      }
    }
  }
`;
