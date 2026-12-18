import type { ProductReview, ProductReviews } from "@/utils/catalog/reviews";

export const readReviewsPage = (
  result: { data?: any; error?: unknown } | null | undefined
): ProductReviews | null => {
  const page = result?.data?.productReviews;
  if (result?.error || !page || !Array.isArray(page.reviews)) return null;
  return page;
};

export const appendPage = (
  current: ProductReviews,
  page: ProductReviews
): ProductReviews => {
  const seen = new Set(current.reviews.map(({ id }) => id));
  const reviews: ProductReview[] = [
    ...current.reviews,
    ...page.reviews.filter(({ id }) => !seen.has(id))
  ];
  const grew = reviews.length > current.reviews.length;
  return {
    total: grew ? Math.max(page.total, reviews.length) : reviews.length,
    average: page.average ?? current.average,
    reviews
  };
};
