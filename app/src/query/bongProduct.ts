import { gql } from "@apollo/client";

export const GET_BONG_BY_PRODUCT_OD_ID_QUERY = gql`
  query GetBongByProductOdId($locale: I18NLocaleCode!, $productOdId: Int!) {
    products: products_connection(
      locale: $locale
      filters: {
        productOdId: { eq: $productOdId }
        category: { name: { eq: "bong" } }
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
          type {
            data {
              attributes {
                slugType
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
                          width
                          size
                          mime
                          formats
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
