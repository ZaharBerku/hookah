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

export const REVIEWS_OFF_CATEGORIES: readonly string[] = [];

export const reviewsEnabled = (category?: string | null) =>
  !category || !REVIEWS_OFF_CATEGORIES.includes(category);

type RatedProduct = {
  ratingAverage?: number | string | null;
  ratingCount?: number | null;
  category?: { data?: { attributes?: { name?: string | null } | null } | null };
};

export const cardRating = (
  product?: RatedProduct | null
): { average: number; count: number } | null => {
  const count = Number(product?.ratingCount ?? 0);
  if (!Number.isInteger(count) || count <= 0) return null;
  if (!reviewsEnabled(product?.category?.data?.attributes?.name)) return null;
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
