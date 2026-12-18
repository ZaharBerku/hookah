export type ProductReview = {
  id: string;
  rating: number;
  text: string | null;
  firstName: string;
  lastName: string;
  createdAt: string;
};

export type ProductReviews = {
  total: number;
  average: number | null;
  reviews: ProductReview[];
};

export const REVIEWS_PAGE_SIZE = 5;

export const REVIEW_FORM_ID = "review-form";

export const hasReviewForm = (
  product?: { reviews?: ProductReviews | null } | null
) => Boolean(product?.reviews);

export const MAX_REVIEW_OD_ID = 2147483647;

export const isReviewOdId = (odId: unknown): odId is number =>
  Number.isInteger(odId) &&
  (odId as number) >= 1 &&
  (odId as number) <= MAX_REVIEW_OD_ID;

export const REVIEWS_OFF_CATEGORIES: readonly string[] = [];

export const reviewsEnabled = (
  category?: string | null,
  off: readonly string[] = REVIEWS_OFF_CATEGORIES
) => !category || !off.includes(category);

type RatedProduct = {
  ratingAverage?: number | string | null;
  ratingCount?: number | null;
  category?: { data?: { attributes?: { name?: string | null } | null } | null };
};

export const cardRating = (
  product?: RatedProduct | null,
  off: readonly string[] = REVIEWS_OFF_CATEGORIES
): { average: number; count: number } | null => {
  const count = Number(product?.ratingCount ?? 0);
  if (!Number.isInteger(count) || count <= 0) return null;
  if (!reviewsEnabled(product?.category?.data?.attributes?.name, off)) {
    return null;
  }
  const average = parseFloat(String(product?.ratingAverage));
  return Number.isFinite(average) ? { average, count } : null;
};

export const withReviews = <
  Entry extends { attributes?: Record<string, any> } | undefined
>(
  entry: Entry,
  reviews: ProductReviews | null
): Entry =>
  entry?.attributes
    ? { ...entry, attributes: { ...entry.attributes, reviews } }
    : entry;

export const hasRating = (
  reviews?: ProductReviews | null
): reviews is ProductReviews & { average: number } =>
  Boolean(
    reviews &&
      reviews.total > 0 &&
      typeof reviews.average === "number" &&
      reviews.reviews.length > 0
  );

const REVIEW_ERROR_KEYS = {
  INVALID: "errorInvalid",
  NO_ORDER: "errorNoOrder",
  DUPLICATE: "errorDuplicate",
  TOO_MANY: "errorTooMany",
  TIMEOUT: "errorTimeout"
} as const;

export type ReviewErrorKey =
  | (typeof REVIEW_ERROR_KEYS)[keyof typeof REVIEW_ERROR_KEYS]
  | "errorFailed";

// A gateway 504 without a body means the route itself ran out of time, so the review may exist.
export const reviewErrorKey = (
  code: unknown,
  status?: number
): ReviewErrorKey => {
  if (
    typeof code === "string" &&
    Object.prototype.hasOwnProperty.call(REVIEW_ERROR_KEYS, code)
  ) {
    return REVIEW_ERROR_KEYS[code as keyof typeof REVIEW_ERROR_KEYS];
  }
  return status === 504 ? "errorTimeout" : "errorFailed";
};
