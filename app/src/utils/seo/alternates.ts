import { encodePathSegments } from "./productPath";

const DEFAULT_BASE_URL = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"] as const;
const DEFAULT_LOCALE = "uk";

type Locale = (typeof LOCALES)[number];

export const baseUrl = () =>
  (process.env.NEXT_PUBLIC_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");

const localeUrl = (locale: Locale, path: string, page: number) =>
  `${baseUrl()}/${locale}${path ? `/${path}` : ""}${
    page > 1 ? `?page=${page}` : ""
  }`;

export const buildAlternates = (
  locale: string,
  path: string | readonly string[],
  page = 1
) => {
  const current = LOCALES.includes(locale as Locale)
    ? (locale as Locale)
    : DEFAULT_LOCALE;
  const cleanPath =
    typeof path === "string"
      ? path.replace(/^\/+|\/+$/g, "")
      : encodePathSegments(path);
  return {
    canonical: localeUrl(current, cleanPath, page),
    languages: {
      uk: localeUrl("uk", cleanPath, page),
      ru: localeUrl("ru", cleanPath, page),
      "x-default": localeUrl(DEFAULT_LOCALE, cleanPath, page)
    }
  };
};
