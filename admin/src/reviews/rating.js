"use strict";

const { withLockedProductRows } = require("../api/product/utils/likes");
const { notifyStorefront } = require("../storefront/refresh");
const { REVIEW_UID } = require("./content-types");

const PRODUCT_UID = "api::product.product";
const RETRY_DELAY_MS = 200;

const roundAverage = (count, average) => (count === 0 ? null : Math.round(Number(average) * 10) / 10);

const visibleReviews = (strapi, query) => {
  const { hidden } = strapi.db.metadata.get(REVIEW_UID).attributes;
  return query.where((visible) => visible.where(hidden.columnName, false).orWhereNull(hidden.columnName));
};

const recalculateProductRating = (strapi, odId) =>
  withLockedProductRows(strapi, odId, async ({ rowsOfProduct, meta, trx }) => {
    const reviewMeta = strapi.db.metadata.get(REVIEW_UID);
    const { productOdId, rating } = reviewMeta.attributes;
    const schema = strapi.db.getSchemaName?.();
    const reviews = strapi.db.connection(reviewMeta.tableName).transacting(trx);
    const [stats] = await visibleReviews(strapi, schema ? reviews.withSchema(schema) : reviews)
      .where(productOdId.columnName, odId)
      .count({ count: "*" })
      .avg({ average: rating.columnName });

    const ratingCount = Number(stats.count);
    const ratingAverage = roundAverage(ratingCount, stats.average);
    await rowsOfProduct().update({
      [meta.attributes.ratingAverage.columnName]: ratingAverage,
      [meta.attributes.ratingCount.columnName]: ratingCount,
    });
    return { ratingAverage, ratingCount };
  });

const recalculateWithRetry = async (strapi, odId) => {
  try {
    await recalculateProductRating(strapi, odId);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    await recalculateProductRating(strapi, odId);
  }
};

// Never rejects; resolves with whether the rating was recalculated.
const refreshReviewedProduct = async (strapi, odId, { reviewId, reason }) => {
  const subject = reviewId === undefined ? `Product ${odId}` : `Review ${reviewId}`;
  let recalculated = false;
  try {
    await recalculateWithRetry(strapi, odId);
    recalculated = true;
  } catch (error) {
    strapi.log.error(`${subject}: the rating recalculation failed: ${error?.message ?? error}`);
  }
  try {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      where: { odId },
      select: ["odId", "compositeId"],
    });
    const products = new Map(rows.map(({ compositeId }) => [compositeId, { odId, compositeId }]));
    if (products.size > 0) notifyStorefront(strapi, { products: [...products.values()], reason });
  } catch (error) {
    strapi.log.error(`${subject}: the storefront refresh failed: ${error?.message ?? error}`);
  }
  return recalculated;
};

const NO_AVERAGE = -1;

const storedRatingDiffers = (row) => {
  const count = Number(row.visible_count ?? 0);
  const average = roundAverage(count, row.visible_average) ?? NO_AVERAGE;
  return (
    [row.min_count, row.max_count].some((value) => Number(value) !== count) ||
    [row.min_average, row.max_average].some((value) => Number(value) !== average)
  );
};

const findStaleRatings = async (strapi) => {
  const productMeta = strapi.db.metadata.get(PRODUCT_UID);
  const reviewMeta = strapi.db.metadata.get(REVIEW_UID);
  const odId = `p.${productMeta.attributes.odId.columnName}`;
  const count = `p.${productMeta.attributes.ratingCount.columnName}`;
  const average = `p.${productMeta.attributes.ratingAverage.columnName}`;
  const { productOdId, rating } = reviewMeta.attributes;
  const knex = strapi.db.connection;
  const schema = strapi.db.getSchemaName?.();
  const table = (name) => (schema ? `${schema}.${name}` : name);
  const stats = visibleReviews(strapi, knex(table(reviewMeta.tableName)))
    .select({ od_id: productOdId.columnName })
    .count({ visible_count: "*" })
    .avg({ visible_average: rating.columnName })
    .groupBy(productOdId.columnName)
    .as("stats");
  const rows = await knex({ p: table(productMeta.tableName) })
    .leftJoin(stats, "stats.od_id", odId)
    .whereNotNull(odId)
    .where((relevant) => relevant.where(count, ">", 0).orWhereNotNull(average).orWhereNotNull("stats.od_id"))
    .groupBy(odId, "stats.visible_count", "stats.visible_average")
    .select({ od_id: odId, visible_count: "stats.visible_count", visible_average: "stats.visible_average" })
    .select(
      knex.raw("min(coalesce(??, 0)) as min_count, max(coalesce(??, 0)) as max_count", [count, count]),
      knex.raw("min(coalesce(??, ?)) as min_average, max(coalesce(??, ?)) as max_average", [
        average,
        NO_AVERAGE,
        average,
        NO_AVERAGE,
      ])
    );
  return rows.filter(storedRatingDiffers).map((row) => Number(row.od_id));
};

// Never rejects; resolves with the odIds whose rating was repaired.
const reconcileProductRatings = async (strapi) => {
  const repaired = [];
  try {
    for (const odId of await findStaleRatings(strapi)) {
      if (await refreshReviewedProduct(strapi, odId, { reason: "a repaired rating" })) repaired.push(odId);
    }
  } catch (error) {
    strapi.log.error(`The rating check failed: ${error?.message ?? error}`);
  }
  return repaired;
};

module.exports = { reconcileProductRatings, recalculateProductRating, recalculateWithRetry, refreshReviewedProduct };
