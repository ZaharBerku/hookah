"use strict";

const { SUPPLIER_OWN_STOCK_UID } = require("./content-types");
const { productLinksSummary, productNames } = require("./links");
const { PRODUCT_UID } = require("./permissions");
const { cleanNote } = require("./validation");
const { isDuplicateMark, lockProducts } = require("../api/supplier-own-stock/utils/document-middleware");

class OwnStockRefusal extends Error {}

const refuse = (message) => {
  throw new OwnStockRefusal(message);
};

const findMark = (strapi, product) =>
  strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["documentId", "note"], where: { product } });

const requireProductId = (product) => {
  if (typeof product !== "string" || product.trim() === "") refuse("product must be a product documentId");
};

/** Whether the product is marked as our own stock and its note, nothing about the product itself. */
const ownStockFlag = async (strapi, product) => {
  requireProductId(product);
  if ((await strapi.db.query(PRODUCT_UID).count({ where: { documentId: product } })) === 0) refuse(`Product ${product} not found`);
  const mark = await findMark(strapi, product);
  return { ownStock: Boolean(mark), note: mark?.note ?? null };
};

/** The mark with the product's name and supplier links, for callers allowed to change the mark. */
const ownStockStatus = async (strapi, product) => ({
  ok: true,
  product,
  productName: (await productNames(strapi, [product])).get(product)?.name ?? null,
  ...(await ownStockFlag(strapi, product)),
  links: await productLinksSummary(strapi, product),
});

// A concurrent identical mark may win the unique index; that is the state asked for.
const createMark = async (strapi, product, note) => {
  try {
    await strapi.documents(SUPPLIER_OWN_STOCK_UID).create({ data: { product, ...(note === undefined ? {} : { note }) } });
    return true;
  } catch (error) {
    if (isDuplicateMark(error)) return false;
    throw error;
  }
};

/**
 * Marks a product (every locale, draft and published) as our own stock, which the supplier watch never
 * changes, or returns it to supplier control from the next run. Its supplier links are kept either way.
 * The product's rows stay locked until the mark is committed, so a supplier run writing the product
 * either finishes first or sees the mark.
 */
const setOwnStock = (strapi, { product, ownStock, note }) =>
  strapi.db.transaction(async ({ trx }) => {
    if (typeof ownStock !== "boolean") refuse("ownStock must be true or false");
    const cleaned = cleanNote(note, refuse);
    requireProductId(product);
    const rows = (await lockProducts(strapi, trx, [product])).get(product).length;
    if (rows === 0) refuse(`Product ${product} not found`);
    const documents = strapi.documents(SUPPLIER_OWN_STOCK_UID);
    let existing = await findMark(strapi, product);
    let changed = false;
    if (ownStock && !existing) {
      changed = await createMark(strapi, product, cleaned);
      existing = changed ? null : await findMark(strapi, product);
    }
    if (ownStock && existing && cleaned !== undefined && cleaned !== (existing.note ?? null)) {
      await documents.update({ documentId: existing.documentId, data: { note: cleaned } });
    } else if (!ownStock && existing) {
      await documents.delete({ documentId: existing.documentId });
      changed = true;
    }
    return { ...(await ownStockStatus(strapi, product)), rows, changed };
  });

module.exports = { OwnStockRefusal, ownStockFlag, ownStockStatus, setOwnStock };
