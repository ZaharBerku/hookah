"use strict";

const { errors } = require("@strapi/utils");

const { PRODUCT_UID } = require("./content-types");
const UPDATE = "plugin::content-manager.explorer.update";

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

// Checks every locale's draft the way the Content Manager does, so role conditions and locale limits apply.
const canUpdateProductDocument = async (strapi, userAbility, documentId) => {
  if (typeof userAbility?.can !== "function") return false;
  const contentManager = strapi.plugin("content-manager");
  const checker = contentManager.service("permission-checker").create({ userAbility, model: PRODUCT_UID });
  if (checker.cannot.update()) return false;
  const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["locale"], where: { documentId } });
  for (const locale of new Set(rows.map((row) => row.locale))) {
    const permissionQuery = await checker.sanitizedQuery.update({ locale });
    const populate = await contentManager.service("populate-builder")(PRODUCT_UID).populateFromQuery(permissionQuery).build();
    const version = await contentManager.service("document-manager").findOne(documentId, PRODUCT_UID, { populate, locale, status: "draft" });
    if (!version || checker.cannot.update(version)) return false;
  }
  return true;
};

// A request needs the update permission on every given product in every locale; code running outside a
// request is not limited.
const requireProductRights = async (strapi, documentIds, messageOf) => {
  const ctx = strapi.requestContext?.get?.();
  if (!ctx) return;
  const ability = await requestAbility(strapi, ctx);
  for (const documentId of new Set(documentIds.filter(Boolean))) {
    if (!(await canUpdateProductDocument(strapi, ability, documentId))) throw new errors.ForbiddenError(messageOf(documentId));
  }
};

module.exports = { PRODUCT_UID, UPDATE, canUpdateProductDocument, requestAbility, requireProductRights };
