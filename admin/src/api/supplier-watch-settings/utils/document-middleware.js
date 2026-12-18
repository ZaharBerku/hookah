"use strict";

const { SUPPLIER_WATCH_SETTINGS_UID } = require("../../../supplier-watch/content-types");
const { reject } = require("../../../supplier-watch/validation");

const ACTIONS = new Set(["create", "update"]);

// 0 turns the floor off like null, since the MCP write tool cannot send null for a number.
const cleanMinMargin = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (typeof value === "boolean" || !Number.isFinite(number) || number < 0 || number >= 100) {
    reject("minMarginPercent", "minMarginPercent must be a number above 0 and below 100, or 0 or empty to turn the floor off");
  }
  if (number === 0) return null;
  return Math.round(number * 100) / 100;
};

const sameMargin = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b));

/** Checks the minimum margin and stamps minMarginChangedAt whenever its value changes; nobody writes the stamp. */
const supplierWatchSettingsMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_WATCH_SETTINGS_UID || !ACTIONS.has(context.action)) return next();
  const { minMarginChangedAt, ...data } = context.params?.data ?? {};
  if (data.minMarginPercent !== undefined) {
    const value = cleanMinMargin(data.minMarginPercent);
    const current = await strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).findOne({ select: ["minMarginPercent"] });
    data.minMarginPercent = value;
    if (!sameMargin(current?.minMarginPercent, value)) data.minMarginChangedAt = new Date();
  }
  context.params = { ...context.params, data };
  return next();
};

module.exports = { cleanMinMargin, supplierWatchSettingsMiddleware };
