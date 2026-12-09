"use strict";

const { errors } = require("@strapi/utils");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("../../../supplier-watch/content-types");

const PRODUCT_UID = "api::product.product";
const UPDATE = "plugin::content-manager.explorer.update";

/** A supplier with items cannot be deleted, so no item is left without its supplier. */
const supplierDeleteGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_UID || context.action !== "delete" || !context.params?.documentId) return next();
  const count = await strapi.db.query(SUPPLIER_ITEM_UID).count({
    where: { supplier: { documentId: context.params.documentId } },
  });
  if (count > 0) {
    throw new errors.ValidationError(`This supplier still has ${count} supplier items; delete them before the supplier`);
  }
  return next();
};

const bearerToken = (ctx) => {
  const [scheme, token, ...rest] = String(ctx.request?.header?.authorization ?? "").trim().split(/\s+/);
  return scheme?.toLowerCase() === "bearer" && token && rest.length === 0 ? token : null;
};

// MCP requests keep their ability in the MCP session, not on ctx.state, so their token is read again.
const requestAbility = async (strapi, ctx) => {
  if (ctx.state?.userAbility) return ctx.state.userAbility;
  const token = ctx.state?.auditSource === "mcp" ? bearerToken(ctx) : null;
  if (!token) return null;
  const result = await strapi.admin.services["api-token-admin"].authenticateAdminToken(token);
  return result?.authenticated ? result.ability : null;
};

const resultingMode = async (strapi, context) => {
  const data = context.params?.data ?? {};
  if (Object.hasOwn(data, "mode")) return data.mode;
  if (context.action === "create" || !context.params?.documentId) return null;
  const current = await strapi.db.query(SUPPLIER_UID).findOne({ select: ["mode"], where: { documentId: context.params.documentId } });
  return current?.mode ?? null;
};

// A supplier in `apply` mode writes product prices and stock, so only a requester who can update products
// may create, switch or edit one. Code running outside a request is not limited.
const supplierApplyModeGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_UID || !["create", "update"].includes(context.action)) return next();
  const ctx = strapi.requestContext?.get?.();
  if (!ctx || (await resultingMode(strapi, context)) !== "apply") return next();
  const ability = await requestAbility(strapi, ctx);
  if (typeof ability?.can !== "function" || ability.can(UPDATE, PRODUCT_UID) !== true) {
    throw new errors.ForbiddenError("A supplier in apply mode writes product prices and stock; this needs the update permission on products");
  }
  return next();
};

module.exports = { supplierApplyModeGuardMiddleware, supplierDeleteGuardMiddleware };
