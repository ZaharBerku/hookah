import { ArticleCard } from "@/componets/molecules/ArticleCard";
import { getTranslations } from "next-intl/server";

import { listArticlesSafe } from "@/lib/articles";
import type {
  ArticleCategory,
  ArticleLocale
} from "@/utils/types/query/article";

type SectionArticlesProps = { locale: ArticleLocale } & (
  | { category: Extract<ArticleCategory, "hookah" | "coal" | "accessory"> }
  | { slugs: readonly string[] }
);

export async function SectionArticles({
  locale,
  ...selection
}: SectionArticlesProps) {
  const articles = await listArticlesSafe(locale, { ...selection, limit: 3 });
  if (!articles.length) return null;

  const t = await getTranslations({ locale, namespace: "Blog" });
  return (
    <section className="mt-16 space-y-6">
      <h2 className="text-xl font-bold">{t("usefulArticles")}</h2>
      <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
        {articles.map((article) => (
          <li key={article.slug}>
            <ArticleCard
              locale={locale}
              article={article}
              guideLabel={t("guideBadge")}
              heading="h3"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
