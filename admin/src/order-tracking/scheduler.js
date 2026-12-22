"use strict";

const { setImmediate } = require("node:timers/promises");
const { expireProposals, POLL_MS, SHIPMENTS } = require("./store");
const { releaseSweep, syncOrder, syncTracking, trackingConfig } = require("./sync");
const { startPush, stopPush, pushConfig, syncPush, logPush, markNotified } = require("./push");

const schedulers = new WeakMap();
const MAX_PENDING = 1000;

const checkBatch = async (strapi, options, pending, due, retry) => {
  if (pending.size) await markNotified(strapi, [...pending.keys()]);
  const rows = pending.size ? await strapi.db.connection(SHIPMENTS)
    .whereIn("ttn", [...pending.keys()]).select("order_id", "ttn") : [];
  const orders = Map.groupBy(rows, (row) => row.order_id);
  for (const id of due) {
    if (!orders.has(id)) orders.set(id, []);
  }
  const counts = {};
  for (const [id, notified] of orders) {
    if (options.signal.aborted) break;
    const { outcome, codes } = await syncOrder(strapi, id, options);
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    if (outcome === "skipped" || options.signal.aborted) continue;
    const lagging = ({ ttn }) => {
      const hint = pending.get(ttn);
      return hint != null && hint !== codes.get(ttn);
    };
    const unsettled = !codes || notified.some(lagging);
    // The next sweep backs up a check that did not see the reported status.
    if (unsettled || outcome === "failed" || outcome === "stale") await releaseSweep(strapi, id);
    if (unsettled && notified.length) retry(id);
  }
  strapi.log.info("Order tracking check " + JSON.stringify(counts));
};

const startTracking = (strapi, { fetchImpl, now = Date.now, timers = globalThis } = {}) => {
  const existing = schedulers.get(strapi);
  if (existing) return existing;
  startPush(strapi);
  const server = strapi.server.httpServer;
  const controller = new AbortController();
  const options = { fetchImpl, now, signal: controller.signal };
  const retries = new Map();
  let pending = new Map();
  let due = new Set();
  let tail = Promise.resolve();
  let sweep;
  let batch;
  let timer;

  const enqueue = (work, failure) => {
    tail = tail.then(() => {
      if (!controller.signal.aborted) return work();
    }).catch(() => strapi.log.error(failure));
    return tail;
  };
  const run = async () => {
    await expireProposals(strapi.db.connection, now()).catch(() => strapi.log.warn("Tracking proposal cleanup failed"));
    const summary = await syncTracking(strapi, options);
    if (summary.mode !== "off") strapi.log.info("Order tracking " + JSON.stringify(summary));
    if (controller.signal.aborted) return;
    const push = await syncPush(strapi, { fetchImpl, now });
    logPush(strapi, push);
  };
  const tick = () => {
    if (controller.signal.aborted) return;
    sweep ??= enqueue(run, "Order tracking sweep failed").finally(() => { sweep = null; });
    return sweep;
  };
  const retry = (id) => {
    if (retries.has(id)) timers.clearTimeout(retries.get(id));
    due.delete(id);
    const handle = timers.setTimeout(() => {
      retries.delete(id);
      due.add(id);
      return queueBatch();
    }, 60_000);
    handle.unref();
    retries.set(id, handle);
  };
  const queueBatch = () => {
    batch ??= enqueue(async () => {
      await setImmediate();
      batch = null;
      if (controller.signal.aborted || !pushConfig(strapi).enabled) {
        pending.clear();
        due.clear();
        return;
      }
      const notifications = pending;
      const retryIds = due;
      pending = new Map();
      due = new Set();
      await checkBatch(strapi, options, notifications, retryIds, retry);
    }, "Order tracking check failed");
    return batch;
  };
  const check = ({ ttn, hint }) => {
    if (controller.signal.aborted || (pending.size >= MAX_PENDING && !pending.has(ttn))) return;
    pending.set(ttn, hint);
    return queueBatch();
  };
  const listen = () => {
    const { mode } = trackingConfig(strapi);
    if (mode === "off" && strapi.config.get("order-tracking.mode", "off") !== "off") {
      strapi.log.warn("Order tracking disabled. Check the mode, private key and verification setting.");
    }
    if (mode === "live" && String(strapi.config.get("order-tracking", {}).webhookSecret ?? "").trim() &&
      !pushConfig(strapi).enabled) {
      strapi.log.warn("Order tracking notifications disabled. Check the webhook secret and HTTPS public URL.");
    }
    timer = setInterval(tick, POLL_MS);
    timer.unref();
    tick();
  };
  const refresh = (id) => enqueue(() => syncOrder(strapi, id, options), "Order tracking check failed");
  const scheduler = {
    tick,
    check,
    refresh,
    async stop() {
      server.off("listening", listen);
      clearInterval(timer);
      controller.abort();
      pending.clear();
      due.clear();
      for (const handle of retries.values()) timers.clearTimeout(handle);
      retries.clear();
      await Promise.all([tail, stopPush(strapi)]);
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

const checkTracking = (strapi, entry) => schedulers.get(strapi)?.check(entry);
const refreshTracking = (strapi, orderId) => schedulers.get(strapi)?.refresh(orderId);
const stopTracking = (strapi) => schedulers.get(strapi)?.stop();

module.exports = { bootTrackingWhenListening, checkTracking, refreshTracking, startTracking, stopTracking };
