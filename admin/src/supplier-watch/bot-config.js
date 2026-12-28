"use strict";

const { DEFAULT_TIMEOUT_MS } = require("../telegram/client");

const botTokenOf = (strapi) => String(strapi.config.get("supplier-watch.telegramBotToken", "") || "").trim();

const timeoutMsOf = (strapi) => Number(strapi.config.get("supplier-watch.telegramTimeoutMs", DEFAULT_TIMEOUT_MS)) || DEFAULT_TIMEOUT_MS;

module.exports = { botTokenOf, timeoutMsOf };
