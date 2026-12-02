import { gql } from "@apollo/client";

export const GET_FILTER_QUERY = gql`
  query GetFilterQuery(
    $locale: I18NLocaleCode!
    $page: String!
    $brandFilters: BrandFiltersInput
  ) {
    filters: filters_connection(
      locale: $locale
      filters: { page: { eq: $page } }
    ) {
      data {
        attributes {
          filter
        }
      }
    }
    brands: brands_connection(
      filters: $brandFilters
      pagination: { limit: 200 }
      sort: ["name:asc"]
    ) {
      data {
        attributes {
          name
          slug
        }
      }
    }
  }
`;
