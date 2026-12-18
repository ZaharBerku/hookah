"use strict";

const { createHmac } = require("node:crypto");
const { PRODUCT } = require("./rules");

const signVersion = (strapi, value) =>
  createHmac("sha256", strapi.config.get("admin.auth.secret")).update(value).digest("hex");
const assignmentVersion = (strapi, documentId, ref) => signVersion(strapi, JSON.stringify([documentId, ref ?? null]));

const ignored = new Set([
  "createdAt", "updatedAt", "publishedAt", "createdBy", "updatedBy", "localizations", "numberOf", "stockBase",
  "ratingAverage", "ratingCount",
]);

function contentProjection(strapi, uid) {
  const select = ["id"];
  const populate = {};
  for (const [name, attr] of Object.entries(strapi.getModel(uid).attributes)) {
    if (ignored.has(name) || attr.unstable_virtual) continue;
    if (attr.type === "component") populate[name] = contentProjection(strapi, attr.component);
    else if (attr.type === "dynamiczone") {
      populate[name] = { on: Object.fromEntries(attr.components.map((key) => [key, contentProjection(strapi, key)])) };
    } else if (attr.type === "relation" || attr.type === "media") populate[name] = { select: ["id"] };
    else select.push(name);
  }
  return { select, populate };
}

async function productContentVersion(strapi, draft) {
  const row = await strapi.db.query(PRODUCT).findOne({
    where: { id: draft.id, updatedAt: draft.updatedAt },
    ...contentProjection(strapi, PRODUCT),
  });
  if (!row) return undefined;
  const content = JSON.stringify(row, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value
  );
  return signVersion(strapi, content);
}

const conflict = (ctx) => ctx.throw(409, "The draft has changed. Reload the entry and review your changes.");

async function checkEditorVersion(strapi, { uid, action, params }, draft, siblings = []) {
  const ctx = strapi.requestContext.get();
  const expected = ctx?.state.compatibilityDraftVersion;
  if (expected === undefined || ctx.params.model !== uid || ctx.params.id !== params.documentId) return;
  const updatedAt = expected?.updatedAt ?? expected;
  if (expected?.missing === true) {
    if (draft) conflict(ctx);
    const proposed = params.data?.compatibilitySetRef;
    if (uid === PRODUCT && proposed !== undefined) {
      for (const row of siblings) {
        if (row.publishedAt || row.compatibilitySetRef === proposed) continue;
        if (assignmentVersion(strapi, params.documentId, row.compatibilitySetRef) !== expected.assignmentVersion) conflict(ctx);
      }
    }
  } else if (!draft || new Date(draft.updatedAt).toISOString() !== updatedAt) {
    // Stock has its own merge and conflict rules. All other persisted form content must still match.
    const allowStockChange = draft && uid === PRODUCT && action === "update" && typeof expected?.content === "string";
    if (!allowStockChange || expected.content !== await productContentVersion(strapi, draft)) conflict(ctx);
  }
  // A combined Save and Publish has already checked this baseline in its outer transaction.
  delete ctx.state.compatibilityDraftVersion;
}

module.exports = { assignmentVersion, productContentVersion, checkEditorVersion, conflict };
