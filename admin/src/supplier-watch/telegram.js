"use strict";

const { API_URL, TelegramError, createTelegramClient, scrub } = require("../telegram/client");
const { botTokenOf, timeoutMsOf } = require("./bot-config");
const { SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { formatRunReport, splitMessages } = require("./report");

const readTarget = async (strapi) => {
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
  const chatId = typeof settings?.telegramChatId === "string" ? settings.telegramChatId.trim() : "";
  const threadId = Number.isInteger(settings?.telegramThreadId) ? settings.telegramThreadId : null;
  return { chatId: chatId || null, threadId };
};

// Never throws: without a token or a chat it logs and skips.
const sendRunReport = async ({ strapi, result, fetchImpl = globalThis.fetch, token, timeoutMs } = {}) => {
  const botToken = token ?? botTokenOf(strapi);
  const timeout = timeoutMs ?? timeoutMsOf(strapi);
  let delivered = 0;
  try {
    const { chatId, threadId } = await readTarget(strapi);
    if (!botToken || !chatId) {
      const missing = [!botToken && "TELEGRAM_BOT_TOKEN", !chatId && "the telegramChatId setting"].filter(Boolean).join(" and ");
      strapi.log.info(`Supplier watch report was not sent: ${missing} is not set`);
      return { sent: false, reason: "not-configured", messages: 0 };
    }
    const client = createTelegramClient({ token: botToken, fetchImpl, timeoutMs: timeout });
    const messages = splitMessages(formatRunReport(result));
    for (const message of messages) {
      await client.sendMessage(chatId, message, { threadId });
      delivered += 1;
    }
    return { sent: true, reason: null, messages: delivered };
  } catch (error) {
    const message = scrub(error?.message ?? error, botToken);
    strapi.log.warn(`Supplier watch report was not sent: ${message}`);
    return { sent: false, reason: "error", error: message, messages: delivered };
  }
};

module.exports = { API_URL, TelegramError, botTokenOf, createTelegramClient, readTarget, scrub, sendRunReport, timeoutMsOf };
