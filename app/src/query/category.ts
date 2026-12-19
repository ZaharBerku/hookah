import { gql } from "@apollo/client";

export const GET_CATEGORY_LOGOS_QUERY = gql`
  query GetCategoryLogos {
    categories: categories_connection(pagination: { limit: 50 }) {
      data {
        attributes {
          name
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
