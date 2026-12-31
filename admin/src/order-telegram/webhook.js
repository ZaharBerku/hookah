"use strict";

const { withOrderAccess } = require("../order-portal/types");
const { WEBHOOK_HEADERS } = require("../net/request-gate");
const { secretMatches } = require("../net/webhook-secrets");
const { TelegramError, scrub } = require("../telegram/client");
const { failureText } = require("../telegram/failure");
const { startOrderRefreshes, stopOrderRefreshes } = require("./refresh-worker");
const { waitForWork } = require("./worker");
const { createUpdateHandler } = require("./handler");
const { pruneIncoming } = require("./incoming");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");

const WEBHOOK_PATH = "/api/order-telegram/webhook";
const SECRET_HEADER = WEBHOOK_HEADERS.get(WEBHOOK_PATH);
const ALLOWED_UPDATES = ["message", "edited_message", "callback_query"];

const handlers = new WeakMap();
const workers = new WeakMap();
const listeners = new WeakMap();
const stopped = new WeakSet();

const handlerOf = (strapi) => {
  if (strapi.orderTelegramHandler) return strapi.orderTelegramHandler;
  const config = readOrderTelegramConfig(strapi);
  const current = handlers.get(strapi);
  if (current && Object.keys(config).every((key) => current.config[key] === config[key])) return current.handler;
  const handler = createUpdateHandler(strapi, { client: orderTelegramClient(strapi), config });
  handlers.set(strapi, { handler, config });
  return handler;
};

const recover = async (strapi, orderId, signal) => {
  if (!orderId) await pruneIncoming(strapi);
  if (!signal?.aborted && readOrderTelegramConfig(strapi).ready) {
    await withOrderAccess(() => handlerOf(strapi).recover(orderId, signal));
  }
};

const trackIncoming = async (strapi, run) => {
  const worker = workers.get(strapi);
  if (stopped.has(strapi) || worker?.signal.aborted) return;
  const work = run(worker?.signal);
  worker?.active.add(work);
  try {
    await work;
  } finally {
    worker?.active.delete(work);
  }
};

const recoverIncomingOrders = async (strapi, orderId) => {
  if (strapi.db.inTransaction()) throw new Error("Order comments require a committed registration");
  return trackIncoming(strapi, (signal) => recover(strapi, orderId, signal));
};

const startIncomingOrders = (strapi, { intervalMs = 30_000 } = {}) => {
  if (workers.has(strapi)) return workers.get(strapi);
  const server = strapi.server?.httpServer;
  if (!server) return;
  const controller = new AbortController();
  let timer, running;
  const tick = () => {
    if (controller.signal.aborted) return;
    running ??= recoverIncomingOrders(strapi)
      .catch(() => strapi.log.error("Incoming order comment recovery failed"))
      .finally(() => { running = null; });
    return running;
  };
  const listen = () => {
    timer = setInterval(tick, intervalMs);
    timer.unref();
    tick();
  };
  const worker = {
    signal: controller.signal,
    active: new Set(),
    tick,
    async stop() {
      server.off("listening", listen);
      clearInterval(timer);
      controller.abort();
      await waitForWork(worker.active, () => strapi.log.warn("Order comment recovery still running at shutdown"));
      workers.delete(strapi);
    },
  };
  workers.set(strapi, worker);
  if (server.listening) listen();
  else server.once("listening", listen);
  return worker;
};

const stopIncomingOrders = (strapi) => workers.get(strapi)?.stop();

const dispatch = async (strapi, update) => {
  let timer;
  try {
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Order update timed out")), 8000);
    });
    if (stopped.has(strapi) || workers.get(strapi)?.signal.aborted) throw new Error("Order comments are stopping");
    await Promise.race([trackIncoming(strapi, () => handlerOf(strapi).handle(update)), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const resetOrderTelegramHandler = (strapi) => {
  handlers.delete(strapi);
};

const errorText = (error, token) =>
  error instanceof TelegramError ? failureText(error) : scrub(error?.message ?? error, token);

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
            await withOrderAccess(() => dispatch(strapi, ctx.request.body));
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
  if (listeners.has(strapi)) return true;
  const listen = () => {
    startIncomingOrders(strapi);
    startOrderRefreshes(strapi);
    bootOrderTelegram(strapi).catch(() => strapi.log.warn("Telegram webhook for orders was not registered"));
  };
  stopped.delete(strapi);
  listeners.set(strapi, listen);
  if (httpServer.listening) listen();
  else httpServer.once("listening", listen);
  return true;
};

const stopOrderTelegram = async (strapi) => {
  const listen = listeners.get(strapi);
  if (listen) strapi.server.httpServer.off("listening", listen);
  stopped.add(strapi);
  listeners.delete(strapi);
  await Promise.all([stopIncomingOrders(strapi), stopOrderRefreshes(strapi)]);
  handlers.delete(strapi);
};

module.exports = {
  bootOrderTelegram,
  bootOrderTelegramWhenListening,
  handlerOf,
  recoverIncomingOrders,
  startIncomingOrders,
  stopIncomingOrders,
  stopOrderTelegram,
  registerOrderTelegramRoutes,
  resetOrderTelegramHandler,
};
