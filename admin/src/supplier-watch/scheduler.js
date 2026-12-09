"use strict";

const { SUPPLIER_UID } = require("./content-types");
const { runSupplier } = require("./run");
const { sendRunReport } = require("./telegram");

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_DAYS = 7;
const DEFAULT_TICK_MS = 60 * 60 * 1000;
const DEFAULT_START_DELAY_MS = 60 * 1000;
// Keeps a weekly run on the same hourly tick instead of drifting by one tick each week.
const DUE_SLACK_MS = 10 * 60 * 1000;

const errorMessage = (error) => String(error?.message ?? error);

const isDue = (supplier, now) => {
  if (supplier?.enabled !== true) return false;
  if (!supplier.lastRunAt) return true;
  const days = Number(supplier.intervalDays) >= 1 ? Number(supplier.intervalDays) : DEFAULT_INTERVAL_DAYS;
  const last = new Date(supplier.lastRunAt).getTime();
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= days * DAY_MS - DUE_SLACK_MS;
};

const dueSuppliers = async (strapi, now) => {
  const suppliers = await strapi.db.query(SUPPLIER_UID).findMany({
    select: ["id", "documentId", "name", "enabled", "intervalDays", "lastRunAt", "lastRunStatus"],
    where: { enabled: true },
    orderBy: { id: "asc" },
  });
  return suppliers.filter((supplier) => isDue(supplier, now));
};

/** Runs one supplier and sends its report; the report never fails the run. */
const runAndReport = async ({ strapi, supplier, mode = null, watchDocumentIds = null, deps = {} }) => {
  const result = await runSupplier({ strapi, supplier, mode, watchDocumentIds, deps });
  const telegram = await (deps.sendReport ?? sendRunReport)({ strapi, result });
  return { result, telegram };
};

/** Runs the due suppliers one after another; a failing supplier does not stop the others. */
const runDueSuppliers = async ({ strapi, now = () => new Date(), runOne }) => {
  const run = runOne ?? ((supplier) => runAndReport({ strapi, supplier: supplier.documentId }));
  const ran = [];
  for (const supplier of await dueSuppliers(strapi, now())) {
    try {
      await run(supplier);
      ran.push(supplier.documentId);
    } catch (error) {
      strapi.log.error(`Supplier watch run of ${supplier.documentId} failed: ${errorMessage(error)}`);
    }
  }
  return ran;
};

/** Calls `tick` after `startDelayMs` and then `tickMs` after each tick ends, so ticks never overlap. */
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
  stopSupplierWatchScheduler(strapi);
  const scheduler = createScheduler({
    tick: () => runDueSuppliers({ strapi }),
    tickMs: Number(strapi.config.get("supplier-watch.schedulerTickMs", DEFAULT_TICK_MS)) || DEFAULT_TICK_MS,
    startDelayMs: Number(strapi.config.get("supplier-watch.schedulerStartDelayMs", DEFAULT_START_DELAY_MS)) || 0,
    log: (message) => strapi.log.error(message),
  });
  schedulers.set(strapi, scheduler);
  scheduler.start();
  return scheduler;
};

const stopSupplierWatchScheduler = (strapi) => {
  schedulers.get(strapi)?.stop();
  schedulers.delete(strapi);
};

module.exports = {
  DAY_MS,
  createScheduler,
  dueSuppliers,
  isDue,
  runAndReport,
  runDueSuppliers,
  startSupplierWatchScheduler,
  stopSupplierWatchScheduler,
};
