"use strict";

const API_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 10_000;
const TIMED_OUT = "Telegram request timed out";
const UNREACHABLE = "Telegram is unreachable";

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
      throw new TelegramError(timedOut ? TIMED_OUT : UNREACHABLE);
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

/** The bot's public id, the part of a token before the colon. */
const botIdOf = (token) => /^(\d+):/.exec(String(token ?? ""))?.[1] ?? null;

/** A refusal by Telegram is final, any other failure may pass when the call or the database write is tried again. */
const isTransient = (error) => !(error?.status >= 400 && error.status < 500 && error.status !== 429);

module.exports = {
  API_URL,
  DEFAULT_TIMEOUT_MS,
  TIMED_OUT,
  TelegramError,
  UNREACHABLE,
  botIdOf,
  createTelegramClient,
  isTransient,
  scrub,
};
