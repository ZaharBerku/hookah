import type { MetadataRoute } from "next";

import { fetchArticleSitemap } from "@/lib/articles";
import type {
  ArticleLocale,
  ArticleSitemapRow
} from "@/utils/types/query/article";

import { baseUrl } from "./alternates";
import { articleAlternates } from "./articleAlternates";

const LOCALES = ["uk", "ru"] as const;

export type ArticleSitemapEntry = MetadataRoute.Sitemap[number] & {
  alternates: {
    languages: Partial<Record<ArticleLocale, string>> & { "x-default": string };
  };
};

export const buildArticleSitemap = (
  articles: Record<ArticleLocale, ArticleSitemapRow[]>
): ArticleSitemapEntry[] => {
  const blogLanguages: Partial<Record<ArticleLocale, string>> = {};
  for (const locale of LOCALES) {
    if (articles[locale].length) {
      blogLanguages[locale] = `${baseUrl()}/${locale}/blog`;
    }
  }
  return LOCALES.flatMap((locale): ArticleSitemapEntry[] => {
    const blogUrl = blogLanguages[locale];
    if (!blogUrl) return [];

    return [
      {
        url: blogUrl,
        priority: 0.6,
        changeFrequency: "weekly",
        alternates: {
          languages: {
            ...blogLanguages,
            "x-default": blogLanguages.uk ?? blogUrl
          }
        }
      },
      ...articles[locale].map(({ slug, updatedAt, localizations }) => {
        const { canonical, languages } = articleAlternates(
          locale,
          slug,
          localizations
        );
        return {
          url: canonical,
          lastModified: updatedAt,
          priority: 0.6,
          alternates: { languages }
        };
      })
    ];
  });
};

export const loadArticleSitemap = async (
  signal: AbortSignal
): Promise<ArticleSitemapEntry[]> => {
  const [uk, ru] = await Promise.all(
    LOCALES.map((locale) => fetchArticleSitemap(locale, signal))
  );
  return buildArticleSitemap({ uk, ru });
};
