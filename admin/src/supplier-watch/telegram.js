"use strict";

const { SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { formatRunReport, splitMessages } = require("./report");

const API_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;

class TelegramError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "TelegramError";
    this.status = status;
  }
}

const scrub = (text, token) => (token ? String(text).split(token).join("<token>") : String(text));

// Errors never carry the token.
const createTelegramClient = ({ token, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) => {
  if (!token) throw new TelegramError("Telegram bot token is not configured");
  return {
    async sendMessage(chatId, text, { threadId = null } = {}) {
      let response;
      try {
        response = await fetchImpl(`${API_URL}/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            ...(threadId != null && { message_thread_id: threadId }),
            text,
            link_preview_options: { is_disabled: true },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        throw new TelegramError(timedOut ? "Telegram request timed out" : "Telegram is unreachable");
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok || body?.ok !== true) {
        const description = typeof body?.description === "string" ? `: ${scrub(body.description, token).slice(0, 200)}` : "";
        throw new TelegramError(`Telegram answered HTTP ${response.status}${description}`, response.status);
      }
      return body.result ?? null;
    },
  };
};

const readTarget = async (strapi) => {
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
  const chatId = typeof settings?.telegramChatId === "string" ? settings.telegramChatId.trim() : "";
  const threadId = Number.isInteger(settings?.telegramThreadId) ? settings.telegramThreadId : null;
  return { chatId: chatId || null, threadId };
};

// Never throws: without a token or a chat it logs and skips.
const sendRunReport = async ({ strapi, result, fetchImpl = globalThis.fetch, token, timeoutMs } = {}) => {
  const botToken = token ?? String(strapi.config.get("supplier-watch.telegramBotToken", "") || "").trim();
  const timeout = timeoutMs ?? (Number(strapi.config.get("supplier-watch.telegramTimeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS);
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

module.exports = { API_URL, TelegramError, createTelegramClient, sendRunReport };
