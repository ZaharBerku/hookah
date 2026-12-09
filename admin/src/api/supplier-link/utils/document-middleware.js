"use strict";

const { errors } = require("@strapi/utils");
const { relationRef } = require("../../subtype/utils/document-middleware");
const { SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID } = require("../../../supplier-watch/content-types");
const { cleanOption, linkKeyOf } = require("../../../supplier-watch/links");

const PRODUCT_UID = "api::product.product";
const ACTIONS = new Set(["create", "update", "clone"]);
const UNIQUE_VIOLATION_CODES = new Set(["23505", "SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE", "ER_DUP_ENTRY"]);

const reject = (path, message) => {
  throw new errors.ValidationError(message, { errors: [{ path: [path], message, name: "ValidationError" }] });
};

const duplicateMessage = (documentId) =>
  `This product is already linked to this supplier item${documentId ? ` (${documentId})` : ""}; edit that link instead`;

const isLinkKeyViolation = (error) =>
  UNIQUE_VIOLATION_CODES.has(String(error?.code)) && /link_key/.test(`${error.constraint ?? ""} ${error.message ?? ""}`);

const currentLink = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_LINK_UID).findOne({
    select: ["product"],
    where: { documentId },
    populate: { supplierItem: { select: ["id", "documentId"] } },
  });

const itemDocumentId = async (strapi, ref) => {
  if (!ref) return null;
  const row = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ select: ["documentId"], where: ref });
  return row?.documentId ?? null;
};

/**
 * A link names an existing product and supplier item, and a product links to one supplier item at most
 * once: `linkKey` ("<product documentId>:<item documentId>") carries a unique index.
 */
const supplierLinkMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_LINK_UID || !ACTIONS.has(context.action)) return next();
  const params = context.params;
  const data = params.data ?? {};
  const { documentId } = params;
  const existing = context.action === "create" || !documentId ? null : await currentLink(strapi, documentId);

  const rawProduct = data.product !== undefined ? data.product : existing?.product;
  const product = typeof rawProduct === "string" ? rawProduct.trim() : "";
  if (!product) reject("product", "A supplier link needs the documentId of our product");
  if ((await strapi.db.query(PRODUCT_UID).count({ where: { documentId: product } })) === 0) {
    reject("product", `Product ${product} not found`);
  }

  let item = relationRef(data.supplierItem);
  if (item === undefined) item = existing?.supplierItem ? { id: existing.supplierItem.id } : null;
  const itemId = await itemDocumentId(strapi, item);
  if (!itemId) reject("supplierItem", "A supplier link needs an existing supplier item");

  const linkKey = linkKeyOf(product, itemId);
  const where = { linkKey };
  if (context.action === "update") where.documentId = { $ne: documentId };
  const clash = await strapi.db.query(SUPPLIER_LINK_UID).findOne({ select: ["documentId"], where });
  if (clash) reject("supplierItem", duplicateMessage(clash.documentId));

  const option = data.supplierOption !== undefined ? { supplierOption: cleanOption(data.supplierOption) } : {};
  params.data = { ...data, product, ...option, linkKey };
  try {
    return await next();
  } catch (error) {
    if (isLinkKeyViolation(error)) reject("supplierItem", duplicateMessage());
    throw error;
  }
};

/** A linked supplier item cannot be deleted, so no link is left without its item. */
const supplierItemDeleteGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_ITEM_UID || context.action !== "delete" || !context.params?.documentId) return next();
  const count = await strapi.db.query(SUPPLIER_LINK_UID).count({
    where: { supplierItem: { documentId: context.params.documentId } },
  });
  if (count > 0) {
    throw new errors.ValidationError(`This supplier item is linked to ${count} products; unlink them with supplier_watch_unlink first`);
  }
  return next();
};

/** The links of a product go once its last row is deleted. */
const productLinkCleanupMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== PRODUCT_UID || context.action !== "delete" || !context.params?.documentId) return next();
  const result = await next();
  const { documentId } = context.params;
  if ((await strapi.db.query(PRODUCT_UID).count({ where: { documentId } })) === 0) {
    await strapi.db.query(SUPPLIER_LINK_UID).deleteMany({ where: { product: documentId } });
  }
  return result;
};

module.exports = { productLinkCleanupMiddleware, supplierItemDeleteGuardMiddleware, supplierLinkMiddleware };
