"use strict";

const { refreshStorefrontCoalesced } = require("./refresh");

const routeModels = new Set([
  "api::brand.brand",
  "api::category.category",
  "api::type.type",
  "api::subtype.subtype",
  "api::bong.bong",
  "api::pod.pod",
  "api::filter.filter",
]);
const publications = new Set(["publish", "unpublish", "delete"]);

const routeRefreshMiddleware = (strapi) => async ({ uid, action, params }, next) => {
  if (!routeModels.has(uid)) return next();
  const publishing = (action === "create" || action === "update") && params.status === "published";
  if (!publishing && !publications.has(action)) return next();

  return strapi.db.transaction(async ({ onCommit }) => {
    let liveIds;
    if (action === "delete") {
      // A projected delete can return both drafts and publications without their timestamps.
      const live = await strapi.db.query(uid).findMany({
        where: { documentId: params.documentId, publishedAt: { $notNull: true } },
        select: ["id"],
      });
      liveIds = new Set(live.map((row) => row.id));
    }
    const result = await next();
    const changed = result?.entries
      ? result.entries.some((row) => !liveIds || row.publishedAt || liveIds.has(row.id))
      : Boolean(result);
    if (changed) onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a catalog route change" }));
    return result;
  });
};

module.exports = { routeRefreshMiddleware };
