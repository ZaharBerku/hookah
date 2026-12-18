"use client";

import { Button } from "@/componets/atoms/Button";
import { Stars, formatRating } from "@/componets/atoms/Stars";
import { WrapperInfoProduct } from "@/componets/organisms/WrapperInfoProduct";
import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";
import { useLazyQuery } from "@apollo/client";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import {
  Dispatch,
  FC,
  ReactNode,
  forwardRef,
  useEffect,
  useRef,
  useState
} from "react";

import {
  type ProductReview,
  type ProductReviews as ProductReviewsData,
  REVIEWS_PAGE_SIZE,
  hasRating
} from "@/utils/catalog/reviews";

import type { ReviewForm as ReviewFormComponent } from "./ReviewForm";
import { ReviewItem } from "./ReviewItem";
import { ShowMoreReviews } from "./ShowMoreReviews";
import { appendPage, readReviewsPage } from "./paging";
import { loadWhenWanted } from "./whenWanted";

type LoadedForm = { Form: typeof ReviewFormComponent; focus: boolean };

export const FormPlaceholder = forwardRef<HTMLDivElement, { failed?: boolean }>(
  ({ failed = false }, ref) => {
    const t = useTranslations("Reviews");
    // Keeps focus here until the form replaces it, so a fast Tab cannot pass the form.
    const waiting = failed
      ? {}
      : {
          tabIndex: 0,
          role: "group",
          "aria-label": t("formTitle"),
          "aria-busy": true
        };
    return (
      <div
        ref={ref}
        {...waiting}
        className={clsx(
          "h-[49rem] rounded-lg border border-light-dark-secondary md:h-[36rem]",
          "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text"
        )}
      />
    );
  }
);
FormPlaceholder.displayName = "FormPlaceholder";

const LazyReviewForm: FC<{
  odId: number;
  onSubmitted: Dispatch<ProductReview | undefined>;
}> = (props) => {
  const placeholder = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<LoadedForm | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = placeholder.current;
    if (!element) return;
    return loadWhenWanted(element, () => import("./ReviewForm"), {
      onLoaded: ({ ReviewForm }) =>
        setLoaded({
          Form: ReviewForm,
          focus: element.ownerDocument.activeElement === element
        }),
      onGaveUp: (error) => {
        console.error("Review form could not be loaded", error);
        setFailed(true);
      }
    });
  }, []);
  if (loaded) return <loaded.Form {...props} autoFocus={loaded.focus} />;
  return <FormPlaceholder ref={placeholder} failed={failed} />;
};

const REVIEW_FORM_ID = "review-form";

const ToReviewForm: FC = () => {
  const t = useTranslations("Reviews");
  return (
    <Button as="a" href={`#${REVIEW_FORM_ID}`} color="second" className="px-6">
      {t("formTitle")}
    </Button>
  );
};

interface ProductReviewsProps {
  odId: number;
  initial: ProductReviewsData;
  children: (parts: { list: ReactNode; form: ReactNode }) => ReactNode;
}

const ProductReviews: FC<ProductReviewsProps> = ({
  odId,
  initial,
  children
}) => {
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

  const list = (
    <WrapperInfoProduct id="reviews" label={t("title")} aside={summary}>
      <div className="flex flex-col gap-8 select-text">
        {shown > 0 ? (
          <>
            <ToReviewForm />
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
          </>
        ) : (
          <>
            <p className="text-sm text-secondary-base">{t("empty")}</p>
            <ToReviewForm />
          </>
        )}
      </div>
    </WrapperInfoProduct>
  );

  const form = (
    <section
      id={REVIEW_FORM_ID}
      className="w-full scroll-mt-[5.5rem] py-2 select-text md:py-10"
    >
      <LazyReviewForm odId={odId} onSubmitted={handleSubmitted} />
    </section>
  );

  return <>{children({ list, form })}</>;
};

export { ProductReviews };
