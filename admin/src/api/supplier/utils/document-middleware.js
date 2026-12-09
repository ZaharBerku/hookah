"use strict";

const { errors } = require("@strapi/utils");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("../../../supplier-watch/content-types");

/** A supplier with items cannot be deleted, so no item is left without its supplier. */
const supplierDeleteGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_UID || context.action !== "delete" || !context.params?.documentId) return next();
  const count = await strapi.db.query(SUPPLIER_ITEM_UID).count({
    where: { supplier: { documentId: context.params.documentId } },
  });
  if (count > 0) {
    throw new errors.ValidationError(`This supplier still has ${count} supplier items; delete them before the supplier`);
  }
  return next();
};

module.exports = { supplierDeleteGuardMiddleware };
