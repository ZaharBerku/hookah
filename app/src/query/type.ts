import { gql } from "@apollo/client";

const typesByCategoryQuery = (productFilter = "") => gql`
  query GetTypes($category: String!, $locale: I18NLocaleCode!) {
    types: types_connection(
      locale: $locale
      filters: { categories: { name: { eq: $category } } ${productFilter} }
      pagination: { limit: 40 }
      sort: ["createdAt:asc", "slugType:asc"]
    ) {
      data {
        id
        attributes {
          name
          slugType
          logo {
            data {
              attributes {
                url
                updatedAt
              }
            }
          }
          categories: categories_connection {
            data {
              id
              attributes {
                name
              }
            }
          }
        }
      }
    }
  }
`;

export const GET_TYPES_BY_CATEGORY_QUERY = typesByCategoryQuery();

export const GET_POPULATED_TYPES_BY_CATEGORY_QUERY = typesByCategoryQuery(
  "products: { publishedAt: { notNull: true }, category: { name: { eq: $category } } }"
);

export const GET_TYPES_BY_SLUG_QUERY = gql`
  query GetTypes($slug: String!) {
    types: types_connection(filters: { slugType: { eq: $slug } }) {
      data {
        id
        attributes {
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
