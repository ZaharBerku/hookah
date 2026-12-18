"use client";

import { Button } from "@/componets/atoms/Button";
import { Stars, formatRating } from "@/componets/atoms/Stars";
import { WrapperInfoProduct } from "@/componets/organisms/WrapperInfoProduct";
import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";
import { useLazyQuery } from "@apollo/client";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { FC, useState } from "react";

import {
  type ProductReview,
  type ProductReviews as ProductReviewsData,
  REVIEWS_PAGE_SIZE,
  hasRating
} from "@/utils/catalog/reviews";

import { ReviewItem } from "./ReviewItem";

const ReviewFormPlaceholder = () => (
  <div
    aria-hidden="true"
    className="h-[49rem] rounded-lg border border-light-dark-secondary md:h-[36rem]"
  />
);

const ReviewForm = dynamic(
  () => import("./ReviewForm").then((module) => module.ReviewForm),
  { ssr: false, loading: ReviewFormPlaceholder }
);

interface ProductReviewsProps {
  odId: number;
  initial: ProductReviewsData;
}

const appendNew = (list: ProductReview[], page: ProductReview[]) => {
  const seen = new Set(list.map(({ id }) => id));
  return [...list, ...page.filter(({ id }) => !seen.has(id))];
};

const ProductReviews: FC<ProductReviewsProps> = ({ odId, initial }) => {
  const t = useTranslations("Reviews");
  const [data, setData] = useState<ProductReviewsData>(initial);
  const [fetchPage, { loading }] = useLazyQuery(GET_PRODUCT_REVIEWS_QUERY, {
    fetchPolicy: "no-cache"
  });
  const shown = data.reviews.length;

  const loadMore = async () => {
    const result = await fetchPage({
      variables: { odId, start: shown, limit: REVIEWS_PAGE_SIZE }
    }).catch(() => null);
    const page: ProductReviewsData | undefined = result?.data?.productReviews;
    if (!page || !Array.isArray(page.reviews)) return;
    setData((current) => {
      const reviews = appendNew(current.reviews, page.reviews);
      const grew = reviews.length > current.reviews.length;
      return {
        total: grew ? Math.max(page.total, reviews.length) : reviews.length,
        average: page.average ?? current.average,
        reviews
      };
    });
  };

  const handleSubmitted = (review?: ProductReview) => {
    if (!review) return;
    setData((current) => {
      if (current.reviews.some(({ id }) => id === review.id)) return current;
      const total = current.total + 1;
      const sum = (current.average ?? 0) * current.total + review.rating;
      return {
        total,
        average: sum / total,
        reviews: [review, ...current.reviews]
      };
    });
  };

  const summary = hasRating(data) ? (
    <span className="flex items-center gap-2 text-sm text-secondary-base">
      <Stars value={data.average} size={18} />
      <span>
        <span className="sr-only">{t("rating")} </span>
        <span className="font-bold text-black">
          {formatRating(data.average)}
        </span>
        {" · "}
        {t("count", { count: data.total })}
      </span>
    </span>
  ) : undefined;

  return (
    <WrapperInfoProduct id="reviews" label={t("title")} aside={summary}>
      <div className="flex flex-col gap-8 select-text">
        {shown > 0 ? (
          <div className="flex flex-col gap-4">
            <ul className="flex flex-col">
              {data.reviews.map((review) => (
                <li
                  key={review.id}
                  className="border-t border-light-dark-secondary py-4 first:border-t-0 first:pt-0"
                >
                  <ReviewItem review={review} />
                </li>
              ))}
            </ul>
            {shown < data.total && (
              <Button
                type="button"
                color="second"
                onClick={loadMore}
                disabled={loading}
                aria-busy={loading}
                className="px-6 transition-transform duration-150 active:scale-[0.97] self-center"
              >
                {t("more")}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-secondary-base">{t("empty")}</p>
        )}
        <ReviewForm odId={odId} onSubmitted={handleSubmitted} />
      </div>
    </WrapperInfoProduct>
  );
};

export { ProductReviews };
