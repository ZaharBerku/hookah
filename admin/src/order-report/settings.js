"use strict";

const { createSheetsClient } = require("./sheets-client");

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RECONCILE_HOUR = 4;
const DEFAULT_RECONCILE_DAYS = 7;

const textOf = (strapi, key) => String(strapi.config.get(`order-report.${key}`, "") ?? "").trim();

const integerOf = (strapi, key, fallback, { min, max }) => {
  const value = Number(strapi.config.get(`order-report.${key}`, fallback));
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

const readOrderReportConfig = (strapi) => {
  const sheetId = textOf(strapi, "sheetId");
  const clientEmail = textOf(strapi, "clientEmail");
  const privateKey = textOf(strapi, "privateKey").replace(/\\n/g, "\n");
  const timeoutMs = Number(strapi.config.get("order-report.timeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS;
  return {
    sheetId,
    clientEmail,
    privateKey,
    timeoutMs,
    reconcileHour: integerOf(strapi, "reconcileHour", DEFAULT_RECONCILE_HOUR, { min: 0, max: 23 }),
    reconcileDays: integerOf(strapi, "reconcileDays", DEFAULT_RECONCILE_DAYS, { min: 1, max: 365 }),
    ready: Boolean(sheetId && clientEmail && privateKey),
  };
};

const orderReportClient = (strapi) => {
  if (strapi.orderReportClient) return strapi.orderReportClient;
  const config = readOrderReportConfig(strapi);
  if (!config.ready) return null;
  return createSheetsClient(config);
};

module.exports = { orderReportClient, readOrderReportConfig };
