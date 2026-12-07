import { gql } from "@apollo/client";

export const PRODUCT_ROUTE_LIMIT = 250;

export const GET_PRODUCT_ROUTE_CANDIDATES_QUERY = gql`
  query GetProductRouteCandidates(
    $number: Int!
    $limit: Int!
    $before: String
    $bounds: Boolean!
  ) {
    candidates: products_connection(
      locale: "uk"
      filters: {
        odId: { eq: $number }
        compositeId: { notNull: true, ne: "", lt: $before }
      }
      sort: ["compositeId:desc", "id:desc"]
      pagination: { limit: $limit }
    ) {
      data {
        attributes {
          compositeId
        }
      }
    }
    lowest: products_connection(
      locale: "uk"
      filters: {
        odId: { eq: $number }
        compositeId: { notNull: true, ne: "", lt: $before }
      }
      sort: ["compositeId:asc", "id:asc"]
      pagination: { limit: 1 }
    ) @include(if: $bounds) {
      data {
        attributes {
          compositeId
        }
      }
    }
  }
`;

export const GET_PUBLISHED_PRODUCT_ROUTE_KEYS_QUERY = gql`
  query GetPublishedProductRouteKeys($first: String!, $last: String!) {
    published: products_connection(
      locale: "ru"
      filters: { compositeId: { gte: $first, lte: $last } }
      sort: ["compositeId:desc", "id:desc"]
      pagination: { limit: ${PRODUCT_ROUTE_LIMIT} }
    ) {
      data { attributes { compositeId } }
    }
  }
`;

export const GET_PRODUCT_ROUTE_QUERY = gql`
  query GetProductRoute(
    $ids: [String!]!
    $limit: Int!
    $translated: Boolean!
    $withPath: Boolean!
  ) {
    paths: products_connection(
      locale: "uk"
      filters: {
        compositeId: { in: $ids }
        brand: {
          slug: { notNull: true, ne: "" }
          publishedAt: { notNull: true }
        }
        or: [
          {
            category: {
              name: { in: ["hookah", "tobacco"] }
              publishedAt: { notNull: true }
            }
          }
          {
            category: {
              name: { in: ["accessory", "coal", "bong"] }
              publishedAt: { notNull: true }
            }
            type: {
              slugType: { notNull: true, ne: "" }
              publishedAt: { notNull: true }
            }
          }
        ]
      }
      sort: ["compositeId:desc", "id:desc"]
      pagination: { limit: $limit }
    ) {
      data {
        attributes {
          compositeId
          odId
          category @include(if: $withPath) {
            data {
              attributes {
                name
              }
            }
          }
          type @include(if: $withPath) {
            data {
              attributes {
                slugType
              }
            }
          }
          brand @include(if: $withPath) {
            data {
              attributes {
                slug
              }
            }
          }
        }
      }
    }
    published: products_connection(
      locale: "ru"
      filters: { compositeId: { in: $ids } }
      sort: "compositeId:desc"
      pagination: { limit: $limit }
    ) @include(if: $translated) {
      data {
        attributes {
          compositeId
        }
      }
    }
  }
`;
