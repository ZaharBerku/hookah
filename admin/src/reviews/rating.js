"use strict";

const { withLockedProductRows } = require("../api/product/utils/likes");
const { REVIEW_UID } = require("./content-types");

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

module.exports = { recalculateProductRating };
