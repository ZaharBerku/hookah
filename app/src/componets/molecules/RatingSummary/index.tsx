"use client";

import { StarIcon, formatRating } from "@/componets/atoms/Stars";
import { useTranslations } from "next-intl";
import { FC } from "react";

import { type ProductReviews, hasRating } from "@/utils/catalog/reviews";
import { jumpSmoothly } from "@/utils/smoothJump";

interface RatingSummaryProps {
  reviews?: ProductReviews | null;
}

const RatingSummary: FC<RatingSummaryProps> = ({ reviews }) => {
  const t = useTranslations("Reviews");
  if (!hasRating(reviews)) return null;
  return (
    <>
      <span aria-hidden="true" className="text-sm text-secondary">
        ·
      </span>
      <a
        href="#reviews"
        onClick={jumpSmoothly}
        className="inline-flex items-center gap-1 rounded text-sm text-secondary-base no-underline transition-colors md:hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text"
      >
        <StarIcon size={16} className="shrink-0 text-primary" />
        <span className="sr-only">{t("rating")} </span>
        <span className="font-bold text-black">
          {formatRating(reviews.average)}
        </span>
        <span>({t("count", { count: reviews.total })})</span>
      </a>
    </>
  );
};

export { RatingSummary };
