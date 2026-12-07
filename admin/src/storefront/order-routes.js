"use strict";

const { hasBearerSecret } = require("./catalog-routes");
const { readCatalogState } = require("./catalog-state");
const { publishOrderIntents } = require("./delivery");
const { deliverStorefront } = require("./refresh");

const MAX_ORDER_ID = 2 ** 31 - 1;
const BUSY_ERROR_CODES = new Set(["55P03", "57014", "40P01"]);

const readSecret = (strapi) =>
  String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();

/**
 * Content API route for the storefront that accepted an order, authenticated with the shared refresh
 * secret: it publishes the stock moves the order left waiting and answers with the publication state
 * that covers them, without a publication of its own.
 */
const registerStorefrontOrderRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [
      {
        method: "POST",
        path: "/storefront/order-publications",
        handler: async (ctx) => {
          ctx.set("Cache-Control", "no-store");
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
          const order = ctx.request.body?.order;
          if (!Number.isInteger(order) || order < 1 || order > MAX_ORDER_ID) {
            ctx.status = 400;
            ctx.body = { error: "INVALID_ORDER" };
            return;
          }
          let published;
          try {
            published = await publishOrderIntents(strapi, order);
          } catch (error) {
            if (!BUSY_ERROR_CODES.has(error?.code)) throw error;
            ctx.status = 503;
            ctx.set("Retry-After", "1");
            ctx.body = { error: "BUSY" };
            return;
          }
          if (published) deliverStorefront(strapi, { reason: "an order publication" });
          const { epoch, revision } = await readCatalogState(strapi);
          ctx.body = { epoch, revision };
        },
        config: { auth: false },
      },
    ],
  });
};

module.exports = { registerStorefrontOrderRoutes };
