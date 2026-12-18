import { gql } from "@apollo/client";

export const GET_PRODUCT_REVIEWS_QUERY = gql`
  query GetProductReviews($odId: Int!, $start: Int!, $limit: Int!) {
    productReviews(odId: $odId, start: $start, limit: $limit) {
      total
      average
      reviews {
        id
        rating
        text
        firstName
        lastName
        createdAt
      }
    }
  }
`;
