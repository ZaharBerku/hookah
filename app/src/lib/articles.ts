import {
  GET_ARTICLES_QUERY,
  GET_ARTICLE_BY_SLUG_QUERY,
  GET_ARTICLE_SITEMAP_QUERY
} from "@/query/article";
import { type DocumentNode, print } from "graphql";

import { markDegradedRender } from "@/lib/degradedRender";
import { cachedCatalog, fetchCatalogData, getCachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { isArticleSlug } from "@/utils/seo/articleRoute";
import type {
  Article,
  ArticleCard,
  ArticleCategory,
  ArticleLocale,
  ArticleProduct,
  ArticleSitemapRow
} from "@/utils/types/query/article";

const PAGE_SIZE = 250;
const PAGE_TIMEOUT_MS = 10_000;

export type ArticleListOptions = { category?: ArticleCategory; limit?: number };

type ArticlePage<T> = {
  data: { attributes: T }[];
  meta: { pagination: { pageCount: number; total: number } };
};

const fetchList = async <T>(
  query: DocumentNode,
  variables: Record<string, unknown>,
  limit: number,
  signal?: AbortSignal
): Promise<T[]> => {
  const pageSize = Math.min(PAGE_SIZE, limit);
  const rows: T[] = [];
  let pagination: ArticlePage<T>["meta"]["pagination"] | undefined;

  for (let page = 1; ; page++) {
    const response = fetchCatalogData(
      query,
      { ...variables, page, pageSize },
      signal
    );
    const { articles } = (await (signal
      ? response
      : withTimeout(
          response,
          PAGE_TIMEOUT_MS,
          `Strapi did not answer article list page ${page}`
        ))) as { articles: ArticlePage<T> };
    const current = articles.meta.pagination;
    if (
      !Number.isSafeInteger(current.total) ||
      current.total < 0 ||
      !Number.isSafeInteger(current.pageCount) ||
      current.pageCount < 0
    ) {
      throw new Error("Invalid article pagination");
    }
    if (
      pagination &&
      (pagination.total !== current.total ||
        pagination.pageCount !== current.pageCount)
    ) {
      throw new Error("The article list changed while it was being read");
    }
    pagination = current;
    rows.push(...articles.data.map(({ attributes }) => attributes));
    if (rows.length >= limit || page >= current.pageCount) {
      const result = rows.slice(0, limit);
      if (result.length !== Math.min(limit, current.total)) {
        throw new Error("Strapi returned an incomplete article list");
      }
      return result;
    }
  }
};

const list = <T>(
  query: DocumentNode,
  variables: Record<string, unknown>,
  limit = Infinity
) =>
  limit <= 0
    ? Promise.resolve<T[]>([])
    : cachedCatalog(
        [print(query), JSON.stringify(variables), String(limit)],
        () => fetchList<T>(query, variables, limit)
      );

export const fetchArticleSitemap = (
  locale: ArticleLocale,
  signal: AbortSignal
) =>
  fetchList<ArticleSitemapRow>(
    GET_ARTICLE_SITEMAP_QUERY,
    { locale },
    Infinity,
    signal
  );

const safeList = async <T>(load: () => Promise<T[]>): Promise<T[]> => {
  try {
    return await load();
  } catch (error) {
    console.error("Failed to load articles from Strapi", error);
    markDegradedRender();
    return [];
  }
};

export const listArticles = (
  locale: ArticleLocale,
  { category, limit }: ArticleListOptions = {}
): Promise<ArticleCard[]> =>
  list<ArticleCard>(
    GET_ARTICLES_QUERY,
    { locale, ...(category && { filters: { category: { eq: category } } }) },
    limit
  );

export const listArticlesSafe = (
  locale: ArticleLocale,
  options?: ArticleListOptions
): Promise<ArticleCard[]> => safeList(() => listArticles(locale, options));

export const listArticleSitemap = (
  locale: ArticleLocale
): Promise<ArticleSitemapRow[]> =>
  list<ArticleSitemapRow>(GET_ARTICLE_SITEMAP_QUERY, { locale });

export const listArticleSitemapSafe = (
  locale: ArticleLocale
): Promise<ArticleSitemapRow[]> => safeList(() => listArticleSitemap(locale));

export const filterArticleProducts = (
  products: ArticleProduct[]
): ArticleProduct[] =>
  products.filter(({ attributes }) => {
    const category = attributes.category?.data?.attributes?.name;
    return (
      category === "hookah" || category === "coal" || category === "accessory"
    );
  });

export const getArticle = async (
  locale: ArticleLocale,
  slug: string
): Promise<Article | null> => {
  if (!isArticleSlug(slug)) return null;
  if (!(await listArticleSitemap(locale)).some((row) => row.slug === slug)) {
    return null;
  }
  const { data } = await getCachedQuery({
    params: { locale },
    query: GET_ARTICLE_BY_SLUG_QUERY,
    variables: { slug }
  });
  const article: Article | undefined = data.articles.data[0]?.attributes;
  if (!article) return null;

  return {
    ...article,
    products: { data: filterArticleProducts(article.products.data) }
  };
};

export type OtherLocaleArticle =
  | { kind: "translation"; slug: string }
  | { kind: "untranslated" }
  | { kind: "missing" };

// For a slug already missing in `locale`: it may be the other locale's slug.
export const findArticleInOtherLocale = async (
  locale: ArticleLocale,
  slug: string
): Promise<OtherLocaleArticle> => {
  if (!isArticleSlug(slug)) return { kind: "missing" };
  const other = (await listArticleSitemap(locale === "uk" ? "ru" : "uk")).find(
    (row) => row.slug === slug
  );
  if (!other) return { kind: "missing" };
  const sibling = other.localizations.find(
    (localization) => localization.locale === locale
  )?.slug;
  return sibling && isArticleSlug(sibling) && sibling !== slug
    ? { kind: "translation", slug: sibling }
    : { kind: "untranslated" };
};

export const findArticleRedirect = async (
  locale: ArticleLocale,
  slug: string
): Promise<string | null> => {
  if (!isArticleSlug(slug)) return null;
  if ((await listArticleSitemap(locale)).some((row) => row.slug === slug)) {
    return null;
  }
  const other = await findArticleInOtherLocale(locale, slug);
  if (other.kind === "translation") return `/${locale}/blog/${other.slug}`;
  if (other.kind === "untranslated") return `/${locale}/blog`;
  return null;
};

export const pickRelated = (
  articles: ArticleCard[],
  current: Pick<ArticleCard, "slug" | "category">,
  limit = 3
): ArticleCard[] =>
  articles
    .filter(
      ({ slug, category }) =>
        slug !== current.slug && category === current.category
    )
    .sort(
      (a, b) =>
        b.publishedOn.localeCompare(a.publishedOn) ||
        a.slug.localeCompare(b.slug)
    )
    .slice(0, limit);
