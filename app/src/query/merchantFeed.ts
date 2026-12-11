import { gql } from "@apollo/client";

const MERCHANT_FEED_PAGE_SIZE = 250;

export const GET_MERCHANT_FEED_PRODUCTS_QUERY = gql`
  query GetMerchantFeedProducts($page: Int!, $types: [String]!) {
    products: products_connection(
      locale: "uk"
      filters: {
        category: { name: { eq: "accessory" } }
        type: { slugType: { in: $types } }
      }
      sort: "compositeId:asc"
      pagination: { page: $page, pageSize: ${MERCHANT_FEED_PAGE_SIZE} }
    ) {
      data {
        attributes {
          name
          compositeId
          price
          discount
          numberOf
          descriptionMarkdown
          descriptions
          previewImage {
            data {
              attributes {
                url
              }
            }
          }
          gallery: gallery_connection {
            data {
              attributes {
                url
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
