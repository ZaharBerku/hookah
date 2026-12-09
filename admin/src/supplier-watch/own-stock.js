"use strict";

const { SUPPLIER_OWN_STOCK_UID } = require("./content-types");
const { productLinksSummary, productNames } = require("./links");
const { PRODUCT_UID } = require("./permissions");

class OwnStockRefusal extends Error {}

const cleanNote = (value) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new OwnStockRefusal("note must be a string or null");
  const note = value.trim();
  return note === "" ? null : note;
};

const findMark = (strapi, product) =>
  strapi.db.query(SUPPLIER_OWN_STOCK_UID).findOne({ select: ["documentId", "note"], where: { product } });

const requireProduct = async (strapi, product) => {
  if (typeof product !== "string" || product.trim() === "") throw new OwnStockRefusal("product must be a product documentId");
  const rows = await strapi.db.query(PRODUCT_UID).count({ where: { documentId: product } });
  if (rows === 0) throw new OwnStockRefusal(`Product ${product} not found`);
  return rows;
};

const statusOf = async (strapi, product, extra = {}) => {
  const mark = await findMark(strapi, product);
  return {
    ok: true,
    product,
    productName: (await productNames(strapi, [product])).get(product)?.name ?? null,
    ownStock: Boolean(mark),
    note: mark?.note ?? null,
    ...extra,
    links: await productLinksSummary(strapi, product),
  };
};

/** Whether the product is marked as our own stock, with its note and supplier links. */
const ownStockStatus = async (strapi, product) => {
  await requireProduct(strapi, product);
  return statusOf(strapi, product);
};

/**
 * Marks a product (every locale, draft and published) as our own stock, which the supplier watch never
 * changes, or returns it to supplier control from the next run. Its supplier links are kept either way.
 */
const setOwnStock = (strapi, { product, ownStock, note }) =>
  strapi.db.transaction(async () => {
    if (typeof ownStock !== "boolean") throw new OwnStockRefusal("ownStock must be true or false");
    const cleaned = cleanNote(note);
    const rows = await requireProduct(strapi, product);
    const existing = await findMark(strapi, product);
    const documents = strapi.documents(SUPPLIER_OWN_STOCK_UID);
    let changed = false;
    if (ownStock && !existing) {
      await documents.create({ data: { product, ...(cleaned === undefined ? {} : { note: cleaned }) } });
      changed = true;
    } else if (ownStock && cleaned !== undefined && cleaned !== (existing.note ?? null)) {
      await documents.update({ documentId: existing.documentId, data: { note: cleaned } });
    } else if (!ownStock && existing) {
      await documents.delete({ documentId: existing.documentId });
      changed = true;
    }
    return statusOf(strapi, product, { rows, changed });
  });

module.exports = { OwnStockRefusal, ownStockStatus, setOwnStock };
