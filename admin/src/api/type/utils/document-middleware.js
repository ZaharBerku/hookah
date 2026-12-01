"use strict";

const TYPE_UID = "api::type.type";

const isEmpty = (value) => value === undefined || value === null || value === "";

/** `slugType` is shared by all locales of a type and comes from the first slug it got. */
const typeDocumentMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== TYPE_UID || !["create", "update"].includes(context.action)) {
    return next();
  }
  const data = context.params.data;
  if (!data || !isEmpty(data.slugType)) {
    return next();
  }
  const { documentId } = context.params;
  const existing =
    context.action === "update" && !isEmpty(documentId)
      ? await strapi.db.query(TYPE_UID).findMany({
          select: ["locale", "slug", "slugType"],
          where: { documentId },
        })
      : [];
  const shared = existing.find((row) => !isEmpty(row.slugType))?.slugType;
  const slug = data.slug ?? existing.find((row) => row.locale === context.params.locale)?.slug;
  const slugType = shared ?? slug;
  if (!isEmpty(slugType)) {
    data.slugType = slugType;
  }
  return next();
};

module.exports = { typeDocumentMiddleware };
