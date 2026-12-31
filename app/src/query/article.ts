import { gql } from "@apollo/client";

import { PRODUCT_ATTRIBUTES_FRAGMENT } from "./fragments";

export const GET_ARTICLES_QUERY = gql`
  query GetArticles(
    $locale: I18NLocaleCode!
    $filters: ArticleFiltersInput
    $page: Int!
    $pageSize: Int!
  ) {
    articles: articles_connection(
      locale: $locale
      filters: $filters
      pagination: { page: $page, pageSize: $pageSize }
      sort: ["publishedOn:desc", "slug:asc"]
    ) {
      data {
        attributes {
          slug
          title
          excerpt
          cover {
            data {
              attributes {
                url
                alternativeText
                width
                height
                size
                formats
                mime
              }
            }
          }
          category
          publishedOn
          updatedAt
          guide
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

export const GET_ARTICLE_BY_SLUG_QUERY = gql`
  ${PRODUCT_ATTRIBUTES_FRAGMENT}
  query GetArticleBySlug($locale: I18NLocaleCode!, $slug: String!) {
    articles: articles_connection(
      locale: $locale
      filters: { slug: { eq: $slug } }
      pagination: { limit: 1 }
    ) {
      data {
        attributes {
          slug
          title
          metaTitle
          metaDescription
          excerpt
          body
          cover {
            data {
              attributes {
                url
                alternativeText
                width
                height
                size
                formats
                mime
              }
            }
          }
          category
          publishedOn
          updatedAt
          guide
          brands: brands_connection(pagination: { limit: 250 }) {
            data {
              attributes {
                name
                slug
                categories: categories_connection(pagination: { limit: 250 }) {
                  data {
                    attributes {
                      name
                    }
                  }
                }
                types: types_connection(pagination: { limit: 250 }) {
                  data {
                    attributes {
                      slugType
                      categories: categories_connection(
                        pagination: { limit: 250 }
                      ) {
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
            }
          }
          products: products_connection(pagination: { limit: 250 }) {
            data {
              ...ProductAttributes
            }
          }
          faq {
            question
            answer
          }
          localizations {
            locale
            slug
          }
        }
      }
    }
  }
`;

export const GET_ARTICLE_SITEMAP_QUERY = gql`
  query GetArticleSitemap(
    $locale: I18NLocaleCode!
    $page: Int!
    $pageSize: Int!
  ) {
    articles: articles_connection(
      locale: $locale
      pagination: { page: $page, pageSize: $pageSize }
      sort: ["slug:asc"]
    ) {
      data {
        attributes {
          slug
          publishedOn
          updatedAt
          localizations {
            locale
            slug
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
