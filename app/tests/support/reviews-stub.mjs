import { resolve } from "node:path";

import { createLoader, src } from "./load-tsx.mjs";

const pure = createLoader({})(resolve(src, "utils/catalog/reviews.ts"));

export const NO_REVIEWS = { total: 0, average: null, reviews: [] };

// Stands in for the server-only reviews module on pages whose CMS reads are stubbed.
export const reviewsStub = (reviews = NO_REVIEWS) => ({
  ...pure,
  loadProductReviews: async () => reviews
});
