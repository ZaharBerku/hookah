"use strict";

const { withOrderAccess } = require("../order-portal/types");
const { notifyStorefront } = require("../storefront/refresh");
const { REVIEW_UID } = require("./content-types");
const { findEligibleOrder } = require("./eligibility");
const { recalculateWithRetry } = require("./rating");

const PRODUCT_UID = "api::product.product";
const DEFAULT_LOCALE = "uk";

const publicReview = (row) => ({
  id: String(row.id),
  rating: row.rating,
  text: row.text ?? null,
  firstName: row.firstName,
  lastName: row.lastName,
  createdAt: new Date(row.createdAt).toISOString(),
});

const findPublishedProduct = async (strapi, odId) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    where: { odId, publishedAt: { $notNull: true } },
    select: ["odId", "compositeId", "name", "locale"],
    orderBy: { id: "asc" },
  });
  const row = rows.find((candidate) => candidate.locale === DEFAULT_LOCALE) ?? rows[0];
  return row ? { odId: row.odId, compositeId: row.compositeId, name: row.name } : null;
};

const reviewExists = async (strapi, dedupeKey) =>
  Boolean(await strapi.db.query(REVIEW_UID).findOne({ where: { dedupeKey }, select: ["id"] }));

const reportFailure = (strapi, what, odId, error) =>
  strapi.log.error(`Review of product ${odId}: ${what} failed: ${error?.message ?? error}`);

const runAfterCreate = async (strapi, row, product, notify) => {
  try {
    await recalculateWithRetry(strapi, product.odId);
  } catch (error) {
    reportFailure(strapi, "the rating recalculation", product.odId, error);
  }
  const notification = new Promise((resolve) => resolve(notify(row, product))).catch((error) =>
    reportFailure(strapi, "the notification", product.odId, error)
  );
  try {
    Promise.resolve(
      notifyStorefront(strapi, {
        products: [{ odId: product.odId, compositeId: product.compositeId }],
        reason: "a new review",
      })
    ).catch((error) => reportFailure(strapi, "the storefront refresh", product.odId, error));
  } catch (error) {
    reportFailure(strapi, "the storefront refresh", product.odId, error);
  }
  return { notification };
};

const createReview = async (strapi, value, { limiter, notify = async () => {}, now = Date.now } = {}) => {
  const product = await findPublishedProduct(strapi, value.odId);
  if (!product) return { outcome: "product-not-found" };
  if (!limiter.check(value.phone)) return { outcome: "too-many" };

  const order = await withOrderAccess(() => findEligibleOrder(strapi, { phone: value.phone, odId: value.odId }));
  if (!order) return { outcome: "no-order" };

  const dedupeKey = `${value.odId}:${value.phone}`;
  if (await reviewExists(strapi, dedupeKey)) return { outcome: "duplicate" };

  const createdAt = new Date(now());
  const documentId = strapi.db.metadata.get(REVIEW_UID).attributes.documentId.default();
  let row;
  try {
    row = await strapi.db.query(REVIEW_UID).create({
      data: {
        documentId,
        productOdId: value.odId,
        rating: value.rating,
        text: value.text,
        firstName: value.firstName,
        lastName: value.lastName,
        phone: value.phone,
        dedupeKey,
        hidden: false,
        order: order.id,
        createdAt,
        updatedAt: createdAt,
      },
    });
  } catch (error) {
    // SQLite reports the unique violation as a not-null error without its code, so the row decides:
    // another request's row is a duplicate, this call's own row means only the read after the insert failed.
    const existing = await strapi.db.query(REVIEW_UID).findOne({ where: { dedupeKey } });
    if (!existing) throw error;
    if (existing.documentId !== documentId) return { outcome: "duplicate" };
    row = existing;
  }

  limiter.refund(value.phone);
  const { notification } = await runAfterCreate(strapi, row, product, notify);
  return { outcome: "created", review: publicReview(row), notification };
};

module.exports = { createReview, publicReview };
