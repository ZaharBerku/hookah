"use strict";

const { errors } = require("@strapi/utils");
const { localeWhere } = require("./preview-image");

const PRODUCT_UID = "api::product.product";
const POD_CATEGORY = "pod";
const DEVICE_TYPE = "pod-systemy";
const CARTRIDGE_TYPE = "kartrydzhi";
const DISCOUNT_MESSAGE = "Pod products cannot have a discount.";
const DEVICE_MESSAGE = "Pod devices need battery, power and cartridge volume before publishing.";
const CARTRIDGE_MESSAGE = "Pod cartridges need resistance, volume and a compatible series before publishing.";

const has = (value) => value !== null && value !== undefined;
const fail = (path, message) =>
  new errors.ValidationError(message, { errors: [{ path, message, name: "ValidationError" }] });

/** Runs after the publish inside its transaction, so throwing rolls the publish back. */
const assertPodFields = async (strapi, documentId, locale) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "discount"],
    where: { documentId, publishedAt: { $notNull: true }, ...localeWhere(locale) },
    populate: {
      category: { select: ["name"] },
      type: { select: ["slugType"] },
      currentProduct: {
        populate: {
          pod: { select: ["batteryMah", "powerW", "cartridgeMl", "resistanceOhm", "compatibleSeries"] },
        },
      },
    },
  });
  for (const row of rows) {
    if (row.category?.name !== POD_CATEGORY) continue;
    if ((Number(row.discount) || 0) !== 0) throw fail(["discount"], DISCOUNT_MESSAGE);
    const pod = row.currentProduct?.pod;
    const slug = row.type?.slugType;
    if (slug === DEVICE_TYPE && !["batteryMah", "powerW", "cartridgeMl"].every((key) => has(pod?.[key]))) {
      throw fail(["currentProduct"], DEVICE_MESSAGE);
    }
    if (
      slug === CARTRIDGE_TYPE &&
      !["resistanceOhm", "cartridgeMl", "compatibleSeries"].every((key) => has(pod?.[key]))
    ) {
      throw fail(["currentProduct"], CARTRIDGE_MESSAGE);
    }
  }
};

module.exports = { assertPodFields };
