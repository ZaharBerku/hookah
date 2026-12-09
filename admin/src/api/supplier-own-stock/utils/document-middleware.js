"use strict";

const { errors } = require("@strapi/utils");
const { SUPPLIER_OWN_STOCK_UID } = require("../../../supplier-watch/content-types");
const { productNames } = require("../../../supplier-watch/links");
const { PRODUCT_UID, requireProductRights } = require("../../../supplier-watch/permissions");

const ACTIONS = new Set(["create", "update", "clone"]);
const UNIQUE_VIOLATION_CODES = new Set(["23505", "SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE", "ER_DUP_ENTRY"]);

const reject = (path, message) => {
  throw new errors.ValidationError(message, { errors: [{ path: [path], message, name: "ValidationError" }] });
};

const duplicateMessage = (documentId) =>
  `This product is already marked as our own stock${documentId ? ` (${documentId})` : ""}; edit that entry instead`;

const isProductViolation = (error) =>
  UNIQUE_VIOLATION_CODES.has(String(error?.code)) && /supplier_own_stocks/.test(`${error.constraint ?? ""} ${error.message ?? ""}`);

const requireMarkRights = (strapi, documentIds) =>
  requireProductRights(
    strapi,
    documentIds,
    (documentId) =>
      `The own stock mark decides whether the supplier watch sets the price and stock of product ${documentId}; this needs the update permission on that product in every locale`
  );

const currentMark = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["product"], where: { documentId } });

const cleanNote = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/**
 * An own stock mark names one existing product by documentId, at most once (unique index), and keeps the
 * product's name for the admin list.
 */
const supplierOwnStockMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_OWN_STOCK_UID) return next();
  const { documentId } = context.params ?? {};
  if (context.action === "delete") {
    const existing = documentId ? await currentMark(strapi, documentId) : null;
    if (existing) await requireMarkRights(strapi, [existing.product]);
    return next();
  }
  if (!ACTIONS.has(context.action)) return next();
  const data = context.params.data ?? {};
  const existing = context.action === "create" || !documentId ? null : await currentMark(strapi, documentId);

  const rawProduct = data.product !== undefined ? data.product : existing?.product;
  const product = typeof rawProduct === "string" ? rawProduct.trim() : "";
  if (!product) reject("product", "An own stock mark needs the documentId of our product");
  if ((await strapi.db.query(PRODUCT_UID).count({ where: { documentId: product } })) === 0) {
    reject("product", `Product ${product} not found`);
  }
  await requireMarkRights(strapi, [product, existing?.product]);

  const where = { product };
  if (context.action === "update") where.documentId = { $ne: documentId };
  const clash = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["documentId"], where });
  if (clash) reject("product", duplicateMessage(clash.documentId));

  const productName = (await productNames(strapi, [product])).get(product)?.name ?? null;
  const note = data.note !== undefined ? { note: cleanNote(data.note) } : {};
  context.params.data = { ...data, product, productName, ...note };
  try {
    return await next();
  } catch (error) {
    if (isProductViolation(error)) reject("product", duplicateMessage());
    throw error;
  }
};

/** The admin list names the product, so a product's new name reaches its own stock mark. */
const productOwnStockNameMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== PRODUCT_UID || !["update", "publish"].includes(context.action)) return next();
  const result = await next();
  const documentId = context.params?.documentId;
  if (!documentId) return result;
  const mark = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["id", "productName"], where: { product: documentId } });
  if (!mark) return result;
  const name = (await productNames(strapi, [documentId])).get(documentId)?.name ?? null;
  if (name !== mark.productName) await strapi.db.query(SUPPLIER_OWN_STOCK_UID).update({ where: { id: mark.id }, data: { productName: name } });
  return result;
};

module.exports = { productOwnStockNameMiddleware, supplierOwnStockMiddleware };
