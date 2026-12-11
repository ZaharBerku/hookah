"use strict";

const { errors } = require("@strapi/utils");

const PROMOCODE_UID = "api::promocode.promocode";
const ACTIONS = new Set(["create", "update", "clone", "publish"]);
const MESSAGE = "Promocodes cannot include pod products.";

const assertNoPod = async (strapi, documentId) => {
  const rows = await strapi.db.query(PROMOCODE_UID).findMany({
    select: ["id"],
    where: { documentId },
    populate: { categories: { select: ["name"] } },
  });
  if (rows.some((row) => row.categories?.some((category) => category.name === "pod"))) {
    throw new errors.ValidationError(MESSAGE, {
      errors: [{ path: ["categories"], message: MESSAGE, name: "ValidationError" }],
    });
  }
};

const promocodeCategoryMiddleware = (strapi) => (context, next) => {
  if (context.uid !== PROMOCODE_UID || !ACTIONS.has(context.action)) return next();
  return strapi.db.transaction(async () => {
    const result = await next();
    const documentId = result?.documentId ?? context.params.documentId;
    if (documentId) await assertNoPod(strapi, documentId);
    return result;
  });
};

module.exports = { promocodeCategoryMiddleware };
