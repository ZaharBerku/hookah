import { Stars } from "@/componets/atoms/Stars";
import { useTranslations } from "next-intl";
import { FC } from "react";

import type { ProductReview } from "@/utils/catalog/reviews";

let kyivDate: Intl.DateTimeFormat | null | undefined;

const kyivFormat = (time: Date) => {
  if (kyivDate === undefined) {
    try {
      // The pre-2022 zone name: engines with old time zone data reject "Europe/Kyiv".
      kyivDate = new Intl.DateTimeFormat("uk-UA", {
        timeZone: "Europe/Kiev",
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
      });
    } catch {
      kyivDate = null;
    }
  }
  try {
    return kyivDate?.format(time) ?? null;
  } catch {
    return null;
  }
};

const formatDate = (iso: string) => {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return null;
  const formatted = kyivFormat(time);
  if (formatted) return formatted;
  const [year, month, day] = time.toISOString().slice(0, 10).split("-");
  return `${day}.${month}.${year}`;
};

const collapseBlankLines = (text: string) =>
  text.replace(/(?:\r?\n[^\S\r\n]*){3,}/g, "\n\n");

interface ReviewItemProps {
  review: ProductReview;
}

const ReviewItem: FC<ReviewItemProps> = ({ review }) => {
  const t = useTranslations("Reviews");
  const date = formatDate(review.createdAt);
  return (
    <article className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 max-w-full break-words text-sm font-bold text-primary-content">
          {review.firstName} {review.lastName}
        </span>
        <Stars value={review.rating} size={14} />
        <span className="sr-only">
          {t("rating")}: {review.rating} / 5
        </span>
        {date && (
          <time
            dateTime={review.createdAt}
            className="ml-auto text-xs text-muted"
          >
            {date}
          </time>
        )}
      </div>
      {review.text && (
        <p className="whitespace-pre-line break-words text-sm leading-6 text-primary-content">
          {collapseBlankLines(review.text)}
        </p>
      )}
    </article>
  );
};

export { ReviewItem };
