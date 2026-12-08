"use strict";

const { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair } = require("./rules");
const { routePopulate } = require("./canonical-route");

async function readPublishedParts(strapi, sourceFilter, locale) {
  if (!sourceFilter || !["uk", "ru"].includes(locale)) return [];
  const source = await strapi.documents(PRODUCT).findFirst({
    filters: typeof sourceFilter === "string" ? { documentId: sourceFilter } : sourceFilter,
    locale,
    status: "published",
    fields: ["compatibilitySetRef", "odId"],
    populate: { category: { fields: ["name"] } },
  });
  if (!source?.compatibilitySetRef || !eligibleProduct(source)) return [];
  const set = await strapi.documents(SET).findOne({
    documentId: source.compatibilitySetRef,
    status: "published",
    fields: ["documentId"],
    populate: { items: { fields: ["targetDocumentId", "fitUk", "fitRu"] } },
  });
  const items = set?.items?.slice(0, MAX_ITEMS) ?? [];
  const ids = items.map((item) => item.targetDocumentId).filter(Boolean);
  if (!ids.length) return [];
  const targets = await strapi.documents(PRODUCT).findMany({
    locale,
    status: "published",
    filters: { documentId: { $in: ids } },
    limit: MAX_ITEMS,
    fields: ["name", "odId", "compositeId", "numberOf", "price", "discount"],
    populate: {
      ...routePopulate,
      previewImage: { fields: ["url", "alternativeText", "formats", "updatedAt"] },
    },
  });
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const target = targets.find((product) => product.documentId === item.targetDocumentId);
    const fit = (locale === "uk" ? item.fitUk : item.fitRu)?.trim();
    if (!eligiblePair(source, target) || !fit || fit.length > 100) continue;
    const sku = target.odId ?? target.documentId;
    if (seen.has(sku)) continue;
    seen.add(sku);
    result.push({ target, fit });
  }
  return result;
}

module.exports = { readPublishedParts };
