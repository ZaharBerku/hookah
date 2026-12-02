import { ArticlePage } from "@/componets/pages/ArticlePage";
import { unstable_setRequestLocale } from "next-intl/server";
import { notFound, permanentRedirect, redirect } from "next/navigation";

import {
  findArticleInOtherLocale,
  getArticle,
  listArticles,
  pickRelated
} from "@/lib/articles";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { type Locale, requireLocale } from "@/utils/helpers/requireLocale";
import { articleAlternates } from "@/utils/seo/articleAlternates";
import { articleFaqJsonLd, articleJsonLd } from "@/utils/seo/articleJsonLd";
import { JsonLd } from "@/utils/seo/jsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

type PageProps = { params: { locale: string; slug: string } };

async function resolveArticle(locale: Locale, slug: string) {
  const article = await getArticle(locale, slug);
  if (article) return article;
  const other = await findArticleInOtherLocale(locale, slug);
  if (other.kind === "translation") {
    permanentRedirect(`/${locale}/blog/${other.slug}`);
  }
  if (other.kind === "untranslated") redirect(`/${locale}/blog`);
  notFound();
}

export default async function BlogArticle({ params }: PageProps) {
  const locale = requireLocale(params.locale);
  unstable_setRequestLocale(locale);
  const [article, articles] = await Promise.all([
    resolveArticle(locale, params.slug),
    listArticles(locale)
  ]);

  return (
    <>
      <JsonLd data={articleJsonLd(locale, article)} />
      <JsonLd data={articleFaqJsonLd(article.faq)} />
      <ArticlePage
        locale={locale}
        article={article}
        related={pickRelated(articles, article)}
      />
    </>
  );
}

export async function generateMetadata({ params }: PageProps) {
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
      siteName: "Hookah Store",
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
      modifiedTime: article.updatedAt,
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
