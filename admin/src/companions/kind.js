"use strict";

const COMPANIONS = "api::companion-products.companion-products";
const MAX_COMPANIONS = 6;
const FIXED_KINDS = new Set(["hookah-full", "hookah-shaft", "tobacco", "coal"]);
const ACCESSORY = "accessory:";
const SHAFT_NAME_PREFIX = "шахта";
const text = require("./translations.uk.json");

const LIST_TITLE = text.listTitle;
const FIXED_LABELS = text.kinds;
const ACCESSORY_LABEL = text.accessoryPrefix;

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

async function accessoryTypeNames(strapi) {
  const rows = await strapi.db.query("api::type.type").findMany({
    where: {
      locale: "uk",
      slugType: { $notNull: true },
      $or: [{ categories: { name: "accessory" } }, { products: { category: { name: "accessory" } } }],
    },
    select: ["slugType", "name"],
    orderBy: { name: "asc" },
  });
  return new Map(rows.map((row) => [row.slugType, row.name || row.slugType]));
}

function kindLabel(kind, typeNames) {
  if (FIXED_LABELS[kind]) return FIXED_LABELS[kind];
  const slug = kindTypeSlug(kind);
  return slug ? ACCESSORY_LABEL + (typeNames.get(slug) ?? slug) : kind ?? "";
}

async function kindOptions(strapi) {
  const typeNames = await accessoryTypeNames(strapi);
  return [
    ...Object.entries(FIXED_LABELS).map(([value, label]) => ({ value, label })),
    ...[...typeNames].map(([slug, name]) => ({ value: ACCESSORY + slug, label: ACCESSORY_LABEL + name })),
  ];
}

module.exports = {
  COMPANIONS,
  MAX_COMPANIONS,
  LIST_TITLE,
  productKind,
  kindTypeSlug,
  kindLabel,
  kindOptions,
  accessoryTypeNames,
};
