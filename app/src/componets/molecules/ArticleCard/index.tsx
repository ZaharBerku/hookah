import Image from "next/image";

import { formatArticleDate } from "@/utils/helpers/formatArticleDate";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import Link from "@/utils/navigation/link";
import type {
  ArticleCard as ArticleCardData,
  ArticleLocale
} from "@/utils/types/query/article";

interface ArticleCardProps {
  locale: ArticleLocale;
  article: ArticleCardData;
  heading?: "h2" | "h3";
}

export function ArticleCard({
  locale,
  article,
  heading: Heading = "h2"
}: ArticleCardProps) {
  const cover = article.cover?.data?.attributes.url;

  return (
    <article className="flex flex-col gap-3">
      <Link
        href={`/${locale}/blog/${article.slug}`}
        className="group flex flex-col gap-3"
      >
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-light">
          {cover && (
            <Image
              src={replaceS3WithCDN(cover)}
              alt={article.title}
              fill
              sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
              className="object-cover"
            />
          )}
        </div>
        <Heading className="text-lg font-bold text-black group-hover:text-primary-text">
          {article.title}
        </Heading>
      </Link>
      {article.excerpt && (
        <p className="text-sm text-black text-opacity-70">{article.excerpt}</p>
      )}
      <time dateTime={article.publishedOn} className="text-sm text-muted">
        {formatArticleDate(locale, article.publishedOn)}
      </time>
    </article>
  );
}
