"use strict";

const { SUPPLIER_LINK_UID } = require("./content-types");
const { rankLinks } = require("./diff");
const { cleanOption } = require("./links");

const PRODUCT_UID = "api::product.product";

const hasLegacyFields = (strapi) => {
  const attributes = strapi.contentType(PRODUCT_UID)?.attributes ?? {};
  return Boolean(attributes.supplierItem && attributes.supplierOption);
};

const legacyTarget = async (strapi, documentId) => {
  const rows = await strapi.db.query(SUPPLIER_LINK_UID).findMany({
    select: ["id", "supplierOption"],
    where: { product: documentId },
    populate: { supplierItem: { select: ["id"], populate: { supplier: { select: ["id", "priority"] } } } },
  });
  const links = rows
    .filter((row) => row.supplierItem)
    .map((row) => ({ item: { id: row.supplierItem.id }, supplier: row.supplierItem.supplier ?? null, option: cleanOption(row.supplierOption) }));
  const [best] = rankLinks(links);
  return best ? { itemId: best.item.id, option: best.option } : { itemId: null, option: null };
};

/**
 * Keeps the legacy product fields equal to the product's best-ranked link (or empty without links), so a
 * rollback, and the migration that refills an emptied links table, never bring back a removed link.
 */
const mirrorLegacyLink = async (strapi, documentId) => {
  if (!documentId || !hasLegacyFields(strapi)) return;
  const target = await legacyTarget(strapi, documentId);
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "supplierOption"],
    where: { documentId },
    populate: { supplierItem: { select: ["id"] } },
  });
  for (const row of rows) {
    if ((row.supplierItem?.id ?? null) === target.itemId && cleanOption(row.supplierOption) === target.option) continue;
    await strapi.db.query(PRODUCT_UID).update({ where: { id: row.id }, data: { supplierItem: target.itemId, supplierOption: target.option } });
  }
};

module.exports = { hasLegacyFields, mirrorLegacyLink };
