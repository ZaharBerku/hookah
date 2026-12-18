export const NO_REVIEWS = { total: 0, average: null, reviews: [] };

// Stands in for the server-only reviews module on pages whose CMS reads are stubbed.
export const reviewsStub = (reviews = NO_REVIEWS) => ({
  loadProductReviews: async () => reviews,
  loadPageReviews: async () => reviews
});
