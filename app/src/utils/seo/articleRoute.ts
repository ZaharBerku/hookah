const LOCALES = ["uk", "ru"];
const ARTICLE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 200;

export const ARTICLE_PATH_API = "/api/article-path";

export const isArticleSlug = (slug: string) =>
  slug.length <= MAX_SLUG_LENGTH && ARTICLE_SLUG.test(slug);

export const parseArticleUrl = (pathname: string) => {
  const [locale, section, slug, ...rest] = pathname.split("/").slice(1);
  if (!LOCALES.includes(locale) || section !== "blog" || rest.length) return;
  if (!slug || !isArticleSlug(slug)) return;
  return { locale, slug };
};

export const articlePathApiUrl = (locale: string, slug: string) =>
  `${ARTICLE_PATH_API}/${locale}/${slug}`;

const isArticleTarget = (path: string, locale: string) => {
  const [targetLocale, section, slug, ...rest] = path.split("/").slice(1);
  return (
    path.startsWith("/") &&
    targetLocale === locale &&
    section === "blog" &&
    !rest.length &&
    (slug === undefined || isArticleSlug(slug))
  );
};

export const articleRedirectPath = (
  requested: { locale: string; slug: string },
  target: unknown,
  search = ""
) => {
  if (typeof target !== "string") return;
  if (!isArticleTarget(target, requested.locale)) return;
  if (target === `/${requested.locale}/blog/${requested.slug}`) return;
  return target + search;
};
