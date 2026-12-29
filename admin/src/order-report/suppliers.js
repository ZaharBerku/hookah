"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { rankLinks } = require("../supplier-links/ranking");

const PRODUCT_UID = "api::product.product";
const SUPPLIER_LINK_UID = "api::supplier-link.supplier-link";
const SUPPLIER_ITEM_UID = "api::supplier-item.supplier-item";
const SUPPLIER_UID = "api::supplier.supplier";
const OWN_STOCK_UID = "api::supplier-own-stock.supplier-own-stock";
const KALYANCHIK_ADAPTERS = new Set(["kalyanchik-opt", "kalyanchik-retail"]);

const joinOf = (strapi, uid, attribute) => {
  const join = strapi.db.metadata.get(uid).attributes[attribute].joinTable;
  return { name: join.name, from: join.joinColumn.name, to: join.inverseJoinColumn.name };
};

const productDocuments = async (strapi, db, odIds) => {
  const products = getTable(strapi, PRODUCT_UID, ["odId", "documentId"]);
  const rows = await tableOf(db, products)
    .whereIn(products.columns.odId, odIds)
    .distinct(products.columns.odId, products.columns.documentId);
  return rows.map((row) => row[products.columns.documentId]);
};

const kalyanchikDocuments = async (strapi, db, documentIds) => {
  if (!documentIds.length) return new Set();
  const marks = getTable(strapi, OWN_STOCK_UID, ["product"]);
  const links = getTable(strapi, SUPPLIER_LINK_UID, ["product"]);
  const suppliers = getTable(strapi, SUPPLIER_UID, ["adapter", "priority"]);
  const linkItem = joinOf(strapi, SUPPLIER_LINK_UID, "supplierItem");
  const itemSupplier = joinOf(strapi, SUPPLIER_ITEM_UID, "supplier");
  const productColumn = `${links.name}.${links.columns.product}`;
  const ownStock = tableOf(db, marks).select(marks.columns.product).whereNotNull(marks.columns.product);
  const rows = await tableOf(db, links)
    .join(linkItem.name, `${linkItem.name}.${linkItem.from}`, `${links.name}.id`)
    .join(itemSupplier.name, `${itemSupplier.name}.${itemSupplier.from}`, `${linkItem.name}.${linkItem.to}`)
    .join(suppliers.name, `${suppliers.name}.id`, `${itemSupplier.name}.${itemSupplier.to}`)
    .whereIn(productColumn, documentIds)
    .whereNotIn(productColumn, ownStock)
    .select({
      product: productColumn,
      itemId: `${linkItem.name}.${linkItem.to}`,
      supplierId: `${suppliers.name}.id`,
      priority: `${suppliers.name}.${suppliers.columns.priority}`,
      adapter: `${suppliers.name}.${suppliers.columns.adapter}`,
    });
  const byProduct = new Map();
  for (const { product, itemId, supplierId, priority, adapter } of rows) {
    if (!byProduct.has(product)) byProduct.set(product, []);
    byProduct.get(product).push({ item: { id: itemId }, supplier: { id: supplierId, priority, adapter } });
  }
  const selected = new Set();
  for (const [product, candidates] of byProduct) {
    if (KALYANCHIK_ADAPTERS.has(rankLinks(candidates)[0].supplier.adapter)) selected.add(product);
  }
  return selected;
};

const shipsFromKalyanchik = async (strapi, db, odIds) => {
  const ids = [...new Set(odIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return false;
  const documentIds = await productDocuments(strapi, db, ids);
  return (await kalyanchikDocuments(strapi, db, documentIds)).size > 0;
};

module.exports = { kalyanchikDocuments, shipsFromKalyanchik };
