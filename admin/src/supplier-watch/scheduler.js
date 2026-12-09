"use strict";

const { SUPPLIER_UID } = require("./content-types");
const { STALE_RUN_MS, resetInterruptedRuns, waitForSupplierRuns } = require("./crawl");
const { runSupplier } = require("./run");
const { sendRunReport } = require("./telegram");

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_DAYS = 7;
const DEFAULT_TICK_MS = 60 * 60 * 1000;
const DEFAULT_START_DELAY_MS = 60 * 1000;
const DEFAULT_FAILED_RETRY_MS = DAY_MS;
const DEFAULT_SHUTDOWN_WAIT_MS = 10 * 1000;
// Keeps a weekly run on the same hourly tick instead of drifting by one tick each week.
const DUE_SLACK_MS = 10 * 60 * 1000;

const errorMessage = (error) => String(error?.message ?? error);

const isRunning = (supplier, now) => {
  if (supplier.lastRunStatus !== "running") return false;
  const started = new Date(supplier.lastRunAt).getTime();
  return Number.isFinite(started) && now.getTime() - started < STALE_RUN_MS;
};

/**
 * Due by the last full run in the supplier's own mode; manual report and partial runs do not move it.
 * A failed full run is retried after `failedRetryMs` when that is sooner than the interval.
 */
const isDue = (supplier, now, { failedRetryMs = DEFAULT_FAILED_RETRY_MS } = {}) => {
  if (supplier?.enabled !== true) return false;
  if (isRunning(supplier, now)) return false;
  if (!supplier.lastFullRunAt) return true;
  const days = Number(supplier.intervalDays) >= 1 ? Number(supplier.intervalDays) : DEFAULT_INTERVAL_DAYS;
  const last = new Date(supplier.lastFullRunAt).getTime();
  if (!Number.isFinite(last)) return true;
  let wait = days * DAY_MS;
  if (supplier.lastFullRunStatus === "failed" && Number(failedRetryMs) > 0) wait = Math.min(wait, Number(failedRetryMs));
  return now.getTime() - last >= wait - DUE_SLACK_MS;
};

const failedRetryMsOf = (strapi) => {
  const value = Number(strapi.config?.get?.("supplier-watch.failedRetryMs", DEFAULT_FAILED_RETRY_MS));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_FAILED_RETRY_MS;
};

const dueSuppliers = async (strapi, now) => {
  const suppliers = await strapi.db.query(SUPPLIER_UID).findMany({
    select: ["id", "documentId", "name", "enabled", "intervalDays", "lastRunAt", "lastRunStatus", "lastFullRunAt", "lastFullRunStatus"],
    where: { enabled: true },
    orderBy: { id: "asc" },
  });
  const failedRetryMs = failedRetryMsOf(strapi);
  return suppliers.filter((supplier) => isDue(supplier, now, { failedRetryMs }));
};

const runAndReport = async ({ strapi, supplier, mode = null, watchDocumentIds = null, deps = {} }) => {
  const result = await runSupplier({ strapi, supplier, mode, watchDocumentIds, deps });
  const telegram = await (deps.sendReport ?? sendRunReport)({ strapi, result });
  return { result, telegram };
};

const runDueSuppliers = async ({ strapi, now = () => new Date(), runOne, isStopped = () => false }) => {
  const run = runOne ?? ((supplier) => runAndReport({ strapi, supplier: supplier.documentId }));
  const ran = [];
  for (const supplier of await dueSuppliers(strapi, now())) {
    if (isStopped()) break;
    try {
      await run(supplier);
      ran.push(supplier.documentId);
    } catch (error) {
      strapi.log.error(`Supplier watch run of ${supplier.documentId} failed: ${errorMessage(error)}`);
    }
  }
  return ran;
};

// The next tick is scheduled only after the previous one ends, so ticks never overlap.
const createScheduler = ({
  tick,
  tickMs = DEFAULT_TICK_MS,
  startDelayMs = DEFAULT_START_DELAY_MS,
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  let timer = null;
  let stopped = true;
  let current = null;
  const schedule = (delay) => {
    if (stopped) return;
    timer = setTimer(run, delay);
    timer?.unref?.();
  };
  const run = async () => {
    timer = null;
    if (stopped) return;
    current = (async () => {
      try {
        await tick();
      } catch (error) {
        log(`Supplier watch tick failed: ${errorMessage(error)}`);
      }
    })();
    await current;
    current = null;
    schedule(tickMs);
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(startDelayMs);
    },
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
    idle: () => current ?? Promise.resolve(),
    get running() {
      return !stopped;
    },
  };
};

const schedulers = new WeakMap();

const startSupplierWatchScheduler = (strapi) => {
  if (strapi.config.get("supplier-watch.schedulerEnabled", false) !== true) return null;
  schedulers.get(strapi)?.stop();
  let scheduler = null;
  scheduler = createScheduler({
    tick: () => runDueSuppliers({ strapi, isStopped: () => !scheduler?.running }),
    tickMs: Number(strapi.config.get("supplier-watch.schedulerTickMs", DEFAULT_TICK_MS)) || DEFAULT_TICK_MS,
    startDelayMs: Number(strapi.config.get("supplier-watch.schedulerStartDelayMs", DEFAULT_START_DELAY_MS)) || 0,
    log: (message) => strapi.log.error(message),
  });
  schedulers.set(strapi, scheduler);
  scheduler.start();
  return scheduler;
};

const stopSupplierWatchScheduler = async (strapi, { timeoutMs } = {}) => {
  schedulers.get(strapi)?.stop();
  schedulers.delete(strapi);
  const configured = Number(strapi.config?.get?.("supplier-watch.shutdownWaitMs", DEFAULT_SHUTDOWN_WAIT_MS));
  const wait = timeoutMs ?? (Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_SHUTDOWN_WAIT_MS);
  const ended = await waitForSupplierRuns(wait);
  if (!ended) strapi.log?.warn?.("Supplier watch: a run was still going at shutdown; the next boot marks it failed");
  return ended;
};

const bootSupplierWatch = async (strapi) => {
  try {
    await resetInterruptedRuns(strapi);
  } catch (error) {
    strapi.log.error(`Supplier watch: interrupted runs were not reset: ${errorMessage(error)}`);
  }
  return startSupplierWatchScheduler(strapi);
};

// Only the process that serves HTTP boots the watch: `strapi console` and data transfers load the app
// without listening, and must neither reset a live run's lock nor start a second scheduler.
const bootSupplierWatchWhenListening = (strapi) => {
  const httpServer = strapi.server?.httpServer;
  if (!httpServer || typeof httpServer.once !== "function") return false;
  httpServer.once("listening", () => {
    bootSupplierWatch(strapi).catch((error) => strapi.log.error(`Supplier watch did not boot: ${errorMessage(error)}`));
  });
  return true;
};

module.exports = {
  DAY_MS,
  DEFAULT_FAILED_RETRY_MS,
  bootSupplierWatch,
  bootSupplierWatchWhenListening,
  createScheduler,
  dueSuppliers,
  isDue,
  runAndReport,
  runDueSuppliers,
  startSupplierWatchScheduler,
  stopSupplierWatchScheduler,
};
