"use strict";

const { SUPPLIER_ITEM_UID } = require("./content-types");
const { PRODUCT_UID, UPDATE, canUpdateProductDocument } = require("./permissions");
const { PriceRuleRefusal } = require("./price-rules");
const { priceRuleStatus, setPriceRule } = require("./price-rule-store");

const READ = "plugin::content-manager.explorer.read";

// Like the own stock mark: the update permission on supplier items and on the product in every locale.
const canChange = async (strapi, ability, documentId) =>
  typeof ability?.can === "function" && ability.can(UPDATE, SUPPLIER_ITEM_UID) === true && (await canUpdateProductDocument(strapi, ability, documentId));

const ruleView = (rule) =>
  rule
    ? {
        target: rule.target,
        targetDocumentId: rule.targetDocumentId,
        targetName: rule.targetName,
        kind: rule.kind,
        markupPercent: rule.markupPercent,
        markupAmount: rule.markupAmount,
        fixedPrice: rule.fixedPrice,
        rounding: rule.rounding,
      }
    : null;

const view = (status) => ({ rule: ruleView(status.rule), note: status.note, inherited: ruleView(status.inherited) });

const respond = async (ctx, work) => {
  try {
    ctx.body = { data: await work() };
  } catch (error) {
    if (!(error instanceof PriceRuleRefusal)) throw error;
    const missing = /not found/.test(error.message);
    ctx.status = missing ? 404 : 400;
    ctx.body = { error: { code: missing ? "NOT_FOUND" : "INVALID", message: error.message } };
  }
};

/** Admin API only: reads and sets the price rule of a product from its edit screen. */
const registerPriceRuleRoutes = (strapi) => {
  strapi.server.routes({
    type: "admin",
    prefix: "/supplier-watch",
    routes: [
      {
        method: "GET",
        path: "/price-rule/:documentId",
        handler: (ctx) =>
          respond(ctx, async () => {
            const { documentId } = ctx.params;
            const status = await priceRuleStatus(strapi, { target: "product", documentId });
            return { ...view(status), canChange: await canChange(strapi, ctx.state.userAbility, documentId) };
          }),
        config: {
          policies: ["admin::isAuthenticatedAdmin", { name: "admin::hasPermissions", config: { actions: [[READ, PRODUCT_UID]] } }],
        },
      },
      {
        method: "PUT",
        path: "/price-rule/:documentId",
        handler: async (ctx) => {
          const { documentId } = ctx.params;
          if (!(await canChange(strapi, ctx.state.userAbility, documentId))) {
            ctx.status = 403;
            ctx.body = { error: { code: "FORBIDDEN", message: "This needs the update permission on supplier items and on this product in every locale" } };
            return;
          }
          const body = ctx.request.body ?? {};
          await respond(ctx, async () => {
            const status = await setPriceRule(strapi, { target: "product", documentId, rule: body.rule === undefined ? null : body.rule, note: body.note });
            return { ...view(status), changed: status.changed, canChange: true };
          });
        },
        config: {
          policies: ["admin::isAuthenticatedAdmin", { name: "admin::hasPermissions", config: { actions: [[UPDATE, PRODUCT_UID]] } }],
        },
      },
    ],
  });
};

module.exports = { registerPriceRuleRoutes };
