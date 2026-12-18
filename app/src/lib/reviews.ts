import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";

import { markCatalogDegraded, productPageTag } from "@/lib/catalogRead";
import { cachedQuery } from "@/lib/server";
import {
  type ProductReviews,
  REVIEWS_PAGE_SIZE
} from "@/utils/catalog/reviews";

export * from "@/utils/catalog/reviews";

export const loadProductReviews = async (
  locale: "uk" | "ru",
  compositeId: string,
  odId: number
): Promise<ProductReviews | null> => {
  try {
    const { data } = await cachedQuery({
      query: GET_PRODUCT_REVIEWS_QUERY,
      variables: { odId, start: 0, limit: REVIEWS_PAGE_SIZE },
      scopes: [{ c: compositeId }],
      pageTags: [productPageTag(compositeId)],
      storeWhen: () => "store"
    });
    return data.productReviews;
  } catch (error) {
    console.error("Product reviews could not be loaded", error);
    markCatalogDegraded();
    return null;
  }
};
