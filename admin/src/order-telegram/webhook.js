"use strict";

const { timingSafeEqual } = require("node:crypto");
const { scrub } = require("../supplier-watch/telegram");
const { createUpdateHandler } = require("./handler");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");

const ORDER_UID = "api::order.order";
const SECRET_HEADER = "x-telegram-bot-api-secret-token";
const WEBHOOK_PATH = "/api/order-telegram/webhook";
const ALLOWED_UPDATES = ["message", "edited_message"];
const MAX_ORDER_ID = 2 ** 31 - 1;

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

const secretMatches = (received, expected) => {
  const given = Buffer.from(String(received ?? ""));
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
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
      {
        method: "GET",
        path: "/order-telegram/orders/:id",
        handler: async (ctx) => {
          ctx.set("Cache-Control", "no-store");
          const raw = String(ctx.params.id ?? "");
          const id = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : 0;
          const order =
            id > 0 && id <= MAX_ORDER_ID
              ? await strapi.db.query(ORDER_UID).findOne({ where: { id }, select: ["documentId"] })
              : null;
          if (!order) {
            ctx.status = 404;
            ctx.body = { error: "NOT_FOUND" };
            return;
          }
          ctx.redirect(`/admin/content-manager/collection-types/${ORDER_UID}/${order.documentId}`);
        },
        config: { auth: false },
      },
    ],
  });
};

// Never throws: a failed registration only logs.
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
