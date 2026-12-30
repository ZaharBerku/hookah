"use strict";

const { ORDER_COMMENT_UID } = require("../api/order/utils/order-domain");
const { getTable, tableOf } = require("../api/order/utils/order-stock");
const { LOSS_SET } = require("../api/order/utils/order-uk");
const { ACTIVE, TRACKING, trackingConfig } = require("../order-tracking/store");
const { orderReportClient, readOrderReportConfig } = require("./settings");
const { syncOrderToSheet } = require("./sheet-sync");

const ORDER_UID = "api::order.order";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAUSE_MS = 1500;
const DEFAULT_TICK_MS = 15 * 60 * 1000;
const DEFAULT_START_DELAY_MS = 60 * 1000;
const DEFAULT_STOP_WAIT_MS = 10 * 1000;
const MAX_CONSECUTIVE_FAILURES = 3;
const TIME_ZONE = "Europe/Kyiv";

const errorMessage = (error) => String(error?.message ?? error);

const kyivFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

const kyivClock = (date) => {
  const parts = Object.fromEntries(kyivFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};

// A delivery loss leaves the order's update time alone, so its command brings the order in.
const ordersWithLossCommand = async (strapi, since) => {
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany({
    where: { statusSet: { $in: Object.values(LOSS_SET) }, sentAt: { $gte: since } },
    select: ["id"],
    populate: { order: { select: ["id"] } },
  });
  return [...new Set(comments.map((comment) => comment.order?.id).filter((id) => id != null))];
};

const ordersToReconcile = async (strapi, since) => {
  const db = strapi.db.connection;
  const orders = getTable(strapi, ORDER_UID, ["createdAt", "updatedAt", "orderStatus"]);
  const { createdAt, updatedAt, orderStatus } = orders.columns;
  const candidates = tableOf(db, orders)
    .where((query) => query.where(createdAt, ">=", since).orWhere(updatedAt, ">=", since));
  if (trackingConfig(strapi).mode === "live" && await db.schema.hasTable(TRACKING)) {
    const tracked = db(TRACKING).select("order_id");
    candidates.orWhere((query) => query.whereIn(orderStatus, ACTIVE).whereIn("id", tracked));
  }
  const withLoss = await ordersWithLossCommand(strapi, since);
  if (withLoss.length) candidates.orWhereIn("id", withLoss);
  const rows = await candidates.orderBy([
    { column: createdAt, order: "asc" },
    { column: "id", order: "asc" },
  ]).select("id");
  return rows.map((row) => row.id);
};

const changed = (result) =>
  result?.income === "created" || result?.income === "updated" || result?.positions > 0 || result?.changes > 0;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const reconcileOrders = async (
  strapi,
  {
    now = new Date(),
    client = orderReportClient(strapi),
    pauseMs = DEFAULT_PAUSE_MS,
    isStopped = () => false,
    sleep = delay,
  } = {}
) => {
  const summary = { total: 0, synced: 0, unchanged: 0, failed: 0, stopped: false };
  if (!client) {
    strapi.log.info("Order report reconcile skipped: Google Sheets is not configured");
    return summary;
  }
  const { reconcileDays } = readOrderReportConfig(strapi);
  const ids = await ordersToReconcile(strapi, new Date(now.getTime() - reconcileDays * DAY_MS));
  summary.total = ids.length;
  let failedInRow = 0;
  for (const [index, id] of ids.entries()) {
    if (isStopped()) {
      summary.stopped = true;
      break;
    }
    if (index > 0 && pauseMs > 0) await sleep(pauseMs);
    try {
      const result = await syncOrderToSheet(strapi, client, id);
      summary[changed(result) ? "synced" : "unchanged"] += 1;
      failedInRow = 0;
    } catch (error) {
      summary.failed += 1;
      failedInRow += 1;
      strapi.log.error(`Order report reconcile: order ${id} failed: ${errorMessage(error)}`);
      if (failedInRow >= MAX_CONSECUTIVE_FAILURES) {
        strapi.log.error(`Order report reconcile stopped after ${failedInRow} failed orders in a row`);
        summary.stopped = true;
        break;
      }
    }
  }
  strapi.log.info(
    `Order report reconcile: ${summary.total} orders, ${summary.synced} synced, ${summary.unchanged} unchanged, ` +
      `${summary.failed} failed${summary.stopped ? ", stopped early" : ""}`
  );
  return summary;
};

const createReconcileScheduler = ({
  strapi,
  now = () => new Date(),
  reconcile = reconcileOrders,
  pauseMs = DEFAULT_PAUSE_MS,
  tickMs = DEFAULT_TICK_MS,
  startDelayMs = DEFAULT_START_DELAY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  let timer = null;
  let stopped = true;
  let current = null;
  let lastDay = null;

  const tick = () => {
    if (stopped) return null;
    if (current) return current;
    const at = now();
    const { day, hour } = kyivClock(at);
    if (day === lastDay || hour < readOrderReportConfig(strapi).reconcileHour) return null;
    lastDay = day;
    const run = Promise.resolve()
      .then(() => reconcile(strapi, { now: at, pauseMs, isStopped: () => stopped }))
      .catch((error) => {
        strapi.log.error(`Order report reconcile failed: ${errorMessage(error)}`);
        return null;
      })
      .finally(() => {
        if (current === run) current = null;
      });
    current = run;
    return run;
  };

  const schedule = (ms) => {
    if (stopped) return;
    timer = setTimer(() => {
      timer = null;
      schedule(tickMs);
      tick();
    }, ms);
    timer?.unref?.();
  };

  return {
    tick,
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(startDelayMs);
    },
    async stop({ waitMs = DEFAULT_STOP_WAIT_MS } = {}) {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
      if (!current) return true;
      let waitTimer;
      const timedOut = new Promise((resolve) => {
        waitTimer = setTimeout(() => resolve(false), waitMs);
        waitTimer.unref?.();
      });
      const ended = await Promise.race([current.then(() => true), timedOut]);
      clearTimeout(waitTimer);
      return ended;
    },
    get running() {
      return !stopped;
    },
    get busy() {
      return current !== null;
    },
  };
};

const schedulers = new WeakMap();

const startOrderReportReconcile = (strapi, options = {}) => {
  if (!readOrderReportConfig(strapi).ready) return null;
  const scheduler = createReconcileScheduler({ strapi, ...options });
  const previous = schedulers.get(strapi);
  schedulers.set(strapi, scheduler);
  previous?.stop().catch(() => {});
  scheduler.start();
  return scheduler;
};

const stopOrderReportReconcile = async (strapi, options) => {
  const scheduler = schedulers.get(strapi);
  if (!scheduler) return true;
  schedulers.delete(strapi);
  const ended = await scheduler.stop(options);
  if (!ended) strapi.log?.warn?.("Order report reconcile was still running at shutdown");
  return ended;
};

// Only the process that serves HTTP runs the reconcile; `strapi console` and data transfers do not.
const bootOrderReportWhenListening = (strapi) => {
  try {
    if (process.env.NODE_ENV === "test") return false;
    const httpServer = strapi.server?.httpServer;
    if (!httpServer || typeof httpServer.once !== "function") return false;
    httpServer.once("listening", () => {
      try {
        startOrderReportReconcile(strapi);
      } catch (error) {
        strapi.log.error(`Order report reconcile did not start: ${errorMessage(error)}`);
      }
    });
    return true;
  } catch (error) {
    strapi.log.error(`Order report reconcile did not boot: ${errorMessage(error)}`);
    return false;
  }
};

module.exports = {
  bootOrderReportWhenListening,
  createReconcileScheduler,
  kyivClock,
  reconcileOrders,
  startOrderReportReconcile,
  stopOrderReportReconcile,
};
