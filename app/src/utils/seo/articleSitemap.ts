import type { MetadataRoute } from "next";

import { fetchArticleSitemap } from "@/lib/articles";
import type {
  ArticleLocale,
  ArticleSitemapRow
} from "@/utils/types/query/article";

import { baseUrl } from "./alternates";
import { articleAlternates } from "./articleAlternates";
import { articleModifiedAt } from "./articleJsonLd";

const LOCALES = ["uk", "ru"] as const;

export type ArticleSitemapEntry = MetadataRoute.Sitemap[number] & {
  alternates: {
    languages: Partial<Record<ArticleLocale, string>> & { "x-default": string };
  };
};

const lastModifiedOf = ({ publishedOn, updatedAt }: ArticleSitemapRow) =>
  publishedOn ? articleModifiedAt({ publishedOn, updatedAt }) : updatedAt;

const latest = (dates: string[], now: Date) =>
  dates.reduce<string | undefined>((max, date) => {
    const time = new Date(date).getTime();
    if (!(time <= now.getTime())) return max;
    return !max || time > new Date(max).getTime() ? date : max;
  }, undefined);

export const buildArticleSitemap = (
  articles: Record<ArticleLocale, ArticleSitemapRow[]>,
  now = new Date()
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
    const rows = articles[locale].map((row) => ({
      ...row,
      lastModified: lastModifiedOf(row)
    }));

    return [
      {
        url: blogUrl,
        lastModified: latest(
          rows.map(({ lastModified }) => lastModified),
          now
        ),
        priority: 0.6,
        changeFrequency: "weekly",
        alternates: {
          languages: {
            ...blogLanguages,
            "x-default": blogLanguages.uk ?? blogUrl
          }
        }
      },
      ...rows.map(({ slug, lastModified, localizations }) => {
        const { canonical, languages } = articleAlternates(
          locale,
          slug,
          localizations
        );
        return {
          url: canonical,
          lastModified,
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
