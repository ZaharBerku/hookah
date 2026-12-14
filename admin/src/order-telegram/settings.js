"use strict";

const { createTelegramClient } = require("../supplier-watch/telegram");

const DEFAULT_TIMEOUT_MS = 10_000;

const textOf = (strapi, key) => String(strapi.config.get(`order-telegram.${key}`, "") ?? "").trim();

const chatIdOf = (strapi, key) => {
  const value = textOf(strapi, key);
  const id = Number(value);
  return /^-?\d+$/.test(value) && Number.isSafeInteger(id) ? id : null;
};

const readOrderTelegramConfig = (strapi) => {
  const botToken = textOf(strapi, "botToken");
  const webhookSecret = textOf(strapi, "webhookSecret");
  const channelId = chatIdOf(strapi, "channelId");
  const groupId = chatIdOf(strapi, "groupId");
  const publicUrl = textOf(strapi, "publicUrl");
  const timeoutMs = Number(strapi.config.get("order-telegram.timeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS;
  return {
    botToken,
    webhookSecret,
    channelId,
    groupId,
    publicUrl,
    timeoutMs,
    ready: Boolean(botToken && webhookSecret && channelId !== null && groupId !== null && publicUrl),
  };
};

const orderTelegramClient = (strapi) => {
  if (strapi.orderTelegramClient) return strapi.orderTelegramClient;
  const config = readOrderTelegramConfig(strapi);
  if (!config.ready) return null;
  return createTelegramClient({ token: config.botToken, timeoutMs: config.timeoutMs });
};

module.exports = { orderTelegramClient, readOrderTelegramConfig };
