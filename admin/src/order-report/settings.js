"use strict";

const { createSheetsClient } = require("./sheets-client");

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RECONCILE_HOUR = 4;
const DEFAULT_RECONCILE_DAYS = 7;
const DEFAULT_PACKING_FEE = 20;

const textOf = (strapi, key) => String(strapi.config.get(`order-report.${key}`, "") ?? "").trim();

const integerOf = (strapi, key, fallback, { min, max }) => {
  const value = Number(strapi.config.get(`order-report.${key}`, fallback));
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

const unquote = (text) => {
  const quote = text[0];
  return text.length >= 2 && (quote === '"' || quote === "'") && text.at(-1) === quote ? text.slice(1, -1) : text;
};

const parsePrivateKey = (raw) =>
  unquote(raw)
    .replace(/\\r\\n|\\n/g, "\n")
    .replace(/\\r|\r/g, "")
    .trim();

const readPackingFee = (strapi) => integerOf(strapi, "packingFee", DEFAULT_PACKING_FEE, { min: 0, max: 10_000 });

const readOrderReportConfig = (strapi) => {
  const sheetId = textOf(strapi, "sheetId");
  const clientEmail = textOf(strapi, "clientEmail");
  const privateKey = parsePrivateKey(textOf(strapi, "privateKey"));
  const timeoutMs = integerOf(strapi, "timeoutMs", DEFAULT_TIMEOUT_MS, { min: 1000, max: 120_000 });
  return {
    sheetId,
    clientEmail,
    privateKey,
    timeoutMs,
    reconcileHour: integerOf(strapi, "reconcileHour", DEFAULT_RECONCILE_HOUR, { min: 0, max: 23 }),
    // A one-day window would start where the previous nightly run read the orders and miss a change saved during it.
    reconcileDays: integerOf(strapi, "reconcileDays", DEFAULT_RECONCILE_DAYS, { min: 2, max: 365 }),
    packingFee: readPackingFee(strapi),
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

module.exports = { orderReportClient, readOrderReportConfig, readPackingFee };
