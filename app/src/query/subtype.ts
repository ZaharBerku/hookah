import { gql } from "@apollo/client";

import { BRAND_ATTRIBUTES_FRAGMENT } from "./fragments";

export const GET_SUBTYPE_BRANDS_QUERY = gql`
  ${BRAND_ATTRIBUTES_FRAGMENT}
  query GetSubtypeBrands($locale: String!, $type: String!, $subtype: String!) {
    brands: brands_connection(
      filters: {
        products: {
          locale: { eq: $locale }
          publishedAt: { notNull: true }
          category: { name: { eq: "accessory" } }
          type: { slugType: { eq: $type } }
          subtype: { slug: { eq: $subtype } }
        }
      }
      pagination: { limit: 200 }
      sort: ["createdAt:asc", "slug:asc"]
    ) {
      data {
        ...BrandAttributes
      }
    }
  }
`;

export const GET_SUBTYPE_LOGOS_QUERY = gql`
  query GetSubtypeLogos($type: String!) {
    subtypes: subtypes_connection(
      filters: { type: { slugType: { eq: $type } } }
      pagination: { limit: 50 }
    ) {
      data {
        attributes {
          slug
          logo {
            data {
              attributes {
                url
                updatedAt
              }
            }
          }
        }
      }
    }
  }
`;
