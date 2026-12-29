"use strict";

const { waitForWork } = require("./worker");
const { TRACKING } = require("../order-tracking/store");
const { wakeOrderRefresh } = require("./header");
const { adoptTrackingRefresh, dueRefreshes, workers } = require("./refresh-queue");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { recoverShipmentReviews } = require("./shipment-reviews");

const repairTrackingHeaders = async (strapi, signal) => {
  if (strapi.db.inTransaction()) throw new Error("Tracking refresh requires committed orders");
  const { channelId } = readOrderTelegramConfig(strapi);
  if (channelId === null || !orderTelegramClient(strapi) || signal?.aborted) return;
  const db = strapi.db.connection;
  const pending = await db(TRACKING).whereNotNull("pending_header")
    .orderBy("order_id").limit(20).select("order_id", "pending_header");
  for (const row of pending) {
    if (signal?.aborted) break;
    const adopted = await db.transaction(async (trx) => {
      if (!await trx(TRACKING).where(row).update({ pending_header: null })) return false;
      await adoptTrackingRefresh(strapi, trx, row.order_id, channelId);
      return true;
    }).catch(() => {
      strapi.log.warn(`Order ${row.order_id} tracking header recovery deferred`);
      return false;
    });
    if (adopted) await wakeOrderRefresh(strapi, row.order_id, signal);
  }
};

const recoverOrderRefreshes = async (strapi, orderId) => {
  if (strapi.db.inTransaction()) throw new Error("Recovery requires committed orders");
  const signal = workers.get(strapi)?.signal;
  if (signal?.aborted) return;
  if (orderId != null) return wakeOrderRefresh(strapi, orderId, signal);
  await repairTrackingHeaders(strapi, signal).catch(() => strapi.log.warn("Tracking header recovery deferred"));
  if (signal?.aborted) return;
  const { channelId } = readOrderTelegramConfig(strapi);
  const due = await dueRefreshes(strapi, orderTelegramClient(strapi) ? channelId : null);
  for (const id of due) {
    if (signal?.aborted) break;
    await wakeOrderRefresh(strapi, id, signal);
  }
};

const startOrderRefreshes = (strapi, { intervalMs = 30_000 } = {}) => {
  const existing = workers.get(strapi);
  if (existing && !existing.signal.aborted) return existing;
  const controller = new AbortController();
  const server = strapi.server?.httpServer;
  let timer, headers, reviews;
  const tick = () => {
    if (controller.signal.aborted) return;
    headers ??= recoverOrderRefreshes(strapi)
      .catch(() => strapi.log.error("Order post recovery deferred"))
      .finally(() => { headers = null; });
    reviews ??= recoverShipmentReviews(strapi, { signal: controller.signal })
      .catch(() => strapi.log.error("Shipment review recovery deferred"))
      .finally(() => { reviews = null; });
    return Promise.all([headers, reviews]);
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
      controller.abort();
      server?.off("listening", listen);
      clearInterval(timer);
      await waitForWork([headers, reviews, ...worker.active], () =>
        strapi.log.warn("Order post recovery still running at shutdown"));
    },
  };
  workers.set(strapi, worker);
  if (server && !server.listening) server.once("listening", listen);
  else listen();
  return worker;
};

const stopOrderRefreshes = (strapi) => workers.get(strapi)?.stop();

module.exports = { recoverOrderRefreshes, repairTrackingHeaders, startOrderRefreshes, stopOrderRefreshes };
