"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const MESSAGE = "Choose a preview image before publishing this product.";

const localeWhere = (locale) => {
  if (locale === "*") return {};
  return Array.isArray(locale) ? { locale: { $in: locale } } : { locale };
};

/**
 * Refuses a publish that leaves a published row of the given locales without a preview image.
 * Runs after the publish inside its transaction, so throwing rolls the publish back.
 */
const assertPublishedPreview = async (strapi, documentId, locale) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id"],
    where: { documentId, publishedAt: { $notNull: true }, ...localeWhere(locale) },
    populate: { previewImage: { select: ["id"] } },
  });
  if (rows.some((row) => !row.previewImage)) {
    throw new errors.ValidationError(MESSAGE, {
      errors: [{ path: ["previewImage"], message: MESSAGE, name: "ValidationError" }],
    });
  }
};

module.exports = { assertPublishedPreview, localeWhere };
