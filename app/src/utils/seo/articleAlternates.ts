import type {
  ArticleLocale,
  ArticleSibling
} from "@/utils/types/query/article";

import { baseUrl } from "./alternates";

export const articleAlternates = (
  locale: ArticleLocale,
  slug: string,
  siblings: readonly ArticleSibling[]
) => {
  const url = (language: ArticleLocale, articleSlug: string) =>
    `${baseUrl()}/${language}/blog/${articleSlug}`;
  const canonical = url(locale, slug);
  const languages: Partial<Record<ArticleLocale, string>> = {
    [locale]: canonical
  };

  for (const sibling of siblings) {
    if (
      sibling.locale !== locale &&
      (sibling.locale === "uk" || sibling.locale === "ru")
    ) {
      languages[sibling.locale] = url(sibling.locale, sibling.slug);
    }
  }

  return {
    canonical,
    languages: { ...languages, "x-default": languages.uk ?? canonical }
  };
};
