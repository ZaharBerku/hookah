"use strict";

const { createHash, timingSafeEqual } = require("node:crypto");
const { publishCatalog, readCatalogState } = require("./catalog-state");

const MAX_BODY_PRODUCTS = 200;

const digest = (value) => createHash("sha256").update(value).digest();

const hasBearerSecret = (authorization, secret) =>
  timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${secret}`));

const noStore = (ctx) => ctx.set("Cache-Control", "no-store");

const readSecret = (strapi) =>
  String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();

/**
 * Content API routes for the storefront: the current publication state for catalog readers
 * (API tokens that can read products) and a publication entry point for the storefront's own
 * refresh route, authenticated with the shared refresh secret.
 */
const registerStorefrontCatalogRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [
      {
        method: "GET",
        path: "/storefront/catalog-state",
        handler: async (ctx) => {
          noStore(ctx);
          if (ctx.state.auth?.strategy?.name !== "content-api-token") {
            ctx.status = 403;
            ctx.body = { error: "FORBIDDEN" };
            return;
          }
          ctx.body = await readCatalogState(strapi);
        },
        config: { auth: { scope: ["api::product.product.find"] } },
      },
      {
        method: "POST",
        path: "/storefront/catalog-publications",
        handler: async (ctx) => {
          noStore(ctx);
          const secret = readSecret(strapi);
          if (!secret) {
            ctx.status = 503;
            ctx.body = { error: "NOT_CONFIGURED" };
            return;
          }
          if (!hasBearerSecret(ctx.get("authorization"), secret)) {
            ctx.status = 401;
            ctx.body = { error: "UNAUTHORIZED" };
            return;
          }
          const body = ctx.request.body ?? {};
          const products = Array.isArray(body.products)
            ? body.products.slice(0, MAX_BODY_PRODUCTS + 1)
            : undefined;
          const { scope, state } = await publishCatalog(strapi, {
            all: body.all === true || !products,
            products,
          });
          ctx.body = { scope, state };
        },
        config: { auth: false },
      },
    ],
  });
};

module.exports = { hasBearerSecret, registerStorefrontCatalogRoutes };
