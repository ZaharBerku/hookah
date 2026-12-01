"use strict";

const { refreshStorefrontCoalesced } = require("./refresh");

const PRODUCT_UID = "api::product.product";
const REFRESH_PERMISSION = ["plugin::content-manager.explorer.update", PRODUCT_UID];

/** Admin API only (admin session or admin token), never the content API. */
const registerStorefrontRefreshRoute = (strapi) => {
  strapi.server.routes({
    type: "admin",
    prefix: "/storefront",
    routes: [
      {
        method: "POST",
        path: "/refresh",
        handler: async (ctx) => {
          ctx.body = { data: await refreshStorefrontCoalesced(strapi, { reason: "an admin request" }) };
        },
        config: {
          policies: [
            "admin::isAuthenticatedAdmin",
            { name: "admin::hasPermissions", config: { actions: [REFRESH_PERMISSION] } },
          ],
        },
      },
    ],
  });
};

module.exports = { REFRESH_PERMISSION, registerStorefrontRefreshRoute };
