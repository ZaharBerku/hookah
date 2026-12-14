"use strict";

const { errors } = require("@strapi/utils");

const { SUPPLIER_PRICE_RULE_UID } = require("../../../supplier-watch/content-types");
const { PRODUCT_UID, UPDATE, requestAbility, requireProductRights } = require("../../../supplier-watch/permissions");
const { TARGETS, cleanRule } = require("../../../supplier-watch/price-rules");
const { TARGET_LABELS, TARGET_UIDS, targetName } = require("../../../supplier-watch/price-rule-store");
const { cleanNote, isUniqueViolation, reject } = require("../../../supplier-watch/validation");
const { lockProducts } = require("../../supplier-own-stock/utils/document-middleware");

const ACTIONS = new Set(["create", "update", "clone", "delete"]);
const NAME_ACTIONS = new Set(["update", "publish", "unpublish", "discardDraft", "delete"]);
const VALUE_FIELDS = ["kind", "markupPercent", "markupAmount", "fixedPrice", "rounding"];
const DUPLICATE_CODE = "PRICE_RULE_DUPLICATE";
const UNIQUE_PATTERN = /supplier_price_rules/;

const rejectDuplicate = (target, documentId) =>
  reject("targetDocumentId", `This ${target ?? "target"} already has a price rule${documentId ? ` (${documentId})` : ""}; edit that entry instead`, {
    code: DUPLICATE_CODE,
  });

const NUMBER_FIELDS = new Set(["markupPercent", "markupAmount", "fixedPrice"]);
const valueOf = (field, value) => (value === null || value === undefined ? null : NUMBER_FIELDS.has(field) ? Number(value) : value);
const sameValues = (a, b) => VALUE_FIELDS.every((field) => valueOf(field, a[field]) === valueOf(field, b[field]));

const fieldOf = (message) => VALUE_FIELDS.find((field) => message.startsWith(field)) ?? "kind";

// A product rule needs the update permission on that product in every locale; a brand or type rule
// reprices many products, so it needs the update permission on products. Code outside a request is not limited.
const requireRuleRights = async (strapi, rules) => {
  const products = rules.filter((rule) => rule.target === "product").map((rule) => rule.targetDocumentId);
  await requireProductRights(
    strapi,
    products,
    (documentId) => `A price rule decides the price the supplier watch sets on product ${documentId}; this needs the update permission on that product in every locale`
  );
  if (!rules.some((rule) => rule.target !== "product")) return;
  const ctx = strapi.requestContext?.get?.();
  if (!ctx) return;
  const ability = await requestAbility(strapi, ctx);
  if (!(typeof ability?.can === "function" && ability.can(UPDATE, PRODUCT_UID) === true)) {
    throw new errors.ForbiddenError("A brand or type price rule decides the price of many products; this needs the update permission on products");
  }
};

const currentRule = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ select: ["target", "targetDocumentId", "note", ...VALUE_FIELDS], where: { documentId } });

const lockProductTargets = (strapi, trx, rules) =>
  lockProducts(strapi, trx, rules.filter((rule) => rule?.target === "product").map((rule) => rule.targetDocumentId));

const deleteRule = async (strapi, trx, documentId, next) => {
  const existing = documentId ? await currentRule(strapi, documentId) : null;
  if (!existing) return next();
  await requireRuleRights(strapi, [existing]);
  await lockProductTargets(strapi, trx, [existing]);
  return next();
};

const writeRule = async (strapi, trx, context, next) => {
  const { documentId } = context.params ?? {};
  if (context.action === "delete") return deleteRule(strapi, trx, documentId, next);
  const data = context.params.data ?? {};
  const existing = context.action === "create" || !documentId ? null : await currentRule(strapi, documentId);

  const target = data.target ?? existing?.target ?? "product";
  if (!TARGETS.includes(target)) reject("target", `target must be one of ${TARGETS.join(", ")}`);
  const rawId = data.targetDocumentId !== undefined ? data.targetDocumentId : existing?.targetDocumentId;
  const targetDocumentId = typeof rawId === "string" ? rawId.trim() : "";
  if (!targetDocumentId) reject("targetDocumentId", "A price rule needs the documentId of our product, brand or type");
  const rule = { target, targetDocumentId };
  await requireRuleRights(strapi, [rule, ...(existing ? [existing] : [])]);
  await lockProductTargets(strapi, trx, [rule, existing]);
  const name = await targetName(strapi, target, targetDocumentId);
  if (name === undefined) reject("targetDocumentId", `${TARGET_LABELS[target]} ${targetDocumentId} not found`);

  const where = { target, targetDocumentId };
  if (context.action === "update") where.documentId = { $ne: documentId };
  const clash = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ select: ["documentId"], where });
  if (clash) rejectDuplicate(target, clash.documentId);

  const merged = Object.fromEntries(VALUE_FIELDS.map((field) => [field, data[field] !== undefined ? data[field] : existing?.[field]]));
  const values = cleanRule(merged, (message) => reject(fieldOf(message), message));
  const note = data.note !== undefined ? { note: cleanNote(data.note, (message) => reject("note", message)) } : {};
  const moved = !existing || context.action === "clone" || existing.target !== target || existing.targetDocumentId !== targetDocumentId;
  const { valuesChangedAt, ...rest } = data;
  const stamp = moved || !sameValues(existing, values) ? { valuesChangedAt: new Date() } : {};
  context.params.data = { ...rest, ...rule, targetName: name, ...values, ...note, ...stamp };
  try {
    return await next();
  } catch (error) {
    if (isUniqueViolation(error, UNIQUE_PATTERN)) rejectDuplicate(target);
    throw error;
  }
};

/**
 * A price rule names one existing product, brand or type by documentId, at most once per target (unique
 * index), with valid values, and keeps the target's name for the admin list. Writing a product rule locks
 * the product's rows.
 */
const supplierPriceRuleMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_PRICE_RULE_UID || !ACTIONS.has(context.action)) return next();
  const run = () => strapi.db.transaction(({ trx }) => writeRule(strapi, trx, context, next));
  return strapi.db.inTransaction() ? strapi.db.savepoint(run) : run();
};

const TARGET_BY_UID = Object.fromEntries(Object.entries(TARGET_UIDS).map(([target, uid]) => [uid, target]));

/** A rule follows its target's name and goes with the target's last row. */
const priceRuleTargetMiddleware = (strapi) => async (context, next) => {
  const target = TARGET_BY_UID[context.uid];
  if (!target || !NAME_ACTIONS.has(context.action)) return next();
  const result = await next();
  const documentId = context.params?.documentId;
  if (!documentId) return result;
  const rule = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ select: ["id", "targetName"], where: { target, targetDocumentId: documentId } });
  if (!rule) return result;
  const name = await targetName(strapi, target, documentId);
  if (name === undefined) await strapi.db.query(SUPPLIER_PRICE_RULE_UID).delete({ where: { id: rule.id } });
  else if (name !== rule.targetName) await strapi.db.query(SUPPLIER_PRICE_RULE_UID).update({ where: { id: rule.id }, data: { targetName: name } });
  return result;
};

module.exports = { priceRuleTargetMiddleware, supplierPriceRuleMiddleware };
