import { TextLinks } from "@/componets/atoms/TextLinks";
import {
  ArticleCard,
  articleCardPriority
} from "@/componets/molecules/ArticleCard";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { hasGuideContent } from "@/guides/locales";
import { getTranslations } from "next-intl/server";

import { listArticles } from "@/lib/articles";
import type { Locale } from "@/utils/helpers/requireLocale";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import type { ArticleCard as ArticleCardData } from "@/utils/types/query/article";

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
  const guides = articles.filter(({ guide }) => hasGuideContent(guide, locale));
  const others = articles.filter(
    ({ guide }) => !hasGuideContent(guide, locale)
  );

  const renderGrid = (
    cards: ArticleCardData[],
    heading: "h2" | "h3",
    offset = 0
  ) => (
    <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
      {cards.map((article, index) => (
        <li key={article.slug}>
          <ArticleCard
            locale={locale}
            article={article}
            guideLabel={t("guideBadge")}
            heading={heading}
            priority={articleCardPriority(offset + index)}
          />
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "blog", name: t("title") }
        ])}
      />
      <div className="space-y-8">
        <div className="max-w-3xl space-y-3">
          <h1 className="text-4xl font-bold">{t("title")}</h1>
          <p className="text-base leading-relaxed">
            <TextLinks
              text={t("intro")}
              locale={locale}
              className="text-primary-text underline"
            />
          </p>
        </div>
        {!articles.length && (
          <p className="text-base text-muted">{t("empty")}</p>
        )}
        {guides.length > 0 ? (
          <div className="space-y-16">
            <section className="space-y-6">
              <h2 className="text-xl font-bold">{t("guides")}</h2>
              {renderGrid(guides, "h3")}
            </section>
            {others.length > 0 && (
              <section className="space-y-6">
                <h2 className="text-xl font-bold">{t("articles")}</h2>
                {renderGrid(others, "h3", guides.length)}
              </section>
            )}
          </div>
        ) : (
          others.length > 0 && renderGrid(others, "h2")
        )}
      </div>
    </>
  );
}
