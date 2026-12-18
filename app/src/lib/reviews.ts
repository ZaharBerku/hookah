import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";

import { markCatalogDegraded, productPageTag } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import {
  type ProductReviews,
  REVIEWS_PAGE_SIZE,
  isReviewOdId,
  reviewsEnabled
} from "@/utils/catalog/reviews";

export const loadProductReviews = async (
  compositeId: string,
  odId: number
): Promise<ProductReviews | null> => {
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query: GET_PRODUCT_REVIEWS_QUERY,
        variables: { odId, start: 0, limit: REVIEWS_PAGE_SIZE },
        scopes: [{ c: compositeId }],
        pageTags: [productPageTag(compositeId)],
        storeWhen: () => "store"
      }),
      4000,
      "Product reviews timed out"
    );
    return data.productReviews;
  } catch (error) {
    console.error("Product reviews could not be loaded", error);
    markCatalogDegraded();
    return null;
  }
};

type ReviewedProduct = {
  compositeId: string;
  odId?: unknown;
  ratingCount?: unknown;
  category?: { data?: { attributes?: { name?: string | null } | null } | null };
};

// The rating count is published with the product, so a product nobody reviewed needs no read.
export const loadPageReviews = async (
  product: ReviewedProduct
): Promise<ProductReviews | null> => {
  if (!reviewsEnabled(product.category?.data?.attributes?.name)) return null;
  const { odId, ratingCount } = product;
  if (
    !isReviewOdId(odId) ||
    !Number.isInteger(ratingCount) ||
    (ratingCount as number) <= 0
  ) {
    return { total: 0, average: null, reviews: [] };
  }
  return loadProductReviews(product.compositeId, odId);
};
