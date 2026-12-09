"use strict";

const { errors } = require("@strapi/utils");
const { relationRef } = require("../../subtype/utils/document-middleware");
const { adapterHasOptions } = require("../../../supplier-watch/adapters");
const { SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID } = require("../../../supplier-watch/content-types");
const { mirrorLegacyLink } = require("../../../supplier-watch/legacy-links");
const { cleanOption, linkKeyOf, optionRefusal } = require("../../../supplier-watch/links");
const { PRODUCT_UID, canUpdateProductDocument, requestAbility } = require("../../../supplier-watch/permissions");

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
    select: ["product", "supplierOption"],
    where: { documentId },
    populate: { supplierItem: { select: ["id", "documentId"] } },
  });

const findItem = (strapi, ref) =>
  ref
    ? strapi.db.query(SUPPLIER_ITEM_UID).findOne({
        select: ["documentId"],
        where: ref,
        populate: { supplier: { select: ["name", "adapter"] } },
      })
    : null;

// A link decides the price and stock of its product, so a request needs the update permission on that
// product in every locale. Code running outside a request is not limited.
const requireProductRights = async (strapi, documentIds) => {
  const ctx = strapi.requestContext?.get?.();
  if (!ctx) return;
  const ability = await requestAbility(strapi, ctx);
  for (const documentId of new Set(documentIds.filter(Boolean))) {
    if (!(await canUpdateProductDocument(strapi, ability, documentId))) {
      throw new errors.ForbiddenError(
        `A supplier link sets the price and stock of product ${documentId}; this needs the update permission on that product in every locale`
      );
    }
  }
};

const deleteLink = async (strapi, context, next) => {
  const existing = context.params?.documentId ? await currentLink(strapi, context.params.documentId) : null;
  if (!existing) return next();
  await requireProductRights(strapi, [existing.product]);
  const result = await next();
  await mirrorLegacyLink(strapi, existing.product);
  return result;
};

/**
 * A link names an existing product and supplier item, and a product links to one supplier item at most
 * once: `linkKey` ("<product documentId>:<item documentId>") carries a unique index.
 */
const supplierLinkMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_LINK_UID) return next();
  if (context.action === "delete") return deleteLink(strapi, context, next);
  if (!ACTIONS.has(context.action)) return next();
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
  await requireProductRights(strapi, [product, existing?.product]);

  let ref = relationRef(data.supplierItem);
  if (ref === undefined) ref = existing?.supplierItem ? { id: existing.supplierItem.id } : null;
  const item = await findItem(strapi, ref);
  if (!item?.documentId) reject("supplierItem", "A supplier link needs an existing supplier item");

  const option = cleanOption(data.supplierOption !== undefined ? data.supplierOption : existing?.supplierOption);
  if (option !== null && item.supplier && !adapterHasOptions(item.supplier.adapter)) reject("supplierOption", optionRefusal(item.supplier.name));

  const linkKey = linkKeyOf(product, item.documentId);
  const where = { linkKey };
  if (context.action === "update") where.documentId = { $ne: documentId };
  const clash = await strapi.db.query(SUPPLIER_LINK_UID).findOne({ select: ["documentId"], where });
  if (clash) reject("supplierItem", duplicateMessage(clash.documentId));

  const cleaned = data.supplierOption !== undefined ? { supplierOption: option } : {};
  params.data = { ...data, product, ...cleaned, linkKey };
  let result;
  try {
    result = await next();
  } catch (error) {
    if (isLinkKeyViolation(error)) reject("supplierItem", duplicateMessage());
    throw error;
  }
  await mirrorLegacyLink(strapi, product);
  if (existing?.product && existing.product !== product) await mirrorLegacyLink(strapi, existing.product);
  return result;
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
