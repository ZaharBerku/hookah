"use client";

import { Stars, formatRating } from "@/componets/atoms/Stars";
import { WrapperInfoProduct } from "@/componets/organisms/WrapperInfoProduct";
import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";
import { useLazyQuery } from "@apollo/client";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { Dispatch, FC, useEffect, useRef, useState } from "react";

import {
  type ProductReview,
  type ProductReviews as ProductReviewsData,
  REVIEWS_PAGE_SIZE,
  hasRating
} from "@/utils/catalog/reviews";

import { ReviewItem } from "./ReviewItem";
import { ShowMoreReviews } from "./ShowMoreReviews";
import { appendPage, readReviewsPage } from "./paging";
import { whenNear } from "./whenNear";

const PLACEHOLDER_CLASS =
  "h-[49rem] rounded-lg border border-light-dark-secondary md:h-[36rem]";

const ReviewFormPlaceholder = () => (
  <div aria-hidden="true" className={PLACEHOLDER_CLASS} />
);

const ReviewForm = dynamic(
  () => import("./ReviewForm").then((module) => module.ReviewForm),
  { ssr: false, loading: ReviewFormPlaceholder }
);

const LazyReviewForm: FC<{
  odId: number;
  onSubmitted: Dispatch<ProductReview | undefined>;
}> = (props) => {
  const placeholder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = placeholder.current;
    return element ? whenNear(element, () => setNear(true)) : undefined;
  }, []);
  if (near) return <ReviewForm {...props} />;
  return (
    <div ref={placeholder} aria-hidden="true" className={PLACEHOLDER_CLASS} />
  );
};

interface ProductReviewsProps {
  odId: number;
  initial: ProductReviewsData;
}

const ProductReviews: FC<ProductReviewsProps> = ({ odId, initial }) => {
  const t = useTranslations("Reviews");
  const [data, setData] = useState<ProductReviewsData>(initial);
  const [loadFailed, setLoadFailed] = useState(false);
  const [fetchPage, { loading }] = useLazyQuery(GET_PRODUCT_REVIEWS_QUERY, {
    fetchPolicy: "no-cache"
  });
  const shown = data.reviews.length;

  const loadMore = async () => {
    setLoadFailed(false);
    const page = readReviewsPage(
      await fetchPage({
        variables: { odId, start: shown, limit: REVIEWS_PAGE_SIZE }
      }).catch(() => null)
    );
    if (!page) {
      setLoadFailed(true);
      return;
    }
    setData((current) => appendPage(current, page));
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
              <ShowMoreReviews
                loading={loading}
                failed={loadFailed}
                onClick={loadMore}
              />
            )}
          </div>
        ) : (
          <p className="text-sm text-secondary-base">{t("empty")}</p>
        )}
        <LazyReviewForm odId={odId} onSubmitted={handleSubmitted} />
      </div>
    </WrapperInfoProduct>
  );
};

export { ProductReviews };
