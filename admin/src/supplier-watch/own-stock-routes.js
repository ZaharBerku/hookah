"use strict";

const { SUPPLIER_ITEM_UID } = require("./content-types");
const { OwnStockRefusal, ownStockFlag, setOwnStock } = require("./own-stock");
const { PRODUCT_UID, UPDATE, canUpdateProductDocument } = require("./permissions");

const READ = "plugin::content-manager.explorer.read";

// Marking needs what supplier_watch_own_stock needs: updating supplier items and the product in every locale.
const canMark = async (strapi, ability, documentId) =>
  typeof ability?.can === "function" && ability.can(UPDATE, SUPPLIER_ITEM_UID) === true && (await canUpdateProductDocument(strapi, ability, documentId));

const respond = async (ctx, work) => {
  try {
    ctx.body = { data: await work() };
  } catch (error) {
    if (!(error instanceof OwnStockRefusal)) throw error;
    const missing = /not found/.test(error.message);
    ctx.status = missing ? 404 : 400;
    ctx.body = { error: { code: missing ? "NOT_FOUND" : "INVALID", message: error.message } };
  }
};

/** Admin API only: reads and sets the own stock mark of a product from its edit screen, without the product's details. */
const registerOwnStockRoutes = (strapi) => {
  strapi.server.routes({
    type: "admin",
    prefix: "/supplier-watch",
    routes: [
      {
        method: "GET",
        path: "/own-stock/:documentId",
        handler: (ctx) =>
          respond(ctx, async () => {
            const { documentId } = ctx.params;
            return { ...(await ownStockFlag(strapi, documentId)), canChange: await canMark(strapi, ctx.state.userAbility, documentId) };
          }),
        config: {
          policies: ["admin::isAuthenticatedAdmin", { name: "admin::hasPermissions", config: { actions: [[READ, PRODUCT_UID]] } }],
        },
      },
      {
        method: "PUT",
        path: "/own-stock/:documentId",
        handler: async (ctx) => {
          const { documentId } = ctx.params;
          if (!(await canMark(strapi, ctx.state.userAbility, documentId))) {
            ctx.status = 403;
            ctx.body = { error: { code: "FORBIDDEN", message: "This needs the update permission on supplier items and on this product in every locale" } };
            return;
          }
          const body = ctx.request.body ?? {};
          await respond(ctx, async () => {
            const { ownStock, note, changed } = await setOwnStock(strapi, { product: documentId, ownStock: body.ownStock, note: body.note });
            return { ownStock, note, changed, canChange: true };
          });
        },
        config: {
          policies: ["admin::isAuthenticatedAdmin", { name: "admin::hasPermissions", config: { actions: [[UPDATE, PRODUCT_UID]] } }],
        },
      },
    ],
  });
};

module.exports = { registerOwnStockRoutes };
