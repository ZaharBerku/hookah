"use strict";

const { DEFAULT_TIMEOUT_MS } = require("./client");

const botTokenOf = (strapi) => String(strapi.config.get("supplier-watch.telegramBotToken", "") || "").trim();

const timeoutMsOf = (strapi) => Number(strapi.config.get("supplier-watch.telegramTimeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS;

const threadIdOf = (value) => (Number.isInteger(value) ? value : null);

const groupTargetsOf = (row) => ({
  chatId: typeof row?.telegramChatId === "string" ? row.telegramChatId.trim() || null : null,
  reportThreadId: threadIdOf(row?.telegramThreadId),
  reviewsThreadId: threadIdOf(row?.reviewsThreadId),
});

module.exports = { botTokenOf, groupTargetsOf, timeoutMsOf };
