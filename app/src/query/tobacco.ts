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
                width
                height
                size
                mime
                name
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

export const GET_TOBACCO_BRAND_VARIANTS_QUERY = gql`
  query GetTobaccoBrandVariants(
    $locale: I18NLocaleCode!
    $brand: String!
    $page: Int!
  ) {
    products: products_connection(
      locale: $locale
      filters: {
        brand: { slug: { eq: $brand } }
        category: { name: { eq: "tobacco" } }
      }
      sort: ["createdAt:asc", "compositeId:asc"]
      pagination: { page: $page, pageSize: 250 }
    ) {
      data {
        attributes {
          compositeId
          numberOf
          category {
            data {
              attributes {
                name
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
          product {
            ... on ComponentProductsTobacco {
              weight {
                data {
                  attributes {
                    size
                  }
                }
              }
              tobacco {
                data {
                  documentId
                }
              }
            }
          }
        }
      }
      meta {
        pagination {
          pageCount
          total
        }
      }
    }
  }
`;
