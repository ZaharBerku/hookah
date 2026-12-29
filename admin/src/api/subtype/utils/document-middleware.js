"use strict";

const { errors } = require("@strapi/utils");

const SUBTYPE_UID = "api::subtype.subtype";
const BRAND_UID = "api::brand.brand";
const OTHER = { [SUBTYPE_UID]: BRAND_UID, [BRAND_UID]: SUBTYPE_UID };
const LABEL = { [SUBTYPE_UID]: "subtype", [BRAND_UID]: "brand" };
const ACTIONS = new Set(["create", "update", "clone"]);
// Storefront landing pages live in the same URL segment as brand pages.
const RESERVED_BRAND_SLUGS = [
  "sklyani",
  "akrylovi",
  "sylikonovi",
  "keramichni",
  "do-20-sm",
  "21-35-sm",
  "vid-36-sm",
  "z-perkolyatorom",
  "vodnyky",
  "derevyani",
  "do-500-hrn",
  "z-ekranom",
  "z-knopkoiu",
  "dlia-elfx",
  "0-6-om",
  "0-8-om",
];

const reject = (message) => {
  throw new errors.ValidationError(message, { errors: [{ path: ["slug"], message, name: "ValidationError" }] });
};

const relationRef = (value) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string") return { documentId: value };
  if (typeof value === "number") return { id: value };
  if (Array.isArray(value)) return value.length ? relationRef(value[0]) : null;
  if (value.documentId || value.id) return value.documentId ? { documentId: value.documentId } : { id: value.id };
  if (value.set) return relationRef(value.set);
  if (value.connect?.length) return relationRef(value.connect[0]);
  if (value.disconnect?.length) return null;
  return undefined;
};

const currentSubtype = (strapi, documentId) =>
  strapi.db.query(SUBTYPE_UID).findOne({
    select: ["slug"],
    where: { documentId },
    populate: { type: { select: ["id"] } },
  });

const guardSameType = async (strapi, { action, params }) => {
  const data = params.data ?? {};
  const existing = action === "create" || !params.documentId ? null : await currentSubtype(strapi, params.documentId);
  const slug = data.slug ?? existing?.slug;
  if (typeof slug !== "string" || slug === "") return;
  let type = relationRef(data.type);
  if (type === undefined) type = existing?.type ? { id: existing.type.id } : null;
  if (!type) return;
  const where = { slug: { $eqi: slug }, type };
  if (action === "update") where.documentId = { $ne: params.documentId };
  const clash = await strapi.db.query(SUBTYPE_UID).findOne({ select: ["id"], where });
  if (clash) reject(`The slug "${slug}" is already used by another subtype of this type`);
};

/** Subtype and brand slugs share one URL segment, so neither may reuse the other's slug. */
const subtypeSlugMiddleware = (strapi) => async (context, next) => {
  const other = OTHER[context.uid];
  if (!other || !ACTIONS.has(context.action)) return next();
  const slug = context.params.data?.slug;
  if (typeof slug === "string" && slug !== "") {
    if (context.uid === BRAND_UID && RESERVED_BRAND_SLUGS.includes(slug.toLowerCase())) {
      reject(`The slug "${slug}" is reserved for a catalog page`);
    }
    const clash = await strapi.db.query(other).findOne({ select: ["id"], where: { slug: { $eqi: slug } } });
    if (clash) reject(`The slug "${slug}" is already used by a ${LABEL[other]}`);
  }
  if (context.uid === SUBTYPE_UID) await guardSameType(strapi, context);
  return next();
};

module.exports = { RESERVED_BRAND_SLUGS, relationRef, subtypeSlugMiddleware };
