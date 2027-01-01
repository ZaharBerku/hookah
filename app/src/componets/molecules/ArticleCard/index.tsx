import { PreloadCmsImage } from "@/componets/atoms/PreloadCmsImage";
import { hasGuideContent } from "@/guides/locales";
import clsx from "clsx";

import { cmsImageSources } from "@/utils/helpers/cmsImage";
import { formatArticleDate } from "@/utils/helpers/formatArticleDate";
import { IMAGE_SIZES } from "@/utils/imageSizes";
import Link from "@/utils/navigation/link";
import type {
  ArticleCard as ArticleCardData,
  ArticleLocale
} from "@/utils/types/query/article";

interface ArticleCardProps {
  locale: ArticleLocale;
  article: ArticleCardData;
  guideLabel: string;
  heading?: "h2" | "h3";
  priority?: ArticleCardPriority;
}

type ArticleCardPriority = "high" | "eager";

const CARD_SIZES = IMAGE_SIZES.articleCard;

/** The first row (up to three cards) loads eagerly; the first card, the likely LCP, also first in line. */
export const articleCardPriority = (
  index: number
): ArticleCardPriority | undefined =>
  index === 0 ? "high" : index < 3 ? "eager" : undefined;

export function ArticleCard({
  locale,
  article,
  guideLabel,
  heading: Heading = "h2",
  priority
}: ArticleCardProps) {
  const coverImage = article.cover?.data?.attributes;
  const cover = coverImage ? cmsImageSources(coverImage) : null;
  const high = priority === "high";
  const isGuide = hasGuideContent(article.guide, locale);

  return (
    <article className={clsx("flex flex-col gap-3", isGuide && "relative")}>
      {cover && high && <PreloadCmsImage sources={cover} sizes={CARD_SIZES} />}
      <Link
        href={`/${locale}/blog/${article.slug}`}
        className="group flex flex-col gap-3"
      >
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-light">
          {cover && (
            <picture>
              {cover.sources.map(({ type, srcSet }) => (
                <source
                  key={type}
                  type={type}
                  srcSet={srcSet}
                  sizes={CARD_SIZES}
                />
              ))}
              <img
                src={cover.src}
                srcSet={cover.srcSet}
                alt={article.title}
                aria-hidden="true"
                loading={priority ? undefined : "lazy"}
                fetchPriority={high ? "high" : undefined}
                decoding="async"
                sizes={CARD_SIZES}
                className="absolute inset-0 h-full w-full object-cover"
              />
            </picture>
          )}
        </div>
        <Heading className="text-lg font-bold text-black group-hover:text-primary-text">
          {article.title}
        </Heading>
      </Link>
      {isGuide && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-white px-2 py-1 text-xs font-medium text-label shadow-sm ring-1 ring-light-dark-accent">
          {guideLabel}
        </span>
      )}
      {article.excerpt && (
        <p className="text-sm text-black text-opacity-70">{article.excerpt}</p>
      )}
      <time dateTime={article.publishedOn} className="text-sm text-muted">
        {formatArticleDate(locale, article.publishedOn)}
      </time>
    </article>
  );
}
