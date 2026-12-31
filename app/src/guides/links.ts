import { isArticleSlug } from "@/utils/seo/articleRoute";
import type { ArticleCard, ArticleLocale } from "@/utils/types/query/article";

const SIBLING_LINK =
  /( ?)<a class="related" href="guide:([a-z]+)">([^<]*)<\/a>/g;

export const guideSlugs = (
  articles: readonly Pick<ArticleCard, "slug" | "guide">[]
): Map<string, string> => {
  const slugs = new Map<string, string>();
  for (const { slug, guide } of articles) {
    if (guide && !slugs.has(guide)) slugs.set(guide, slug);
  }
  return slugs;
};

export const resolveGuideLinks = (
  html: string,
  slugs: ReadonlyMap<string, string>,
  locale: ArticleLocale
): string =>
  html.replace(
    SIBLING_LINK,
    (_link, space: string, guide: string, text: string) => {
      const slug = slugs.get(guide);
      return slug !== undefined && isArticleSlug(slug)
        ? `${space}<a class="related" href="/${locale}/blog/${slug}">${text}</a>`
        : "";
    }
  );
