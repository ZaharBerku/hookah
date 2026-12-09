"use strict";

const { errors } = require("@strapi/utils");
const { relationRef } = require("../../subtype/utils/document-middleware");
const { SUPPLIER_ITEM_UID } = require("../../../supplier-watch/content-types");

const ACTIONS = new Set(["create", "update", "clone"]);

const reject = (message) => {
  throw new errors.ValidationError(message, { errors: [{ path: ["externalId"], message, name: "ValidationError" }] });
};

const currentItem = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_ITEM_UID).findOne({
    select: ["externalId"],
    where: { documentId },
    populate: { supplier: { select: ["id"] } },
  });

/** One supplier item per supplier and supplier product id. */
const supplierItemUniqueMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_ITEM_UID || !ACTIONS.has(context.action)) return next();
  const { data = {}, documentId } = context.params;
  const existing = context.action === "create" || !documentId ? null : await currentItem(strapi, documentId);
  const externalId = data.externalId ?? existing?.externalId;
  const mustHaveId = context.action !== "update" || Object.hasOwn(data, "externalId");
  if (mustHaveId && (typeof externalId !== "string" || externalId.trim() === "")) {
    reject("A supplier item needs the supplier product id");
  }
  let supplier = relationRef(data.supplier);
  if (supplier === undefined) supplier = existing?.supplier ? { id: existing.supplier.id } : null;
  if (typeof externalId === "string" && externalId !== "" && supplier) {
    const where = { externalId, supplier };
    if (context.action === "update") where.documentId = { $ne: documentId };
    const clash = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ select: ["documentId"], where });
    if (clash) reject(`This supplier already has an item with the id "${externalId}" (${clash.documentId})`);
  }
  return next();
};

module.exports = { supplierItemUniqueMiddleware };
