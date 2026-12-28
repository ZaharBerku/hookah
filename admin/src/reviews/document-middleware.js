"use strict";

const { errors } = require("@strapi/utils");
const { ADMIN_PANEL } = require("../api/order/utils/order-uk");
const { REVIEW_UID } = require("./content-types");
const { refreshReviewedProduct } = require("./rating");
const { visibilityLine } = require("./telegram");

const findReview = (strapi, documentId) =>
  strapi.db.query(REVIEW_UID).findOne({ where: { documentId }, select: ["id", "productOdId", "hidden"] });

const carriesVisibility = (data) => typeof data?.hidden === "boolean";

const visibilityData = (data, current) => {
  if (!carriesVisibility(data)) return {};
  const hidden = data.hidden === true;
  if (!current || hidden === (current.hidden === true)) return { hidden };
  const at = new Date();
  return {
    hidden,
    hiddenBy: hidden ? ADMIN_PANEL : null,
    hiddenAt: hidden ? at : null,
    visibilityNote: visibilityLine(hidden, { by: ADMIN_PANEL, at }),
  };
};

const refreshAfterCommit = (strapi, onCommit, review, reason) => {
  if (!review) return;
  onCommit(() => refreshReviewedProduct(strapi, review.productOdId, { reviewId: review.id, reason }));
};

const onUpdate = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ onCommit }) => {
    const current = await findReview(strapi, context.params.documentId);
    const touched = carriesVisibility(context.params.data);
    context.params.data = visibilityData(context.params.data, current);
    const result = await next();
    if (touched) refreshAfterCommit(strapi, onCommit, current, "a review changed in the admin panel");
    return result;
  });

const onDelete = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ onCommit }) => {
    const current = await findReview(strapi, context.params.documentId);
    const result = await next();
    refreshAfterCommit(strapi, onCommit, current, "a deleted review");
    return result;
  });

const refuse = async () => {
  throw new errors.ValidationError("Reviews are written only by buyers on the storefront.");
};

const reviewDocumentMiddleware = (strapi) => {
  const handlers = { create: refuse, clone: refuse, update: onUpdate(strapi), delete: onDelete(strapi) };
  return (context, next) => {
    const handler = context.uid === REVIEW_UID ? handlers[context.action] : undefined;
    return handler ? handler(context, next) : next();
  };
};

module.exports = { reviewDocumentMiddleware };
