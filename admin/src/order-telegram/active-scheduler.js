"use strict";

const { afterOrderCommit } = require("../api/order/utils/order-events");
const { enabled, refreshActiveIndex } = require("./active-index");

const schedulers = new WeakMap();

const startActiveIndex = (strapi, { debounceMs = 1500, intervalMs = 60_000, ...options } = {}) => {
  if (!enabled(strapi) || !strapi.server?.httpServer) return;
  if (schedulers.has(strapi)) return schedulers.get(strapi);
  const controller = new AbortController();
  const { signal } = controller;
  const server = strapi.server.httpServer;
  let interval, timer, current;
  let pending = false;
  const tick = () => {
    if (signal.aborted) return;
    if (!current) {
      clearTimeout(timer);
      timer = null;
      pending = false;
      current = refreshActiveIndex(strapi, { ...options, signal })
        .then((result) => {
          if (result === "pending") pending = true;
        })
        .catch(() => strapi.log.warn("Active order list refresh deferred"))
        .finally(() => {
          current = null;
          if (pending) schedule();
        });
    }
    return current;
  };
  const schedule = () => {
    if (!interval || signal.aborted || timer) return;
    if (current) {
      pending = true;
      return;
    }
    timer = setTimeout(tick, debounceMs);
    timer.unref();
  };
  const listen = () => {
    interval = setInterval(tick, intervalMs);
    interval.unref();
    tick();
  };
  const scheduler = {
    tick, schedule,
    async stop() {
      server.off("listening", listen);
      clearInterval(interval);
      clearTimeout(timer);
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

const stopActiveIndex = (strapi) => schedulers.get(strapi)?.stop();

const queueActiveRefresh = (strapi) => {
  const scheduler = schedulers.get(strapi);
  if (!scheduler) return;
  if (!strapi.db.inTransaction()) return scheduler.schedule();
  strapi.db.transaction((context) => afterOrderCommit(context, scheduler.schedule))
    .catch(() => strapi.log.warn("Active order list refresh deferred"));
};

module.exports = { queueActiveRefresh, startActiveIndex, stopActiveIndex };
