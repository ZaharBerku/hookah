"use strict";

const { adapterHasOptions } = require("./adapters");
const { PRODUCT_UID, SUPPLIER_ITEM_UID, SUPPLIER_LINK_UID } = require("./content-types");
const { optionKey } = require("./diff");
const { linkKeyOf, optionRefusal, productLinksSummary } = require("./links");

class LinkRefusal extends Error {}

const cleanOption = (value) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new LinkRefusal("supplierOption must be a string or null");
  const option = value.trim();
  return option === "" ? null : option;
};

const knownOptionNames = (options) =>
  (Array.isArray(options) ? options : []).map((option) => (typeof option === "string" ? option : option?.name)).filter((name) => typeof name === "string" && name.trim() !== "");

// The supplier lists only colours in stock, so an unknown colour is linked anyway, with a warning.
const optionWarning = (item, option) => {
  if (!item || option === null) return null;
  const known = knownOptionNames(item.options);
  if (known.length === 0 || known.some((name) => optionKey(name) === optionKey(option))) return null;
  return {
    code: "option-not-listed",
    message: `The supplier item lists no colour "${option}" right now (it may be sold out); known colours: ${known.join(", ")}. Check the spelling: until the supplier lists it, this link counts the colour as out of stock.`,
    knownOptions: known,
  };
};

const ignoredItemWarning = (item) => {
  const ignored = (item?.state === "ignored" && item.ignoredBy !== "rule") || (item?.state === "gone" && item.stateBeforeGone === "ignored");
  if (!ignored) return null;
  return {
    code: "item-ignored",
    message: "This supplier item is ignored by a person, so the link does not affect the product's price or stock until the item is unignored (Telegram /unignore or its state in the admin).",
  };
};

const requireProduct = (product) => {
  if (typeof product !== "string" || product === "") throw new LinkRefusal("product must be a product documentId");
};

const requireItemId = (supplierItem, hint) => {
  if (typeof supplierItem !== "string" || supplierItem === "") throw new LinkRefusal(`supplierItem must be a supplier item documentId${hint}`);
};

const findItem = async (strapi, documentId) => {
  const item = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({
    select: ["id", "documentId", "state", "ignoredBy", "stateBeforeGone", "name", "options"],
    where: { documentId },
    populate: { supplier: { select: ["documentId", "name", "adapter"] } },
  });
  if (!item) throw new LinkRefusal(`Supplier item ${documentId} not found`);
  return item;
};

const findLink = (strapi, product, item) =>
  strapi.db.query(SUPPLIER_LINK_UID).findOne({
    select: ["id", "documentId", "supplierOption"],
    where: { linkKey: linkKeyOf(product, item.documentId) },
  });

/** Adds or updates the product's link to one supplier item; links to other items are kept. */
const linkProductToSupplierItem = (strapi, { product, supplierItem, supplierOption }) =>
  strapi.db.transaction(async () => {
    requireProduct(product);
    requireItemId(supplierItem, "; remove a link with supplier_watch_unlink");
    const option = cleanOption(supplierOption);
    const rows = await strapi.db.query(PRODUCT_UID).count({ where: { documentId: product } });
    if (rows === 0) throw new LinkRefusal(`Product ${product} not found`);
    const item = await findItem(strapi, supplierItem);
    if (option !== null && item.supplier && !adapterHasOptions(item.supplier.adapter)) throw new LinkRefusal(optionRefusal(item.supplier.name));
    const existing = await findLink(strapi, product, item);
    if (existing) {
      await strapi.documents(SUPPLIER_LINK_UID).update({ documentId: existing.documentId, data: { supplierOption: option } });
    } else {
      await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product, supplierItem: item.documentId, supplierOption: option } });
    }
    let state = item.state ?? null;
    if (item.state === "new") {
      await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { state: "linked" } });
      state = "linked";
    }
    return {
      ok: true,
      product,
      rows,
      created: !existing,
      supplierItem: { documentId: item.documentId, name: item.name ?? null, state, supplier: item.supplier?.documentId ?? null },
      supplierOption: option,
      previousOption: existing ? existing.supplierOption ?? null : null,
      links: await productLinksSummary(strapi, product),
      warning: ignoredItemWarning(item) ?? optionWarning(item, option),
    };
  });

/** Removes the product's link to one supplier item; its other links stay. */
const unlinkProductFromSupplierItem = (strapi, { product, supplierItem }) =>
  strapi.db.transaction(async () => {
    requireProduct(product);
    requireItemId(supplierItem, "");
    const item = await findItem(strapi, supplierItem);
    const existing = await findLink(strapi, product, item);
    if (existing) await strapi.documents(SUPPLIER_LINK_UID).delete({ documentId: existing.documentId });
    return {
      ok: true,
      product,
      removed: Boolean(existing),
      supplierItem: { documentId: item.documentId, name: item.name ?? null, state: item.state ?? null, supplier: item.supplier?.documentId ?? null },
      links: await productLinksSummary(strapi, product),
    };
  });

module.exports = { LinkRefusal, linkProductToSupplierItem, unlinkProductFromSupplierItem };
