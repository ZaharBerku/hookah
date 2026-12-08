"use strict";

const { notifyStorefront, refreshStorefrontCoalesced } = require("./refresh");
const { productsOfDocument } = require("./product-scope");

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
          const documentId = ctx.request.body?.documentId;
          if (typeof documentId !== "string" || !documentId) {
            ctx.body = { data: await refreshStorefrontCoalesced(strapi, { reason: "an admin request" }) };
            return;
          }
          const products = await productsOfDocument(strapi, documentId);
          ctx.body = {
            data: products.length
              ? await notifyStorefront(strapi, { products, reason: "an admin request for one product" })
              : { ok: false, error: "NOT_PUBLISHED" },
          };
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
