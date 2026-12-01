import { gql } from "@apollo/client";

import {
  PRODUCT_ATTRIBUTES_FRAGMENT,
  TOBACCO_PRODUCT_FRAGMENT
} from "./fragments";

export const GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
  ${TOBACCO_PRODUCT_FRAGMENT}
  query GetProductByCompositeId(
    $locale: I18NLocaleCode!
    $compositeId: String!
  ) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { eq: $compositeId } }
    ) {
      data {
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
          product {
            ...TobaccoProduct
          }
        }
        ...ProductAttributes
      }
    }
  }
`;
