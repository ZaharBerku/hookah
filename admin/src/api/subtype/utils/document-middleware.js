"use strict";

const { errors } = require("@strapi/utils");

const SUBTYPE_UID = "api::subtype.subtype";
const BRAND_UID = "api::brand.brand";
const OTHER = { [SUBTYPE_UID]: BRAND_UID, [BRAND_UID]: SUBTYPE_UID };
const LABEL = { [SUBTYPE_UID]: "subtype", [BRAND_UID]: "brand" };

/** Subtype and brand slugs share one URL segment, so neither may reuse the other's slug. */
const subtypeSlugMiddleware = (strapi) => async (context, next) => {
  const other = OTHER[context.uid];
  if (!other || !["create", "update"].includes(context.action)) return next();
  const slug = context.params.data?.slug;
  if (typeof slug !== "string" || slug === "") return next();
  const clash = await strapi.db.query(other).findOne({ select: ["id"], where: { slug } });
  if (clash) {
    const message = `The slug "${slug}" is already used by a ${LABEL[other]}`;
    throw new errors.ValidationError(message, { errors: [{ path: ["slug"], message, name: "ValidationError" }] });
  }
  return next();
};

module.exports = { subtypeSlugMiddleware };
