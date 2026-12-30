import { ArticlePage } from "@/componets/pages/ArticlePage";
import { guideContent } from "@/guides/content";
import { guideSlugs, resolveGuideLinks } from "@/guides/links";
import { unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { getArticle, listArticles, pickRelated } from "@/lib/articles";
import { confirmCatalogRender } from "@/lib/catalogRead";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { type Locale, requireLocale } from "@/utils/helpers/requireLocale";
import { articleAlternates } from "@/utils/seo/articleAlternates";
import {
  articleFaqJsonLd,
  articleJsonLd,
  articleModifiedAt
} from "@/utils/seo/articleJsonLd";
import { JsonLd } from "@/utils/seo/jsonLd";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

type PageProps = { params: Promise<{ locale: string; slug: string }> };

async function resolveArticle(locale: Locale, slug: string) {
  return (await getArticle(locale, slug)) ?? notFound();
}

export default async function BlogArticle(props: PageProps) {
  const params = await props.params;
  const locale = requireLocale(params.locale);
  unstable_setRequestLocale(locale);
  const article = await resolveArticle(locale, params.slug);
  const articles = await listArticles(locale);
  await confirmCatalogRender();
  const content = guideContent(article.guide, locale);
  const guide = content
    ? {
        content,
        html: resolveGuideLinks(content.html, guideSlugs(articles), locale)
      }
    : undefined;

  return (
    <>
      <JsonLd data={articleJsonLd(locale, article)} />
      <JsonLd data={articleFaqJsonLd(content?.faq ?? article.faq, locale)} />
      <ArticlePage
        locale={locale}
        article={article}
        related={pickRelated(articles, article)}
        guide={guide}
      />
    </>
  );
}

export async function generateMetadata(props: PageProps) {
  const params = await props.params;
  const locale = requireLocale(params.locale);
  const article = await resolveArticle(locale, params.slug);
  const title = article.metaTitle ?? article.title;
  const description = article.metaDescription;
  const alternates = articleAlternates(
    locale,
    article.slug,
    article.localizations
  );
  const cover = article.cover?.data?.attributes;

  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: cover
        ? [
            {
              url: replaceS3WithCDN(cover.url),
              alt: article.title,
              ...(cover.width && { width: cover.width }),
              ...(cover.height && { height: cover.height })
            }
          ]
        : SITE_OPEN_GRAPH_IMAGES,
      type: "article" as const,
      publishedTime: article.publishedOn,
      modifiedTime: articleModifiedAt(article),
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
