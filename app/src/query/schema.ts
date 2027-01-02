import { gql } from "@apollo/client";

import { MAX_ORDER_ITEMS } from "@/utils/helpers/stock";

import {
  PRODUCT_ATTRIBUTES_FRAGMENT,
  PRODUCT_CARD_FRAGMENT
} from "./fragments";

export const GET_TOP_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetTopProducts(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $page: Int
    $pageSize: Int!
  ) {
    products: products_connection(
      locale: $locale
      sort: ["likes:desc", "createdAt:desc"]
      pagination: { pageSize: $pageSize, page: $page }
      filters: $filters
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          pageCount
          total
          page
          pageSize
        }
      }
    }
  }
`;

export const GET_NEW_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetNewProducts(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $page: Int
    $pageSize: Int!
  ) {
    products: products_connection(
      locale: $locale
      sort: "createdAt:desc"
      pagination: { pageSize: $pageSize, page: $page }
      filters: $filters
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          pageCount
          total
          page
          pageSize
        }
      }
    }
  }
`;

export const GET_DISCOUNT_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetDiscountProducts(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $page: Int
    $pageSize: Int!
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      sort: ["discount:desc", "createdAt:desc"]
      pagination: { pageSize: $pageSize, page: $page }
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          pageCount
          total
          page
          pageSize
        }
      }
    }
  }
`;

export const GET_ALL_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetAllProducts(
    $locale: I18NLocaleCode!
    $limit: Int
    $discountLimit: Long
  ) {
    topProducts: products_connection(
      locale: $locale
      sort: ["likes:desc", "createdAt:desc"]
      pagination: { limit: $limit }
      filters: { numberOf: { gt: 0 }, category: { name: { notNull: true } } }
    ) {
      data {
        ...ProductCard
      }
    }
    newProducts: products_connection(
      locale: $locale
      sort: "createdAt:desc"
      pagination: { limit: $limit }
      filters: { numberOf: { gt: 0 }, category: { name: { notNull: true } } }
    ) {
      data {
        ...ProductCard
      }
    }
    discountProducts: products_connection(
      locale: $locale
      filters: {
        discount: { gt: $discountLimit }
        numberOf: { gt: 0 }
        category: { name: { notNull: true } }
      }
      sort: ["discount:desc", "createdAt:desc"]
      pagination: { limit: $limit }
    ) {
      data {
        ...ProductCard
      }
    }
  }
`;

export const GET_ALL_PRODUCTS_BY_NAME_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetAllProducts($locale: I18NLocaleCode!, $name: String!, $page: Int) {
    products: products_connection(
      locale: $locale
      pagination: { pageSize: 24, page: $page }
      filters: { name: { containsi: $name } }
      sort: ["numberOf:desc", "createdAt:desc"]
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          pageCount
          total
          page
          pageSize
        }
      }
    }
  }
`;

const SITEMAP_PAGE_SIZE = 250;

export const GET_SITEMAP_PRODUCTS_QUERY = gql`
  query GetSitemapProducts($page: Int!) {
    products: products_connection(
      locale: "uk"
      sort: "compositeId:asc"
      pagination: { page: $page, pageSize: ${SITEMAP_PAGE_SIZE} }
    ) {
      data {
        attributes {
          compositeId
          odId
          updatedAt
          category {
            data {
              attributes {
                name
                updatedAt
              }
            }
          }
          type {
            data {
              attributes {
                slugType
                updatedAt
              }
            }
          }
          brand {
            data {
              attributes {
                slug
                updatedAt
              }
            }
          }
          subtype {
            data {
              attributes {
                slug
                updatedAt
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

export const GET_SITEMAP_TRANSLATIONS_QUERY = gql`
  query GetSitemapTranslations($page: Int!) {
    products: products_connection(
      locale: "ru"
      sort: "compositeId:asc"
      pagination: { page: $page, pageSize: ${SITEMAP_PAGE_SIZE} }
    ) {
      data {
        attributes {
          compositeId
          updatedAt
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

export const SEARCH_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query SearchProductsQuery(
    $locale: I18NLocaleCode!
    $name: String!
    $limit: Int
  ) {
    products: products_connection(
      locale: $locale
      filters: { name: { containsi: $name } }
      pagination: { limit: $limit }
      sort: ["name:asc"]
    ) {
      data {
        ...ProductCard
      }
    }
  }
`;

export const GET_PRODUCTS_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetProductsQuery(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $page: Int
    $pageSize: Int!
    $sort: [String] = ["numberOf:desc", "createdAt:desc"]
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      pagination: { pageSize: $pageSize, page: $page }
      sort: $sort
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          pageCount
          total
          page
          pageSize
        }
      }
    }
  }
`;

export const GET_PRODUCTS_RANGE_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetProductsRange(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $countFilters: ProductFiltersInput
    $start: Int
    $limit: Int
    $sort: [String] = ["numberOf:desc", "createdAt:desc"]
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      pagination: { start: $start, limit: $limit }
      sort: $sort
    ) {
      data {
        ...ProductCard
      }
      meta {
        pagination {
          total
        }
      }
    }
    counted: products_connection(
      locale: $locale
      filters: $countFilters
      pagination: { limit: 1 }
    ) {
      meta {
        pagination {
          total
        }
      }
    }
  }
`;

export const PRODUCTS_ORDER_LIMIT = 250;

export const GET_PRODUCTS_ORDER_QUERY = gql`
  query GetProductsOrder(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput
    $countFilters: ProductFiltersInput
    $start: Int
    $limit: Int
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      pagination: { start: $start, limit: $limit }
      sort: ["numberOf:desc", "createdAt:desc"]
    ) {
      data {
        attributes {
          compositeId
          brand {
            data {
              attributes {
                slug
              }
            }
          }
        }
      }
      meta {
        pagination {
          total
        }
      }
    }
    counted: products_connection(
      locale: $locale
      filters: $countFilters
      pagination: { limit: 1 }
    ) {
      meta {
        pagination {
          total
        }
      }
    }
  }
`;

export const CATEGORY_PRICE_PAGE_SIZE = 250;

const DISCOUNTED_PRICES = `
  discounted: products_connection(
    locale: "uk"
    filters: $discountedFilters
    sort: "compositeId:asc"
    pagination: { page: $page, pageSize: ${CATEGORY_PRICE_PAGE_SIZE} }
  ) {
    data {
      attributes {
        price
        discount
      }
    }
    meta {
      pagination {
        page
        total
      }
    }
  }
`;

export const GET_CATEGORY_MIN_PRICE_QUERY = gql`
  query GetCategoryMinPrice(
    $discountedFilters: ProductFiltersInput!
    $undiscountedFilters: ProductFiltersInput!
    $page: Int!
  ) {
    cheapest: products_connection(
      locale: "uk"
      filters: $undiscountedFilters
      sort: "price:asc"
      pagination: { limit: 1 }
    ) {
      data {
        attributes {
          price
        }
      }
    }
    priciest: products_connection(
      locale: "uk"
      filters: $undiscountedFilters
      sort: "price:desc"
      pagination: { limit: 1 }
    ) {
      data {
        attributes {
          price
        }
      }
    }
    ${DISCOUNTED_PRICES}
  }
`;

export const GET_CATEGORY_DISCOUNTED_PRICES_QUERY = gql`
  query GetCategoryDiscountedPrices(
    $discountedFilters: ProductFiltersInput!
    $page: Int!
  ) {
    ${DISCOUNTED_PRICES}
  }
`;

export const CHANGE_LIKES_MUTATION = gql`
  mutation ChangeProductLikes($odId: Int!, $delta: Int!) {
    changeProductLikesByOdId(odId: $odId, delta: $delta) {
      likes
    }
  }
`;

export const GET_PRODUCTS_BY_OD_ID_QUERY = gql`
  ${PRODUCT_CARD_FRAGMENT}
  query GetProductsByOdId(
    $locale: I18NLocaleCode!
    $odIds: [Int]!
    $limit: Int!
  ) {
    products: products_connection(
      locale: $locale
      filters: { odId: { in: $odIds } }
      pagination: { limit: $limit }
      sort: ["compositeId:asc"]
    ) {
      data {
        ...ProductCard
      }
    }
  }
`;

export const GET_PRODUCTS_BY_COMPOSITE_ID_QUERY = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
  query GetProductsByCompositeId(
    $locale: I18NLocaleCode!
    $compositeIds: [String]!
  ) {
    products: products_connection(
      locale: $locale
      filters: { compositeId: { in: $compositeIds } }
      pagination: { limit: ${MAX_ORDER_ITEMS} }
      sort: ["createdAt:asc", "compositeId:asc"]
    ) {
      data {
        ...ProductAttributes
      }
    }
  }
`;
