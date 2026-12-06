"use strict";

const COMPANIONS = "api::companion-products.companion-products";
const MAX_COMPANIONS = 6;
const FIXED_KINDS = new Set(["hookah-full", "hookah-shaft", "tobacco", "coal"]);
const ACCESSORY = "accessory:";
const SHAFT_NAME_PREFIX = "шахта";

function productKind(product) {
  const category = product?.category?.name;
  if (category === "hookah") {
    const name = typeof product.name === "string" ? product.name.trim().toLowerCase() : "";
    return name.startsWith(SHAFT_NAME_PREFIX) ? "hookah-shaft" : "hookah-full";
  }
  if (category === "tobacco" || category === "coal") return category;
  if (category === "accessory" && product.type?.slugType) return ACCESSORY + product.type.slugType;
  return null;
}

function kindTypeSlug(kind) {
  if (typeof kind !== "string") return null;
  if (FIXED_KINDS.has(kind)) return "";
  if (!kind.startsWith(ACCESSORY)) return null;
  const slug = kind.slice(ACCESSORY.length);
  return slug && slug.length <= 200 && !/[\s/\\%?#]/.test(slug) ? slug : null;
}

module.exports = { COMPANIONS, MAX_COMPANIONS, productKind, kindTypeSlug };
