"use strict";

const { withLockedProductRows } = require("../api/product/utils/likes");
const { notifyStorefront } = require("../storefront/refresh");
const { REVIEW_UID } = require("./content-types");

const PRODUCT_UID = "api::product.product";

const recalculateProductRating = (strapi, odId) =>
  withLockedProductRows(strapi, odId, async ({ rowsOfProduct, meta, trx }) => {
    const reviewMeta = strapi.db.metadata.get(REVIEW_UID);
    const { productOdId, rating, hidden } = reviewMeta.attributes;
    const schema = strapi.db.getSchemaName?.();
    const reviews = strapi.db.connection(reviewMeta.tableName).transacting(trx);
    const [stats] = await (schema ? reviews.withSchema(schema) : reviews)
      .where(productOdId.columnName, odId)
      .where((visible) => visible.where(hidden.columnName, false).orWhereNull(hidden.columnName))
      .count({ count: "*" })
      .avg({ average: rating.columnName });

    const ratingCount = Number(stats.count);
    const ratingAverage = ratingCount === 0 ? null : Math.round(Number(stats.average) * 10) / 10;
    await rowsOfProduct().update({
      [meta.attributes.ratingAverage.columnName]: ratingAverage,
      [meta.attributes.ratingCount.columnName]: ratingCount,
    });
    return { ratingAverage, ratingCount };
  });

// Never rejects: a failed step is logged so that repeating the change repairs it.
const refreshReviewedProduct = async (strapi, odId, { reviewId, reason }) => {
  try {
    await recalculateProductRating(strapi, odId);
  } catch (error) {
    strapi.log.error(`Review ${reviewId}: the rating recalculation failed: ${error?.message ?? error}`);
  }
  try {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      where: { odId },
      select: ["odId", "compositeId"],
    });
    const products = new Map(rows.map(({ compositeId }) => [compositeId, { odId, compositeId }]));
    if (products.size > 0) notifyStorefront(strapi, { products: [...products.values()], reason });
  } catch (error) {
    strapi.log.error(`Review ${reviewId}: the storefront refresh failed: ${error?.message ?? error}`);
  }
};

module.exports = { recalculateProductRating, refreshReviewedProduct };
