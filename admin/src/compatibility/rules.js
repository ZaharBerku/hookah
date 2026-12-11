"use strict";

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const MAX_ITEMS = 4;
const categories = new Set(["accessory", "hookah", "coal", "bong", "pod"]);
const eligibleProduct = (product) => categories.has(product?.category?.name);
const eligiblePair = (source, target) =>
  eligibleProduct(source) &&
  eligibleProduct(target) &&
  Boolean(target.documentId) &&
  (source.category?.name === "pod") === (target.category?.name === "pod") &&
  source.documentId !== target.documentId &&
  (source.odId == null || source.odId !== target.odId);

module.exports = { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair };
