"use strict";

const { PRODUCT, eligibleProduct } = require("./rules");

const routePopulate = {
  category: { fields: ["name"] },
  brand: { fields: ["slug"] },
  type: { fields: ["slugType"] },
};

function canonicalRouteProblem(target, uk) {
  if (!uk) return { reason: "noUkPublication", field: "name" };
  if (!target.name) return { reason: "noName", field: "name" };
  if (!eligibleProduct(uk) || uk.category.name !== target.category?.name)
    return { reason: "routeCategory", field: "category" };
  if (!target.compositeId || !uk.compositeId || uk.compositeId !== target.compositeId)
    return { reason: "routeId", field: "compositeId" };
  if (!uk.brand?.slug || !target.brand?.slug) return { reason: "noRouteBrand", field: "brand" };
  if (uk.brand.slug !== target.brand.slug) return { reason: "differentRouteBrand", field: "brand" };
  if (uk.category.name !== "hookah") {
    if (!uk.type?.slugType || !target.type?.slugType) return { reason: "noRouteType", field: "type" };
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
