import { gql } from "@apollo/client";

import { PRODUCT_ATTRIBUTES_FRAGMENT } from "./fragments";

export const GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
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
          productOdId
          subtype {
            data {
              attributes {
                slug
              }
            }
          }
          gallery: gallery_connection {
            data {
              attributes {
                url
                previewUrl
                alternativeText
                formats
                width
                height
                size
                mime
                name
              }
            }
          }
          product {
            ... on ComponentProductsPod {
              pod {
                data {
                  attributes {
                    batteryMah
                    powerW
                    cartridgeMl
                    resistanceOhm
                    supportedOhm
                    activation
                    screen
                    airflow
                    drawType
                    charging
                    series
                    compatibleSeries
                    kit
                  }
                }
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
                          url
                          previewUrl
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
        ...ProductAttributes
      }
    }
  }
`;

export const GET_POD_BY_PRODUCT_OD_ID_QUERY = gql`
  query GetPodByProductOdId($locale: I18NLocaleCode!, $productOdId: Int!) {
    products: products_connection(
      locale: $locale
      filters: {
        productOdId: { eq: $productOdId }
        category: { name: { eq: "pod" } }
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
