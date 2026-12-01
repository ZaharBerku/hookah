import { gql } from "@apollo/client";

export const CHECK_PROMOCODE = gql`
  query CheckPromocode($name: String!) {
    promocodes: promocodes_connection(filters: { name: { eq: $name } }) {
      data {
        id
        attributes {
          name
          discount
          dateStart
          dateEnd
          minAmount
          numberOfUses
          categories: categories_connection {
            data {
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
