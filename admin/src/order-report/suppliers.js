"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-stock");

const PRODUCT_UID = "api::product.product";
const SUPPLIER_LINK_UID = "api::supplier-link.supplier-link";
const SUPPLIER_ITEM_UID = "api::supplier-item.supplier-item";
const SUPPLIER_UID = "api::supplier.supplier";
const OWN_STOCK_UID = "api::supplier-own-stock.supplier-own-stock";
const KALYANCHIK_ADAPTERS = new Set(["kalyanchik-opt", "kalyanchik-retail"]);
const DEFAULT_PRIORITY = 100;

const joinOf = (strapi, uid, attribute) => {
  const join = strapi.db.metadata.get(uid).attributes[attribute].joinTable;
  return { name: join.name, schema: strapi.db.getSchemaName?.(), from: join.joinColumn.name, to: join.inverseJoinColumn.name };
};

const productDocuments = async (strapi, db, odIds) => {
  const products = getTable(strapi, PRODUCT_UID, ["odId", "documentId"]);
  const rows = await tableOf(db, products)
    .whereIn(products.columns.odId, odIds)
    .distinct(products.columns.odId, products.columns.documentId);
  return rows.map((row) => row[products.columns.documentId]);
};

const ownStock = async (strapi, db, documentIds) => {
  const marks = getTable(strapi, OWN_STOCK_UID, ["product"]);
  const rows = await tableOf(db, marks).whereIn(marks.columns.product, documentIds).select(marks.columns.product);
  return new Set(rows.map((row) => row[marks.columns.product]));
};

// Every link of the products with its item id and its supplier's id, adapter and priority.
const supplierLinks = async (strapi, db, documentIds) => {
  const links = getTable(strapi, SUPPLIER_LINK_UID, ["product"]);
  const suppliers = getTable(strapi, SUPPLIER_UID, ["adapter", "priority"]);
  const linkItem = joinOf(strapi, SUPPLIER_LINK_UID, "supplierItem");
  const itemSupplier = joinOf(strapi, SUPPLIER_ITEM_UID, "supplier");
  const linkRows = await tableOf(db, links).whereIn(links.columns.product, documentIds).select("id", links.columns.product);
  if (linkRows.length === 0) return [];
  const itemRows = await tableOf(db, linkItem).whereIn(linkItem.from, linkRows.map((row) => row.id)).select(linkItem.from, linkItem.to);
  const itemIds = [...new Set(itemRows.map((row) => row[linkItem.to]))];
  const supplierRows = itemIds.length
    ? await tableOf(db, itemSupplier).whereIn(itemSupplier.from, itemIds).select(itemSupplier.from, itemSupplier.to)
    : [];
  const supplierIds = [...new Set(supplierRows.map((row) => row[itemSupplier.to]))];
  const supplierData = supplierIds.length
    ? await tableOf(db, suppliers).whereIn("id", supplierIds).select("id", suppliers.columns.adapter, suppliers.columns.priority)
    : [];
  const itemOfLink = new Map(itemRows.map((row) => [row[linkItem.from], row[linkItem.to]]));
  const supplierOfItem = new Map(supplierRows.map((row) => [row[itemSupplier.from], row[itemSupplier.to]]));
  const supplierById = new Map(supplierData.map((row) => [row.id, row]));
  return linkRows.flatMap((link) => {
    const itemId = itemOfLink.get(link.id);
    const supplier = supplierById.get(supplierOfItem.get(itemId));
    if (!supplier) return [];
    const priority = Number(supplier[suppliers.columns.priority]);
    return [
      {
        product: link[links.columns.product],
        itemId,
        supplierId: supplier.id,
        adapter: supplier[suppliers.columns.adapter],
        priority: Number.isInteger(priority) ? priority : DEFAULT_PRIORITY,
      },
    ];
  });
};

// The same order the supplier watch ranks links in: lower priority, then the older supplier, then the older item.
const bestLink = (links) =>
  [...links].sort((a, b) => a.priority - b.priority || a.supplierId - b.supplierId || a.itemId - b.itemId)[0];

/** Whether any of the products (by odId) is shipped by Kalyanchik: not our own stock and its best-ranked link goes there. */
const shipsFromKalyanchik = async (strapi, db, odIds) => {
  const ids = [...new Set(odIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return false;
  const documentIds = await productDocuments(strapi, db, ids);
  if (documentIds.length === 0) return false;
  const marked = await ownStock(strapi, db, documentIds);
  const candidates = documentIds.filter((documentId) => !marked.has(documentId));
  if (candidates.length === 0) return false;
  const byProduct = new Map();
  for (const link of await supplierLinks(strapi, db, candidates)) {
    byProduct.set(link.product, [...(byProduct.get(link.product) ?? []), link]);
  }
  return [...byProduct.values()].some((links) => KALYANCHIK_ADAPTERS.has(bestLink(links).adapter));
};

module.exports = { shipsFromKalyanchik };
