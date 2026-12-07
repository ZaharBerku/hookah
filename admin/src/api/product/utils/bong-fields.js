"use strict";

const { errors } = require("@strapi/utils");
const { localeWhere } = require("./preview-image");

const PRODUCT_UID = "api::product.product";
const BONG_TYPE = "bonhy";
const MESSAGE = "Bongs need a published bong entry with a material and a height in cm before publishing.";

const isDescribed = (bong) => bong?.material != null && bong?.heightCm != null && bong?.height != null;

/** Runs after the publish inside its transaction, so throwing rolls the publish back. */
const assertBongFields = async (strapi, documentId, locale) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id"],
    where: { documentId, publishedAt: { $notNull: true }, ...localeWhere(locale) },
    populate: {
      type: { select: ["slugType"] },
      currentProduct: { populate: { bong: { select: ["material", "heightCm", "height"] } } },
    },
  });
  if (rows.some((row) => row.type?.slugType === BONG_TYPE && !isDescribed(row.currentProduct?.bong))) {
    throw new errors.ValidationError(MESSAGE, {
      errors: [{ path: ["currentProduct"], message: MESSAGE, name: "ValidationError" }],
    });
  }
};

module.exports = { assertBongFields };
