import { TextLinks } from "@/componets/atoms/TextLinks";
import {
  ArticleCard,
  articleCardPriority
} from "@/componets/molecules/ArticleCard";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { getTranslations } from "next-intl/server";

import { listArticles } from "@/lib/articles";
import type { Locale } from "@/utils/helpers/requireLocale";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

const otherLocale = (locale: Locale): Locale => (locale === "uk" ? "ru" : "uk");

export async function getBlogPageMetadata(locale: Locale) {
  const [t, articles, otherArticles] = await Promise.all([
    getTranslations({ locale, namespace: "Blog" }),
    listArticles(locale),
    listArticles(otherLocale(locale))
  ]);
  const title = t("metaTitle");
  const description = t("metaDescription");
  const { canonical, languages } = buildAlternates(locale, "blog");
  const filled = articles.length
    ? [locale, ...(otherArticles.length ? [otherLocale(locale)] : [])]
    : [];

  return {
    title,
    description,
    alternates: filled.length
      ? {
          canonical,
          languages: {
            ...Object.fromEntries(
              filled.map((language) => [language, languages[language]])
            ),
            "x-default": filled.includes("uk") ? languages.uk : canonical
          }
        }
      : { canonical },
    ...(!articles.length && { robots: { index: false, follow: true } }),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website" as const,
      url: canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}

export async function BlogPage({ locale }: { locale: Locale }) {
  const [t, articles] = await Promise.all([
    getTranslations({ locale, namespace: "Blog" }),
    listArticles(locale)
  ]);

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "blog", name: t("title") }
        ])}
      />
      <div className="space-y-8">
        <div className="max-w-3xl space-y-3">
          <h1 className="text-3xl font-bold">{t("title")}</h1>
          <p className="text-base leading-relaxed">
            <TextLinks
              text={t("intro")}
              locale={locale}
              className="text-primary-text underline"
            />
          </p>
        </div>
        {articles.length ? (
          <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
            {articles.map((article, index) => (
              <li key={article.slug}>
                <ArticleCard
                  locale={locale}
                  article={article}
                  priority={articleCardPriority(index)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-base text-muted">{t("empty")}</p>
        )}
      </div>
    </>
  );
}
