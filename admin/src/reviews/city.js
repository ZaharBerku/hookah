"use strict";

const { STATUS } = require("../api/order/utils/order-domain");
const { REVIEW_UID } = require("./content-types");
const { cities, prefixes } = require("./city-localities.json");

const SECTIONS = {
  hookah: { category: { name: "hookah" } },
  swipe: { category: { name: "tobacco" }, brand: { slug: "swipe" } },
  pod: { category: { name: "pod" }, type: { slugType: "pod-systemy" } },
  bong: { category: { name: "bong" }, type: { slugType: "bonhy" } },
  coal: { category: { name: "coal" } },
};

const withoutPrefix = (part) => {
  const prefix = prefixes.find((prefix) => part.startsWith(prefix));
  return prefix ? part.slice(prefix.length).trim() : undefined;
};

const locality = (value, scanForPrefix = false) => {
  const [first, ...rest] = value?.toLowerCase().split(/[,():]/u).map((part) => part.trim()) ?? [""];
  return withoutPrefix(first) ?? ((scanForPrefix && rest.map(withoutPrefix).find(Boolean)) || first);
};

const PAGE_SIZE = 50;
const DISPLAY_LIMIT = 5;

async function cityReviews(strapi, { section, city, locale }) {
  if (!Object.hasOwn(cities, city) || !Object.hasOwn(SECTIONS, section)) return [];
  if (locale !== "uk" && locale !== "ru") return [];

  const names = cities[city].map((name) => name.toLowerCase());
  const where = {
    $or: [{ hidden: false }, { hidden: { $null: true } }],
    order: {
      $and: [
        { orderStatus: STATUS.done },
        {
          $or: cities[city].flatMap((name) => [
            { address: { $containsi: name } },
            { department: { $containsi: name } },
          ]),
        },
      ],
    },
  };
  const result = [];
  for (let offset = 0; result.length < DISPLAY_LIMIT; offset += PAGE_SIZE) {
    const rows = await strapi.db.query(REVIEW_UID).findMany({
      where,
      select: ["id", "rating", "text", "firstName", "productOdId"],
      populate: { order: { select: ["address", "department"] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      offset,
      limit: PAGE_SIZE,
    });
    const matches = rows.filter(({ order }) =>
      names.includes(locality(order?.address) || locality(order?.department, true))
    );
    if (matches.length) {
      const products = await strapi.db.query("api::product.product").findMany({
        where: {
          ...SECTIONS[section],
          odId: { $in: matches.map(({ productOdId }) => productOdId) },
          locale,
          publishedAt: { $notNull: true },
        },
        select: ["odId", "name"],
        orderBy: { id: "asc" },
      });
      const namesByProduct = new Map(products.map(({ odId, name }) => [odId, name]));
      for (const { id, rating, text, firstName, productOdId } of matches) {
        const product = namesByProduct.get(productOdId);
        if (product) result.push({ id, rating, text, firstName, product });
        if (result.length === DISPLAY_LIMIT) break;
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return result;
}

module.exports = { cityReviews };
