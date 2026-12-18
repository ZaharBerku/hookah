import { gql } from "@apollo/client";

export const PRODUCT_ATTRIBUTES_FRAGMENT = gql`
  fragment ProductAttributes on Product {
    id
    attributes {
      likes
      ratingAverage
      ratingCount
      name
      numberOf
      price
      odId
      slug
      compositeId
      discount
      descriptionMarkdown
      createdAt
      brand {
        data {
          attributes {
            name
            slug
          }
        }
      }
      previewImage {
        data {
          attributes {
            url
            alternativeText
            formats
            width
            height
            size
            mime
          }
        }
      }
      category {
        data {
          id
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
    }
  }
`;

export const PRODUCT_CARD_FRAGMENT = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
  fragment ProductCard on Product {
    ...ProductAttributes
    attributes {
      product {
        ... on ComponentProductsTobacco {
          weight {
            data {
              attributes {
                size
              }
            }
          }
        }
      }
      currentProduct {
        pod {
          data {
            attributes {
              batteryMah
              powerW
              cartridgeMl
              resistanceOhm
            }
          }
        }
      }
    }
  }
`;

export const BRAND_ATTRIBUTES_FRAGMENT = gql`
  fragment BrandAttributes on Brand {
    id
    attributes {
      name
      slug
      categories: categories_connection {
        data {
          id
          attributes {
            name
          }
        }
      }
      logo {
        data {
          attributes {
            url
          }
        }
      }
    }
  }
`;

export const TOBACCO_PRODUCT_FRAGMENT = gql`
  fragment TobaccoProduct on ComponentProductsTobacco {
    tobacco {
      data {
        id
        attributes {
          tasteChart
          tastes: tastes_connection {
            data {
              attributes {
                name
              }
            }
          }
          weights: weights_connection {
            data {
              attributes {
                size
              }
            }
          }
        }
      }
    }
  }
`;

export const HOOKAH_PRODUCT_FRAGMENT = gql`
  fragment HookahProduct on ComponentProductsHookah {
    hookah {
      data {
        id
        attributes {
          diffuser
          name
          diameterOfInner
          backlighting
          height
          connectionType
          material
        }
      }
    }
  }
`;
