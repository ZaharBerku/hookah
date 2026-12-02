import type { ArticleLocale } from "@/utils/types/query/article";

export const formatArticleDate = (locale: ArticleLocale, date: string) =>
  new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "ru-UA", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(date));
