import { ArticleCard } from "@/componets/molecules/ArticleCard";
import { PageBreadcrumbs } from "@/componets/molecules/PageBreadcrumbs";
import { ProductList } from "@/componets/organisms/ProductList";
import { getTranslations } from "next-intl/server";
import Image from "next/image";
import Link from "next/link";

import { formatArticleDate } from "@/utils/helpers/formatArticleDate";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { articleMarkdownToHtml } from "@/utils/markdown";
import { articleBrandLinks } from "@/utils/seo/articleBrandLinks";
import type {
  Article,
  ArticleCard as ArticleCardData,
  ArticleLocale
} from "@/utils/types/query/article";

interface ArticlePageProps {
  locale: ArticleLocale;
  article: Article;
  related: ArticleCardData[];
}

export async function ArticlePage({
  locale,
  article,
  related
}: ArticlePageProps) {
  const [t, breadcrumb, a11y] = await Promise.all([
    getTranslations({ locale, namespace: "Blog" }),
    getTranslations({ locale, namespace: "Breadcrumb" }),
    getTranslations({ locale, namespace: "A11y" })
  ]);
  const cover = article.cover?.data?.attributes;
  const brands = articleBrandLinks(
    locale,
    article.category,
    article.brands.data.map(({ attributes }) => attributes)
  );
  const products = article.products.data;

  return (
    <>
      <PageBreadcrumbs
        label={a11y("breadcrumb")}
        items={[
          { name: breadcrumb("home"), path: `/${locale}` },
          { name: t("title"), path: `/${locale}/blog` },
          { name: article.title, path: `/${locale}/blog/${article.slug}` }
        ]}
      />
      <article data-blog-article className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-3">
          <h1 className="text-3xl font-bold">{article.title}</h1>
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
        {cover && (
          <Image
            src={replaceS3WithCDN(cover.url)}
            alt={article.title}
            width={cover.width || 1200}
            height={cover.height || 675}
            sizes="(min-width: 768px) 768px, 100vw"
            priority
            className="h-auto w-full rounded-lg"
          />
        )}
        <div
          className="markdown article"
          dangerouslySetInnerHTML={{
            __html: articleMarkdownToHtml(article.body)
          }}
        />
      </article>
      {products.length > 0 && (
        <section className="mt-16 space-y-6">
          <h2 className="text-xl font-bold">{t("products")}</h2>
          <ProductList data={products} prioritizeImages={false} />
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
      {article.faq.length > 0 && (
        <section className="mx-auto mt-16 max-w-3xl space-y-6">
          <h2 className="text-xl font-bold">{t("faq")}</h2>
          <div className="grid gap-6">
            {article.faq.map(({ question, answer }) => (
              <div key={question} className="space-y-2">
                <h3 className="text-base font-bold text-black">{question}</h3>
                <p className="text-sm text-black text-opacity-70">{answer}</p>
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
                <ArticleCard locale={locale} article={card} heading="h3" />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
