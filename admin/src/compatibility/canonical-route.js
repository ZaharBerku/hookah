"use strict";

const { PRODUCT, eligibleProduct } = require("./rules");

const routePopulate = {
  category: { fields: ["name"] },
  brand: { fields: ["slug"] },
  type: { fields: ["slugType", "locale"] },
};

function validSegment(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 &&
    value !== "." && value !== ".." && !/[/\\%?#\x00-\x1f\x7f]/.test(value);
}

function canonicalRouteProblem(target, uk, eligible = eligibleProduct) {
  if (!uk) return { reason: "noUkPublication", field: "name" };
  if (!target.name) return { reason: "noName", field: "name" };
  if (!eligible(uk) || uk.category.name !== target.category?.name)
    return { reason: "routeCategory", field: "category" };
  if (!target.compositeId || !uk.compositeId || uk.compositeId !== target.compositeId)
    return { reason: "routeId", field: "compositeId" };
  if (!validSegment(uk.compositeId)) return { reason: "invalidRouteId", field: "compositeId" };
  if (!uk.brand?.slug || !target.brand?.slug) return { reason: "noRouteBrand", field: "brand" };
  if (!validSegment(uk.brand.slug) || !validSegment(target.brand.slug)) return { reason: "invalidRouteBrand", field: "brand" };
  if (uk.brand.slug !== target.brand.slug) return { reason: "differentRouteBrand", field: "brand" };
  if (uk.category.name !== "hookah" && uk.category.name !== "tobacco") {
    if (!uk.type?.slugType || !target.type?.slugType) return { reason: "noRouteType", field: "type" };
    if (!validSegment(uk.type.slugType) || !validSegment(target.type.slugType)) return { reason: "invalidRouteType", field: "type" };
    if (uk.type.slugType !== target.type.slugType) return { reason: "differentRouteType", field: "type" };
  }
  return null;
}

function readCanonicalRoutes(strapi, ids) {
  return strapi.documents(PRODUCT).findMany({
    locale: "uk",
    status: "published",
    filters: { documentId: { $in: ids } },
    limit: ids.length,
    fields: ["compositeId"],
    populate: routePopulate,
  });
}

module.exports = { canonicalRouteProblem, readCanonicalRoutes, routePopulate };
