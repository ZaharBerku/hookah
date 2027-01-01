import { PreloadCmsImage } from "@/componets/atoms/PreloadCmsImage";
import { TextLinks } from "@/componets/atoms/TextLinks";
import { ArticleCard } from "@/componets/molecules/ArticleCard";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { GuideArticle } from "@/componets/organisms/GuideArticle";
import { ProductList } from "@/componets/organisms/ProductList";
import type { GuideContent } from "@/guides/content";
import { getTranslations } from "next-intl/server";

import { articleBrandHomes } from "@/lib/articleBrandHomes";
import {
  type ArticleFaqInline,
  parseArticleFaqAnswer
} from "@/utils/articleFaqText";
import { cmsImageSources } from "@/utils/helpers/cmsImage";
import { formatArticleDate } from "@/utils/helpers/formatArticleDate";
import { IMAGE_SIZES } from "@/utils/imageSizes";
import { articleMarkdownToHtml } from "@/utils/markdown";
import Link from "@/utils/navigation/link";
import { articleBrandLinks } from "@/utils/seo/articleBrandLinks";
import { articleSeeAlso } from "@/utils/seo/articleSeeAlso";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import type {
  Article,
  ArticleCard as ArticleCardData,
  ArticleLocale
} from "@/utils/types/query/article";

interface ArticlePageProps {
  locale: ArticleLocale;
  article: Article;
  related: ArticleCardData[];
  guide?: { content: GuideContent; html: string };
}

const COVER_SIZES = IMAGE_SIZES.articleCover;

const renderFaqInline = (part: ArticleFaqInline, index: number) =>
  part.kind === "link" ? (
    <Link
      key={index}
      href={part.href}
      className="text-primary-text underline hover:text-primary-hover"
    >
      {part.text}
    </Link>
  ) : (
    part.text
  );

export async function ArticlePage({
  locale,
  article,
  related,
  guide
}: ArticlePageProps) {
  const t = await getTranslations({ locale, namespace: "Blog" });
  const cover = article.cover?.data?.attributes;
  const coverSources = cover ? cmsImageSources(cover) : null;
  const brands = await articleBrandHomes(
    locale,
    articleBrandLinks(
      locale,
      article.category,
      article.brands.data.map(({ attributes }) => attributes)
    )
  );
  const products = article.products.data;
  const seeAlso =
    guide?.content.seeAlso ?? articleSeeAlso(article.slug, article.category);

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "blog", name: t("title") },
          { slug: article.slug, name: article.title }
        ])}
      />
      {guide ? (
        <GuideArticle content={guide.content} html={guide.html} />
      ) : (
        <article data-blog-article className="mx-auto max-w-3xl space-y-6">
          <header className="space-y-3">
            <h1 className="text-4xl font-bold">{article.title}</h1>
            <time dateTime={article.publishedOn} className="text-sm text-muted">
              {formatArticleDate(locale, article.publishedOn)}
            </time>
            {article.updatedAt.slice(0, 10) >
              article.publishedOn.slice(0, 10) && (
              <p className="text-sm text-muted">
                <time dateTime={article.updatedAt}>
                  {t("updated", {
                    date: formatArticleDate(locale, article.updatedAt)
                  })}
                </time>
              </p>
            )}
          </header>
          {coverSources && (
            <PreloadCmsImage sources={coverSources} sizes={COVER_SIZES} />
          )}
          {coverSources && (
            <picture>
              {coverSources.sources.map(({ type, srcSet }) => (
                <source
                  key={type}
                  type={type}
                  srcSet={srcSet}
                  sizes={COVER_SIZES}
                />
              ))}
              <img
                src={coverSources.src}
                srcSet={coverSources.srcSet}
                sizes={COVER_SIZES}
                alt={article.title}
                width={cover?.width || 1200}
                height={cover?.height || 675}
                fetchPriority="high"
                decoding="async"
                className="h-auto w-full rounded-lg"
              />
            </picture>
          )}
          <div
            className="markdown article"
            dangerouslySetInnerHTML={{
              __html: articleMarkdownToHtml(article.body)
            }}
          />
        </article>
      )}
      <section data-see-also className="mx-auto mt-16 max-w-3xl space-y-4">
        <h2 className="text-xl font-bold">{t("seeAlso.title")}</h2>
        <ul className="list-disc space-y-2 pl-6 leading-relaxed">
          {seeAlso.map((key) => (
            <li key={key}>
              <TextLinks
                text={t(`seeAlso.links.${key}`)}
                locale={locale}
                className="text-primary-text underline hover:text-primary-hover"
              />
            </li>
          ))}
        </ul>
      </section>
      {products.length > 0 && (
        <section className="mt-16 space-y-6">
          <h2 className="text-xl font-bold">{t("products")}</h2>
          <ProductList
            data={products}
            prioritizeImages={false}
            followListView={false}
          />
        </section>
      )}
      {brands.length > 0 && (
        <section className="mx-auto mt-16 max-w-3xl space-y-4">
          <h2 className="text-xl font-bold">{t("brands")}</h2>
          <ul className="flex flex-wrap gap-3">
            {brands.map(({ name, href }) => (
              <li key={href}>
                <Link
                  href={href}
                  className="text-primary-text underline hover:text-primary-hover"
                >
                  {name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!guide && article.faq.length > 0 && (
        <section className="mx-auto mt-16 max-w-3xl space-y-6">
          <h2 className="text-xl font-bold">{t("faq")}</h2>
          <div className="grid gap-6">
            {article.faq.map(({ question, answer }) => (
              <div key={question} className="space-y-2">
                <h3 className="text-base font-bold text-black">{question}</h3>
                {parseArticleFaqAnswer(answer, locale).map(
                  (paragraph, index) => (
                    <p
                      key={index}
                      className="text-sm text-black text-opacity-70"
                    >
                      {paragraph.map((part, partIndex) =>
                        part.kind === "strong" ? (
                          <strong key={partIndex}>
                            {part.parts.map(renderFaqInline)}
                          </strong>
                        ) : (
                          renderFaqInline(part, partIndex)
                        )
                      )}
                    </p>
                  )
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {related.length > 0 && (
        <section className="mt-16 space-y-6">
          <h2 className="text-xl font-bold">{t("related")}</h2>
          <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((card) => (
              <li key={card.slug}>
                <ArticleCard
                  locale={locale}
                  article={card}
                  guideLabel={t("guideBadge")}
                  heading="h3"
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
