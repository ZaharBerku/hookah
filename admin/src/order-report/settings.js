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
  const timeoutMs = integerOf(strapi, "timeoutMs", DEFAULT_TIMEOUT_MS, { min: 1000, max: 120_000 });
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

const clients = new WeakMap();

const orderReportClient = (strapi) => {
  if (strapi.orderReportClient) return strapi.orderReportClient;
  const config = readOrderReportConfig(strapi);
  if (!config.ready) return null;
  const signature = JSON.stringify([config.sheetId, config.clientEmail, config.privateKey, config.timeoutMs]);
  const cached = clients.get(strapi);
  if (cached?.signature === signature) return cached.client;
  const client = createSheetsClient(config);
  clients.set(strapi, { signature, client });
  return client;
};

module.exports = { orderReportClient, readOrderReportConfig };
