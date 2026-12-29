"use strict";

const { SUPPLIER_UID } = require("./content-types");
const { RUN_LEASE_MS, cancelDealerSampleWaits, resetInterruptedRuns, waitForSupplierRuns } = require("./crawl");
const { runAndReport } = require("./run");
const { DAY_MS, DEFAULT_FAILED_RETRY_MS, failedRetryMsOf, isDue } = require("./schedule");
const { startCommandPoller, stopCommandPoller } = require("./commands");
const { createScheduler } = require("./loop");

const DEFAULT_TICK_MS = 5 * 60 * 1000;
const MAX_TICK_MS = 15 * 60 * 1000;
const DEFAULT_START_DELAY_MS = 60 * 1000;
const DEFAULT_SHUTDOWN_WAIT_MS = 10 * 1000;

const errorMessage = (error) => String(error?.message ?? error);

const SCHEDULE_FIELDS = [
  "id",
  "documentId",
  "name",
  "enabled",
  "intervalDays",
  "runHour",
  "lastRunAt",
  "lastRunStatus",
  "runLeaseUntil",
  "lastScheduledRunAt",
  "lastScheduledRunStatus",
];

const tickMsOf = (strapi) => {
  const value = Number(strapi.config.get("supplier-watch.schedulerTickMs", DEFAULT_TICK_MS));
  return Number.isFinite(value) && value > 0 ? Math.min(value, MAX_TICK_MS) : DEFAULT_TICK_MS;
};

const dueSuppliers = async (strapi, now) => {
  const suppliers = await strapi.db.query(SUPPLIER_UID).findMany({
    select: SCHEDULE_FIELDS,
    where: { enabled: true },
    orderBy: { id: "asc" },
  });
  const failedRetryMs = failedRetryMsOf(strapi);
  const lastScheduled = (supplier) => {
    const at = new Date(supplier.lastScheduledRunAt ?? 0).getTime();
    return Number.isFinite(at) ? at : 0;
  };
  return suppliers
    .filter((supplier) => isDue(supplier, now, { failedRetryMs }))
    .sort((a, b) => lastScheduled(a) - lastScheduled(b));
};

// Least recently run first, so a supplier that keeps the hour busy cannot starve the others.
const runDueSuppliers = async ({ strapi, now = () => new Date(), runOne, isStopped = () => false }) => {
  const run = runOne ?? ((supplier) => runAndReport({ strapi, supplier: supplier.documentId, scheduled: true }));
  const failedRetryMs = failedRetryMsOf(strapi);
  const ran = [];
  for (const supplier of await dueSuppliers(strapi, now())) {
    if (isStopped()) break;
    if (!isDue(supplier, now(), { failedRetryMs })) continue;
    try {
      await run(supplier);
      ran.push(supplier.documentId);
    } catch (error) {
      strapi.log.error(`Supplier watch run of ${supplier.documentId} failed: ${errorMessage(error)}`);
    }
  }
  return ran;
};

const schedulers = new WeakMap();
const runChecks = new WeakMap();

const startSupplierWatchScheduler = (strapi) => {
  if (strapi.config.get("supplier-watch.schedulerEnabled", false) !== true) return null;
  schedulers.get(strapi)?.stop();
  let scheduler = null;
  scheduler = createScheduler({
    tick: () => runDueSuppliers({ strapi, isStopped: () => !scheduler?.running }),
    tickMs: tickMsOf(strapi),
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
  runChecks.get(strapi)?.stop();
  runChecks.delete(strapi);
  cancelDealerSampleWaits(strapi);
  await stopCommandPoller(strapi);
  cancelDealerSampleWaits(strapi);
  const configured = Number(strapi.config?.get?.("supplier-watch.shutdownWaitMs", DEFAULT_SHUTDOWN_WAIT_MS));
  const wait = timeoutMs ?? (Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_SHUTDOWN_WAIT_MS);
  const ended = await waitForSupplierRuns(wait);
  if (!ended) strapi.log?.warn?.("Supplier watch: a run was still going at shutdown; it is marked failed once its lease ends");
  return ended;
};

const checkInterruptedRuns = async (strapi) => {
  try {
    await resetInterruptedRuns(strapi);
  } catch (error) {
    strapi.log.error(`Supplier watch: interrupted runs were not reset: ${errorMessage(error)}`);
  }
};

/** A run that died shortly before the boot still has its lease then, so the check is repeated. */
const startRunChecks = (strapi) => {
  runChecks.get(strapi)?.stop();
  const checks = createScheduler({ tick: () => checkInterruptedRuns(strapi), tickMs: RUN_LEASE_MS, startDelayMs: RUN_LEASE_MS });
  runChecks.set(strapi, checks);
  checks.start();
};

const bootSupplierWatch = async (strapi) => {
  await checkInterruptedRuns(strapi);
  startRunChecks(strapi);
  const scheduler = startSupplierWatchScheduler(strapi);
  if (strapi.config.get("supplier-watch.commandsEnabled", false) === true) {
    startCommandPoller(strapi, { supplierCommands: scheduler !== null });
  }
  return scheduler;
};

// Only the process that serves HTTP boots the watch: `strapi console` and data transfers load the app
// without listening, and must not start a second scheduler.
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
  MAX_TICK_MS,
  bootSupplierWatch,
  bootSupplierWatchWhenListening,
  createScheduler,
  dueSuppliers,
  isDue,
  runAndReport,
  runDueSuppliers,
  tickMsOf,
  startSupplierWatchScheduler,
  stopSupplierWatchScheduler,
};
