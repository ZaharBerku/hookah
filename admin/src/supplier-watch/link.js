"use strict";

const { SUPPLIER_ITEM_UID } = require("./content-types");
const { optionKey } = require("./diff");

const PRODUCT_UID = "api::product.product";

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
    message: `The supplier item lists no colour "${option}" right now (it may be sold out); known colours: ${known.join(", ")}. Check the spelling: until the supplier lists it, the product's stock goes to 0.`,
    knownOptions: known,
  };
};

const linkProductToSupplierItem = (strapi, { product, supplierItem, supplierOption }) =>
  strapi.db.transaction(async () => {
    if (typeof product !== "string" || product === "") throw new LinkRefusal("product must be a product documentId");
    if (supplierItem !== null && (typeof supplierItem !== "string" || supplierItem === "")) {
      throw new LinkRefusal("supplierItem must be a supplier item documentId or null");
    }
    const option = supplierItem === null ? null : cleanOption(supplierOption);
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["id", "updatedAt"],
      where: { documentId: product },
      populate: { supplierItem: { select: ["documentId"] } },
      orderBy: { id: "asc" },
    });
    if (rows.length === 0) throw new LinkRefusal(`Product ${product} not found`);
    let item = null;
    if (supplierItem !== null) {
      item = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({
        select: ["id", "documentId", "state", "name", "options"],
        where: { documentId: supplierItem },
      });
      if (!item) throw new LinkRefusal(`Supplier item ${supplierItem} not found`);
    }
    const previous = [...new Set(rows.map((row) => row.supplierItem?.documentId).filter(Boolean))];
    // The query engine stamps updatedAt on update; restoring it keeps the draft or published status.
    for (const row of rows) {
      await strapi.db.query(PRODUCT_UID).update({ where: { id: row.id }, data: { supplierItem: item ? item.id : null } });
      await strapi.db.query(PRODUCT_UID).updateMany({ where: { id: row.id }, data: { supplierOption: option, updatedAt: row.updatedAt } });
    }
    let state = item?.state ?? null;
    if (item && item.state === "new") {
      await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: item.id }, data: { state: "linked" } });
      state = "linked";
    }
    return {
      ok: true,
      product,
      rows: rows.length,
      supplierItem: item ? { documentId: item.documentId, name: item.name ?? null, state } : null,
      supplierOption: option,
      previousSupplierItems: previous,
      warning: optionWarning(item, option),
    };
  });

module.exports = { LinkRefusal, linkProductToSupplierItem };
