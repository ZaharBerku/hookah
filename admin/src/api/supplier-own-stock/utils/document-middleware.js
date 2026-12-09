"use strict";

const { SUPPLIER_OWN_STOCK_UID } = require("../../../supplier-watch/content-types");
const { productNames } = require("../../../supplier-watch/links");
const { PRODUCT_UID, requireProductRights } = require("../../../supplier-watch/permissions");
const { cleanNote, isUniqueViolation, reject } = require("../../../supplier-watch/validation");
const { lockDocumentRows } = require("../../product/utils/stock");

const ACTIONS = new Set(["create", "update", "clone", "delete"]);
const NAME_ACTIONS = new Set(["update", "publish", "unpublish", "discardDraft", "delete"]);
const DUPLICATE_CODE = "OWN_STOCK_DUPLICATE";

const duplicateMessage = (documentId) =>
  `This product is already marked as our own stock${documentId ? ` (${documentId})` : ""}; edit that entry instead`;

const rejectDuplicate = (documentId) => reject("product", duplicateMessage(documentId), { code: DUPLICATE_CODE });

const isDuplicateMark = (error) => error?.details?.code === DUPLICATE_CODE || isUniqueViolation(error, /supplier_own_stocks/);

const requireMarkRights = (strapi, documentIds) =>
  requireProductRights(
    strapi,
    documentIds,
    (documentId) =>
      `The own stock mark decides whether the supplier watch sets the price and stock of product ${documentId}; this needs the update permission on that product in every locale`
  );

const currentMark = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["product"], where: { documentId } });

/**
 * Locks every row of the given products in documentId order, each in id order like the order code, so a
 * mark waits for a supplier run writing the product and the run sees the mark once it is committed.
 */
const lockProducts = async (strapi, trx, documentIds) => {
  const locked = new Map();
  for (const documentId of [...new Set(documentIds.filter(Boolean))].sort()) {
    locked.set(documentId, await lockDocumentRows(strapi, trx, documentId));
  }
  return locked;
};

const productNameOf = async (strapi, product) => (await productNames(strapi, [product])).get(product)?.name ?? null;

const deleteMark = async (strapi, trx, documentId, next) => {
  const existing = documentId ? await currentMark(strapi, documentId) : null;
  if (!existing) return next();
  await requireMarkRights(strapi, [existing.product]);
  await lockProducts(strapi, trx, [existing.product]);
  return next();
};

const writeMark = async (strapi, trx, context, next) => {
  const { documentId } = context.params ?? {};
  if (context.action === "delete") return deleteMark(strapi, trx, documentId, next);
  const data = context.params.data ?? {};
  const existing = context.action === "create" || !documentId ? null : await currentMark(strapi, documentId);

  const rawProduct = data.product !== undefined ? data.product : existing?.product;
  const product = typeof rawProduct === "string" ? rawProduct.trim() : "";
  if (!product) reject("product", "An own stock mark needs the documentId of our product");
  await requireMarkRights(strapi, [product, existing?.product]);
  const locked = await lockProducts(strapi, trx, [product, existing?.product]);
  if (locked.get(product).length === 0) reject("product", `Product ${product} not found`);

  const where = { product };
  if (context.action === "update") where.documentId = { $ne: documentId };
  const clash = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["documentId"], where });
  if (clash) rejectDuplicate(clash.documentId);

  const note = data.note !== undefined ? { note: cleanNote(data.note, (message) => reject("note", message)) } : {};
  context.params.data = { ...data, product, productName: await productNameOf(strapi, product), ...note };
  try {
    return await next();
  } catch (error) {
    if (isUniqueViolation(error, /supplier_own_stocks/)) rejectDuplicate();
    throw error;
  }
};

/**
 * An own stock mark names one existing product by documentId, at most once (unique index), and keeps the
 * product's name for the admin list. Writing a mark locks the product's rows.
 */
const supplierOwnStockMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_OWN_STOCK_UID || !ACTIONS.has(context.action)) return next();
  const run = () => strapi.db.transaction(({ trx }) => writeMark(strapi, trx, context, next));
  return strapi.db.inTransaction() ? strapi.db.savepoint(run) : run();
};

/** The admin list names the product, so its mark follows every change of its remaining rows. */
const productOwnStockNameMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== PRODUCT_UID || !NAME_ACTIONS.has(context.action)) return next();
  const result = await next();
  const documentId = context.params?.documentId;
  if (!documentId) return result;
  const mark = await strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["id", "productName"], where: { product: documentId } });
  if (!mark) return result;
  const name = await productNameOf(strapi, documentId);
  if (name !== mark.productName) await strapi.db.query(SUPPLIER_OWN_STOCK_UID).update({ where: { id: mark.id }, data: { productName: name } });
  return result;
};

module.exports = { isDuplicateMark, lockProducts, productOwnStockNameMiddleware, supplierOwnStockMiddleware };
