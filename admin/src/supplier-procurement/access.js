"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { READ_FIELDS } = require("./catalog");

const READ = "plugin::content-manager.explorer.read";
const ORDER_FIELDS = ["orderStatus", "statusChangedAt", "refund", "stockReserved", "order", "originalItems"];
// Read with the model itself: a role is never granted these as fields.
const SYSTEM_FIELDS = new Set(["documentId", "locale", "publishedAt", "updatedAt"]);

const PROCUREMENT_READ_FIELDS = Object.freeze({
  [ORDER_UID]: ORDER_FIELDS,
  ...Object.fromEntries(
    Object.entries(READ_FIELDS).map(([uid, fields]) => [uid, fields.filter((field) => !SYSTEM_FIELDS.has(field))])
  ),
});

const hasOnlyKey = (value, key) =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === 1 && Object.hasOwn(value, key);

// The locales of a rule limited to locales and to nothing else, as the i18n plugin writes it.
const localesOf = (conditions) => {
  if (!hasOnlyKey(conditions, "$and") || !Array.isArray(conditions.$and) || conditions.$and.length !== 1) return null;
  const [clause] = conditions.$and;
  if (!hasOnlyKey(clause, "locale") || !hasOnlyKey(clause.locale, "$in") || !Array.isArray(clause.locale.$in)) return null;
  return clause.locale.$in;
};

// Every row of the model: a rule without conditions, or locale rules that together name every installed locale.
// A prohibition or a condition of any other kind is not weighed, it refuses.
const readsEveryRow = (ability, uid, field, localized, installed) => {
  if (ability.can(READ, uid, field) !== true) return false;
  const rules = ability.rulesFor(READ, uid, field);
  if (!Array.isArray(rules) || rules.some((rule) => rule.inverted)) return false;
  const covered = new Set();
  for (const rule of rules) {
    if (!rule.conditions) return true;
    for (const code of (localized && localesOf(rule.conditions)) || []) covered.add(code);
  }
  return localized && installed.length > 0 && installed.every((code) => covered.has(code));
};

// Decided before any order, product or supplier row is read; anything unclear, an error included, refuses.
const canReadProcurement = async (strapi, context) => {
  try {
    const ability = context?.userAbility;
    if (typeof ability?.can !== "function" || typeof ability?.rulesFor !== "function") return false;
    const i18n = strapi.plugin("i18n");
    const installed = (await i18n.service("locales").find()).map(({ code }) => code);
    return Object.entries(PROCUREMENT_READ_FIELDS).every(([uid, fields]) => {
      const localized = i18n.service("content-types").isLocalizedContentType(strapi.contentTypes[uid]) === true;
      return fields.every((field) => readsEveryRow(ability, uid, field, localized, installed));
    });
  } catch {
    return false;
  }
};

module.exports = { READ, PROCUREMENT_READ_FIELDS, canReadProcurement };
