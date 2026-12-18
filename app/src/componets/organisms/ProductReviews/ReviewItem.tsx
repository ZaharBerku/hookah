import { Stars } from "@/componets/atoms/Stars";
import { useTranslations } from "next-intl";
import { FC } from "react";

import type { ProductReview } from "@/utils/catalog/reviews";

const kyivDate = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv",
  day: "2-digit",
  month: "2-digit",
  year: "numeric"
});

const formatDate = (iso: string) => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? null : kyivDate.format(time);
};

interface ReviewItemProps {
  review: ProductReview;
}

const ReviewItem: FC<ReviewItemProps> = ({ review }) => {
  const t = useTranslations("Reviews");
  const date = formatDate(review.createdAt);
  return (
    <article className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-bold text-primary-content">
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
          {review.text}
        </p>
      )}
    </article>
  );
};

export { ReviewItem };
