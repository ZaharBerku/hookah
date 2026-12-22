"use strict";

const { SUPPLIER_WATCH_SETTINGS_UID } = require("./content-types");
const { formatRunReport, splitMessages } = require("./report");

const API_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;

class TelegramError extends Error {
  constructor(message, status = null, retryAfter) {
    super(message);
    this.name = "TelegramError";
    this.status = status;
    if (Number.isSafeInteger(retryAfter) && retryAfter > 0) this.retryAfter = retryAfter;
  }
}

const scrub = (text, token) => (token ? String(text).split(token).join("<token>") : String(text));

// Errors never carry the token.
const createTelegramClient = ({ token, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) => {
  if (!token) throw new TelegramError("Telegram bot token is not configured");
  const call = async (method, params = {}) => {
    let response;
    try {
      response = await fetchImpl(`${API_URL}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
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
      throw new TelegramError(
        `Telegram answered HTTP ${response.status}${description}`, response.status, body?.parameters?.retry_after
      );
    }
    return body.result ?? null;
  };
  return {
    call,
    sendMessage: (chatId, text, { threadId = null, replyTo = null } = {}) =>
      call("sendMessage", {
        chat_id: chatId,
        ...(threadId != null && { message_thread_id: threadId }),
        text,
        ...(replyTo != null && { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }),
        link_preview_options: { is_disabled: true },
      }),
  };
};

const readTarget = async (strapi) => {
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
  const chatId = typeof settings?.telegramChatId === "string" ? settings.telegramChatId.trim() : "";
  const threadId = Number.isInteger(settings?.telegramThreadId) ? settings.telegramThreadId : null;
  return { chatId: chatId || null, threadId };
};

const botTokenOf = (strapi) => String(strapi.config.get("supplier-watch.telegramBotToken", "") || "").trim();
const timeoutMsOf = (strapi) => Number(strapi.config.get("supplier-watch.telegramTimeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS;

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
