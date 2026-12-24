"use strict";

const { WEBHOOK_HEADERS } = require("../net/request-gate");
const { secretMatches } = require("../net/webhook-secrets");
const { scrub } = require("../supplier-watch/telegram");
const { createUpdateHandler } = require("./handler");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");

const WEBHOOK_PATH = "/api/order-telegram/webhook";
const SECRET_HEADER = WEBHOOK_HEADERS.get(WEBHOOK_PATH);
const ALLOWED_UPDATES = ["message", "edited_message"];

const handlers = new WeakMap();

const handlerOf = (strapi) => {
  if (strapi.orderTelegramHandler) return strapi.orderTelegramHandler;
  let handler = handlers.get(strapi);
  if (!handler) {
    handler = createUpdateHandler(strapi, {
      client: orderTelegramClient(strapi),
      config: readOrderTelegramConfig(strapi),
    });
    handlers.set(strapi, handler);
  }
  return handler;
};

const resetOrderTelegramHandler = (strapi) => {
  handlers.delete(strapi);
};

const errorText = (error, token) => scrub(error?.message ?? error, token);

const registerOrderTelegramRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [
      {
        method: "POST",
        path: "/order-telegram/webhook",
        handler: async (ctx) => {
          ctx.set("Cache-Control", "no-store");
          const config = readOrderTelegramConfig(strapi);
          if (!config.ready) {
            ctx.status = 503;
            ctx.body = { error: "NOT_CONFIGURED" };
            return;
          }
          if (!secretMatches(ctx.get(SECRET_HEADER), config.webhookSecret)) {
            ctx.status = 401;
            ctx.body = { error: "UNAUTHORIZED" };
            return;
          }
          try {
            await handlerOf(strapi).handle(ctx.request.body);
          } catch (error) {
            strapi.log.error(`Telegram update was not handled: ${errorText(error, config.botToken)}`);
            ctx.status = 500;
            ctx.body = { error: "FAILED" };
            return;
          }
          ctx.body = { ok: true };
        },
        config: { auth: false },
      },
    ],
  });
};

const bootOrderTelegram = async (strapi) => {
  const config = readOrderTelegramConfig(strapi);
  if (!config.ready) return false;
  try {
    await orderTelegramClient(strapi).call("setWebhook", {
      url: `${config.publicUrl.replace(/\/+$/, "")}${WEBHOOK_PATH}`,
      secret_token: config.webhookSecret,
      allowed_updates: ALLOWED_UPDATES,
    });
    return true;
  } catch (error) {
    strapi.log.warn(`Telegram webhook for orders was not registered: ${errorText(error, config.botToken)}`);
    return false;
  }
};

// Only the process that serves HTTP registers the webhook.
const bootOrderTelegramWhenListening = (strapi) => {
  const httpServer = strapi.server?.httpServer;
  if (!httpServer || typeof httpServer.once !== "function") return false;
  httpServer.once("listening", () => {
    bootOrderTelegram(strapi).catch((error) =>
      strapi.log.warn(`Telegram webhook for orders was not registered: ${errorText(error)}`)
    );
  });
  return true;
};

module.exports = {
  bootOrderTelegram,
  bootOrderTelegramWhenListening,
  handlerOf,
  registerOrderTelegramRoutes,
  resetOrderTelegramHandler,
};
