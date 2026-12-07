import { gql } from "@apollo/client";

import { BRAND_ATTRIBUTES_FRAGMENT } from "./fragments";

export const GET_POPULATED_SUBTYPES_QUERY = gql`
  query GetPopulatedSubtypes($type: String!, $locale: I18NLocaleCode!) {
    subtypes: subtypes_connection(
      locale: $locale
      filters: {
        type: { slugType: { eq: $type } }
        products: {
          publishedAt: { notNull: true }
          category: { name: { eq: "accessory" } }
          type: { slugType: { eq: $type } }
        }
      }
      pagination: { limit: 20 }
    ) {
      data {
        id
        attributes {
          name
          slug
        }
      }
    }
  }
`;

export const GET_POPULATED_BRAND_SUBTYPES_QUERY = gql`
  query GetPopulatedBrandSubtypes(
    $type: String!
    $brand: String!
    $locale: I18NLocaleCode!
  ) {
    subtypes: subtypes_connection(
      locale: $locale
      filters: {
        type: { slugType: { eq: $type } }
        products: {
          publishedAt: { notNull: true }
          category: { name: { eq: "accessory" } }
          type: { slugType: { eq: $type } }
          brand: { slug: { eq: $brand } }
        }
      }
      pagination: { limit: 20 }
    ) {
      data {
        id
        attributes {
          name
          slug
        }
      }
    }
  }
`;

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
