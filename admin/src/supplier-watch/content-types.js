"use strict";

const { GROUP_SETTINGS_UID: SUPPLIER_WATCH_SETTINGS_UID } = require("../telegram/content-types");

const SUPPLIER_UID = "api::supplier.supplier";
const SUPPLIER_WATCH_UID = "api::supplier-watch.supplier-watch";
const SUPPLIER_ITEM_UID = "api::supplier-item.supplier-item";
const SUPPLIER_LINK_UID = "api::supplier-link.supplier-link";
const PRODUCT_UID = "api::product.product";
const SUPPLIER_OWN_STOCK_UID = "api::supplier-own-stock.supplier-own-stock";
const SUPPLIER_PRICE_RULE_UID = "api::supplier-price-rule.supplier-price-rule";
const BRAND_UID = "api::brand.brand";
const TYPE_UID = "api::type.type";
const SUPPLIER_WATCH_UIDS = [
  SUPPLIER_UID,
  SUPPLIER_WATCH_UID,
  SUPPLIER_ITEM_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_PRICE_RULE_UID,
];

module.exports = {
  BRAND_UID,
  PRODUCT_UID,
  TYPE_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_UID,
  SUPPLIER_ITEM_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_OWN_STOCK_UID,
  SUPPLIER_PRICE_RULE_UID,
  SUPPLIER_WATCH_UIDS,
};
