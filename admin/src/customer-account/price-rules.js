"use strict";

const { runTransaction } = require("../database/transaction");
const { enabled: portalEnabled } = require("../order-portal/types");
const { AccountError, CUSTOMER, USER, PRICE_RULE, enabled } = require("./types");
const { canChangePrice } = require("./price-permissions.mjs");
const { auditPrice } = require("./audit");
const { allowedCategories, matchesCategory, validRule } = require("./eligibility");

const invalid = () => new AccountError(400, "INVALID_INPUT");
const changed = () => new AccountError(409, "PRICE_RULE_CHANGED");
const forbidden = () => new AccountError(403, "FORBIDDEN");
const empty = () => ({ mode: "off", percent: 0, scope: "all", categories: [], version: 0 });

async function getPriceRule(strapi, customerId) {
  if (typeof customerId !== "string" || !customerId) throw invalid();
  const saved = await strapi.db.query(PRICE_RULE).findOne({ where: { customerId } });
  if (!saved) return empty();
  const { mode, percent, scope, categories, version } = saved;
  return { mode, percent, scope, categories, version };
}

async function activeBuyer({ strapi, staffId, canRead }, customerId, trx) {
  if (!staffId || !canRead) throw forbidden();
  if (typeof customerId !== "string" || !customerId) throw invalid();
  const { attributes, tableName } = strapi.db.metadata.get(CUSTOMER);
  const query = (trx ?? strapi.db.connection)({ c: tableName })
    .join({ u: strapi.db.metadata.get(USER).tableName }, "u.id", "c.user_id")
    .where({ "c.customer_id": customerId, "u.confirmed": true, "u.blocked": false })
    .first({ customerId: "c.customer_id", email: "u.email", name: "c.name", lastName: "c.last_name",
      phone: "c." + attributes.phoneE164.columnName });
  // Account closure and email changes also take the user lock before making changes.
  const buyer = await (trx ? query.forUpdate("u") : query);
  if (!buyer) throw changed();
  return buyer;
}

async function priceCard(manager, customerId) {
  const { strapi, canPercent, canAtCost } = manager;
  const customer = await activeBuyer(manager, customerId);
  const [rule, categories] = await Promise.all([getPriceRule(strapi, customerId), allowedCategories(strapi)]);
  return { customer, rule, categories, canPercent, canAtCost };
}

function terms(input) {
  const { mode, percent, scope, categories } = input;
  if (!["off", "percent", "at_cost"].includes(mode) ||
    (mode === "percent" && (!Number.isInteger(percent) || percent < 0 || percent > 99)) ||
    !["all", "categories"].includes(scope) || !Array.isArray(categories) ||
    (scope === "all") !== (categories.length === 0) ||
    categories.some((item) => typeof item?.documentId !== "string" || typeof item.name !== "string") ||
    new Set(categories.map((item) => item.documentId)).size !== categories.length) throw invalid();
  return {
    mode: mode === "percent" && percent === 0 ? "off" : mode,
    percent: mode === "percent" ? percent : 0,
    scope, categories,
  };
}

async function setPriceRule(manager, customerId, expectedVersion, input) {
  const { strapi, canPercent, canAtCost } = manager;
  if (!canPercent && !canAtCost) throw forbidden();
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof input?.email !== "string") throw invalid();
  return runTransaction(strapi, async (trx) => {
    const customer = await activeBuyer(manager, customerId, trx);
    const previous = await getPriceRule(strapi, customerId);
    if (previous.version !== expectedVersion || customer.email !== input.email.trim().toLowerCase()) throw changed();
    const next = { ...terms(input), version: previous.version + 1 };
    if (!canChangePrice(manager, previous.mode, next.mode)) throw forbidden();
    if (next.scope === "categories") {
      const choices = await allowedCategories(strapi);
      next.categories = next.categories.map((category) => {
        const current = choices.find((item) => matchesCategory(item, category));
        if (!current) throw changed();
        return current;
      });
    }
    const rules = strapi.db.query(PRICE_RULE);
    if (previous.version) await rules.update({ where: { customerId }, data: { ...next } });
    else await rules.create({ data: { ...next, customerId } });
    await auditPrice(manager, { customerId }, previous, next);
    return next;
  });
}

async function removePriceRule(actor) {
  const { strapi, customerId } = actor;
  const previous = await getPriceRule(strapi, customerId);
  if (!previous.version) return;
  await strapi.db.query(PRICE_RULE).delete({ where: { customerId } });
  await auditPrice(actor, { customerId }, previous, null, "account_closed");
}

async function activeRule({ strapi, customerId }) {
  if (!customerId) return null;
  const { percentEnabled, atCostEnabled } = strapi.config.get("customer-account");
  if ((!percentEnabled && !atCostEnabled) || !enabled(strapi) || !portalEnabled(strapi)) return null;
  const rule = await getPriceRule(strapi, customerId);
  if (!validRule(rule) || !(rule.mode === "percent" ? percentEnabled : atCostEnabled)) return null;
  const { scope } = rule;
  const categories = scope === "all" ? [] : (await allowedCategories(strapi))
    .filter((category) => rule.categories.some((item) => matchesCategory(category, item)));
  if (scope === "categories" && !categories.length) return null;
  return { ...rule, categories };
}

async function readBenefit(strapi, customerId) {
  const rule = await activeRule({ strapi, customerId });
  if (!rule) return null;
  const { scope } = rule;
  const categories = rule.categories.map((item) => item.name);
  return rule.mode === "percent"
    ? { mode: "percent", percent: rule.percent, scope, categories }
    : { mode: "personal", scope, categories };
}

module.exports = { activeRule, getPriceRule, setPriceRule, priceCard, removePriceRule, readBenefit };
