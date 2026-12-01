import { gql } from "@apollo/client";

export const GET_TYPES_BY_CATEGORY_QUERY = gql`
  query GetTypes($category: String!, $locale: I18NLocaleCode!) {
    types: types_connection(
      locale: $locale
      filters: { categories: { name: { eq: $category } } }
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
              }
            }
          }
        }
      }
    }
  }
`;
