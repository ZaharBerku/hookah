import { guideMeta } from "@/guides/meta";
import {
  GET_ARTICLES_QUERY,
  GET_ARTICLE_BY_SLUG_QUERY,
  GET_ARTICLE_SITEMAP_QUERY
} from "@/query/article";
import { type DocumentNode, print } from "graphql";

import {
  FIXED_LIST_PAGE_TAGS,
  addPageTags,
  markCatalogDegraded,
  shownProductPageTags
} from "@/lib/catalogRead";
import { cachedCatalog, fetchCatalogData, getCachedQuery } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";
import { isArticleSlug } from "@/utils/seo/articleRoute";
import {
  ARTICLE_TOPICS,
  type ArticleTopic,
  LAST_RESORT_TOPICS,
  NEAREST_TOPICS,
  articleTopic
} from "@/utils/seo/articleSeeAlso";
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

export type ArticleListOptions = {
  category?: ArticleCategory;
  slugs?: readonly string[];
  limit?: number;
};

type ArticlePage<T> = {
  data: { attributes: T }[];
  meta: { pagination: { pageCount: number; total: number } };
};

const fetchList = async <T>(
  query: DocumentNode,
  variables: Record<string, unknown>,
  limit: number,
  signal?: AbortSignal,
  pageTimeoutMs?: number
): Promise<T[]> => {
  const pageSize = Math.min(PAGE_SIZE, limit);
  const rows: T[] = [];
  let pagination: ArticlePage<T>["meta"]["pagination"] | undefined;

  for (let page = 1; ; page++) {
    const read = (pageSignal?: AbortSignal) =>
      fetchCatalogData(query, { ...variables, page, pageSize }, pageSignal);
    const { articles } = (await (pageTimeoutMs === undefined
      ? read(signal)
      : withReadDeadline(
          read,
          pageTimeoutMs,
          `Strapi did not answer article list page ${page}`,
          signal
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
  limit = Infinity,
  parent?: AbortSignal
) =>
  limit <= 0
    ? Promise.resolve<T[]>([])
    : cachedCatalog(
        [print(query), JSON.stringify(variables), String(limit)],
        (signal) =>
          fetchList<T>(query, variables, limit, signal, PAGE_TIMEOUT_MS),
        { scopes: [], signal: parent }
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
    markCatalogDegraded();
    return [];
  }
};

export const listArticles = (
  locale: ArticleLocale,
  { category, slugs, limit }: ArticleListOptions = {}
): Promise<ArticleCard[]> =>
  list<ArticleCard>(
    GET_ARTICLES_QUERY,
    {
      locale,
      ...((category || slugs) && {
        filters: {
          ...(category && { category: { eq: category } }),
          ...(slugs && { slug: { in: slugs } })
        }
      })
    },
    limit
  );

export const listArticlesSafe = (
  locale: ArticleLocale,
  options?: ArticleListOptions
): Promise<ArticleCard[]> => safeList(() => listArticles(locale, options));

export const listArticleSitemap = (
  locale: ArticleLocale,
  signal?: AbortSignal
): Promise<ArticleSitemapRow[]> =>
  list<ArticleSitemapRow>(
    GET_ARTICLE_SITEMAP_QUERY,
    { locale },
    Infinity,
    signal
  );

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
    variables: { slug },
    pageTags: FIXED_LIST_PAGE_TAGS
  });
  const article: Article | undefined = data.articles.data[0]?.attributes;
  if (!article) return null;

  const products = filterArticleProducts(article.products.data);
  addPageTags(
    shownProductPageTags(
      products.flatMap(({ attributes }) => attributes.compositeId ?? [])
    )
  );
  return { ...article, products: { data: products } };
};

export type OtherLocaleArticle =
  | { kind: "translation"; slug: string }
  | { kind: "untranslated" }
  | { kind: "missing" };

// For a slug already missing in `locale`: it may be the other locale's slug.
export const findArticleInOtherLocale = async (
  locale: ArticleLocale,
  slug: string,
  signal?: AbortSignal
): Promise<OtherLocaleArticle> => {
  if (!isArticleSlug(slug)) return { kind: "missing" };
  const other = (
    await listArticleSitemap(locale === "uk" ? "ru" : "uk", signal)
  ).find((row) => row.slug === slug);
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
  slug: string,
  signal?: AbortSignal
): Promise<string | null> => {
  if (!isArticleSlug(slug)) return null;
  if (
    (await listArticleSitemap(locale, signal)).some((row) => row.slug === slug)
  ) {
    return null;
  }
  const other = await findArticleInOtherLocale(locale, slug, signal);
  if (other.kind === "translation") return `/${locale}/blog/${other.slug}`;
  if (other.kind === "untranslated") return `/${locale}/blog`;
  return null;
};

const newestFirst = (a: ArticleCard, b: ArticleCard) =>
  b.publishedOn.localeCompare(a.publishedOn) || a.slug.localeCompare(b.slug);

const slugTopic = (slug: string): ArticleTopic | undefined =>
  Object.hasOwn(ARTICLE_TOPICS, slug) ? ARTICLE_TOPICS[slug] : undefined;

const cardTopic = ({
  slug,
  category,
  guide
}: Pick<ArticleCard, "slug" | "category" | "guide">) =>
  guideMeta(guide)?.topic ?? articleTopic(slug, category);

export const pickRelated = (
  articles: ArticleCard[],
  current: Pick<ArticleCard, "slug" | "category" | "guide">,
  limit = 3
): ArticleCard[] => {
  const others = articles.filter(({ slug }) => slug !== current.slug);
  const topic = guideMeta(current.guide)?.topic ?? slugTopic(current.slug);
  if (!topic) {
    return others
      .filter(({ category }) => category === current.category)
      .sort(newestFirst)
      .slice(0, limit);
  }
  const ofTopic = (rows: ArticleCard[], wanted: ArticleTopic) =>
    rows.filter((row) => cardTopic(row) === wanted).sort(newestFirst);
  const own = ofTopic(others, topic);
  if (own.length >= 2) {
    const ring = ofTopic(articles, topic);
    const at = ring.findIndex(({ slug }) => slug === current.slug);
    const next = at < 0 ? own : [...ring.slice(at + 1), ...ring.slice(0, at)];
    return next.slice(0, limit).sort(newestFirst);
  }
  const fill = [
    ...NEAREST_TOPICS[topic],
    ...(own.length ? [] : LAST_RESORT_TOPICS[topic])
  ];
  const borrowed = fill.flatMap((wanted) => ofTopic(others, wanted));
  return [...own, ...borrowed].slice(0, limit);
};
