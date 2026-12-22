"use strict";

const { expireProposals, POLL_MS } = require("./store");
const { syncTracking, trackingConfig } = require("./sync");
const { syncPush } = require("./push");

const schedulers = new WeakMap();

const startTracking = (strapi, { fetchImpl, now = Date.now } = {}) => {
  const existing = schedulers.get(strapi);
  if (existing) return existing;
  const server = strapi.server.httpServer;
  const controller = new AbortController();
  let current;
  let timer;
  const run = async () => {
    await expireProposals(strapi.db.connection, now()).catch(() => strapi.log.warn("Tracking proposal cleanup failed"));
    const summary = await syncTracking(strapi, { fetchImpl, now, signal: controller.signal });
    if (summary.mode !== "off") strapi.log.info("Order tracking " + JSON.stringify(summary));
    const push = await syncPush(strapi, { fetchImpl, now, signal: controller.signal });
    if (Object.values(push).some(Boolean)) strapi.log.info("Order tracking push " + JSON.stringify(push));
  };
  const tick = () => {
    if (controller.signal.aborted) return;
    if (!current) {
      current = run().catch(() => strapi.log.error("Order tracking sweep failed")).finally(() => { current = null; });
    }
    return current;
  };
  const listen = () => {
    if (trackingConfig(strapi).mode === "off" && strapi.config.get("order-tracking.mode", "off") !== "off") {
      strapi.log.warn("Order tracking disabled. Check the mode, private key and verification setting.");
    }
    timer = setInterval(tick, POLL_MS);
    timer.unref();
    tick();
  };
  const scheduler = {
    tick,
    async stop() {
      server.off("listening", listen);
      clearInterval(timer);
      controller.abort();
      await current;
      schedulers.delete(strapi);
    },
  };
  schedulers.set(strapi, scheduler);
  if (server.listening) listen();
  else server.once("listening", listen);
  return scheduler;
};

const bootTrackingWhenListening = (strapi) => {
  if (process.env.NODE_ENV !== "test" && strapi.server?.httpServer) startTracking(strapi);
};

const stopTracking = (strapi) => schedulers.get(strapi)?.stop();

module.exports = { bootTrackingWhenListening, startTracking, stopTracking };
