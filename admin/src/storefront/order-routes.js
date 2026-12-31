"use strict";

const { hasBearerSecret } = require("./catalog-routes");
const { getStockItems } = require("../api/order/utils/order-stock");
const { ORDER_UID } = require("../api/order/utils/order-domain");
const { withOrderAccess } = require("../order-portal/types");
const { readCatalogState, stockChangeOfProducts } = require("./catalog-state");
const { publishOrderIntents } = require("./delivery");
const { deliverStorefront } = require("./refresh");

// The storefront waits for this answer, and it can do without the listings.
const LISTINGS_TIMEOUT_MS = 300;
const MAX_ORDER_ID = 2 ** 31 - 1;
const BUSY_ERROR_CODES = new Set(["55P03", "57014", "40P01"]);

const readSecret = (strapi) =>
  String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();

// The order's products as it holds them now and the listings they appear in, so the storefront need
// not refresh every other one; nothing when one of them is no longer published.
const orderListings = async (strapi, orderId) => {
  try {
    return await strapi.db.transaction(async ({ trx }) => {
      if (strapi.db.dialect.client === "postgres") {
        await trx.raw(`set local lock_timeout = ${LISTINGS_TIMEOUT_MS}`);
        await trx.raw(`set local statement_timeout = ${LISTINGS_TIMEOUT_MS}`);
      }
      const order = await withOrderAccess(() =>
        strapi.db.query(ORDER_UID).findOne({ select: ["order"], where: { id: orderId } })
      );
      const items = getStockItems(order?.order);
      if (!items.length) return {};
      const { products, lists, stockLists, stockProducts } = await stockChangeOfProducts(strapi, trx, items, {
        allPublished: true,
      });
      return lists?.length ? { products, lists, stockLists, stockProducts } : {};
    });
  } catch (error) {
    strapi.log.warn(`The listings of order ${orderId} could not be read: ${error?.message ?? error}`);
    return {};
  }
};

// Publishes the stock moves an order left waiting and answers with the state that covers them.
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
          ctx.body = { epoch, revision, ...(await orderListings(strapi, order)) };
        },
        config: { auth: false },
      },
    ],
  });
};

module.exports = { registerStorefrontOrderRoutes };
