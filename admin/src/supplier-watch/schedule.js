"use strict";

const { STALE_RUN_MS } = require("./crawl");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_INTERVAL_DAYS = 7;
const DEFAULT_RUN_HOUR = 3;
const DEFAULT_FAILED_RETRY_MS = DAY_MS;
// Runs start only inside the night hour: the slack covers a start late in that hour plus a DST shift, so
// the same hour of the due night is always eligible.
const DUE_SLACK_MS = 3 * HOUR_MS;
// Keeps a supplier from running twice in one night, including the hour that repeats when DST ends.
const MIN_GAP_MS = 2 * HOUR_MS;

const pickTimeZone = () => {
  for (const zone of ["Europe/Kyiv", "Europe/Kiev"]) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: zone });
      return zone;
    } catch {
      // Older ICU data knows only the former name.
    }
  }
  throw new Error("The Kyiv time zone is not available in this Node.js build");
};

const TIME_ZONE = pickTimeZone();
const hourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23" });
const dateTimeFormat = new Intl.DateTimeFormat("uk-UA", {
  timeZone: TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const kyivHour = (date) => Number(hourFormat.formatToParts(date).find((part) => part.type === "hour").value);

const formatKyiv = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  if (value === null || value === undefined || !Number.isFinite(date.getTime())) return null;
  return dateTimeFormat.format(date);
};

const runHourOf = (supplier) => {
  const hour = supplier?.runHour === null || supplier?.runHour === undefined ? NaN : Number(supplier.runHour);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_RUN_HOUR;
};

const intervalDaysOf = (supplier) => (Number(supplier?.intervalDays) >= 1 ? Number(supplier.intervalDays) : DEFAULT_INTERVAL_DAYS);

const isRunning = (supplier, now) => {
  if (supplier?.lastRunStatus !== "running") return false;
  const started = new Date(supplier.lastRunAt).getTime();
  return Number.isFinite(started) && now.getTime() - started < STALE_RUN_MS;
};

/** The earliest moment the interval allows the next scheduled run, or null when it may run at once. */
const earliestRunAt = (supplier, { failedRetryMs = DEFAULT_FAILED_RETRY_MS } = {}) => {
  if (!supplier?.lastScheduledRunAt) return null;
  const last = new Date(supplier.lastScheduledRunAt).getTime();
  if (!Number.isFinite(last)) return null;
  let wait = intervalDaysOf(supplier) * DAY_MS;
  if (supplier.lastScheduledRunStatus === "failed" && Number(failedRetryMs) > 0) wait = Math.min(wait, Number(failedRetryMs));
  return new Date(last + Math.max(wait - DUE_SLACK_MS, MIN_GAP_MS));
};

const failedRetryMsOf = (strapi) => {
  const value = Number(strapi.config?.get?.("supplier-watch.failedRetryMs", DEFAULT_FAILED_RETRY_MS));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_FAILED_RETRY_MS;
};

const inNightWindow = (supplier, now) => kyivHour(now) === runHourOf(supplier);

/**
 * Due inside the supplier's night hour (Kyiv time) once the interval since its last scheduled run has
 * passed. Manual runs never move it; a failed scheduled run is retried after `failedRetryMs` when that is
 * sooner than the interval, still only in the night hour.
 */
const isDue = (supplier, now, options = {}) => {
  if (supplier?.enabled !== true) return false;
  if (isRunning(supplier, now)) return false;
  if (!inNightWindow(supplier, now)) return false;
  const earliest = earliestRunAt(supplier, options);
  return earliest === null || now.getTime() >= earliest.getTime();
};

/** When the scheduler will next start this supplier, or null when it is disabled. */
const nextScheduledRunAt = (supplier, now, options = {}) => {
  if (supplier?.enabled !== true) return null;
  const earliest = earliestRunAt(supplier, options);
  let at = new Date(Math.max(now.getTime(), earliest?.getTime() ?? 0));
  for (let step = 0; step < 72; step += 1) {
    if (inNightWindow(supplier, at)) return at;
    at = new Date((Math.floor(at.getTime() / HOUR_MS) + 1) * HOUR_MS);
  }
  return null;
};

module.exports = {
  DAY_MS,
  DEFAULT_FAILED_RETRY_MS,
  DEFAULT_RUN_HOUR,
  DUE_SLACK_MS,
  HOUR_MS,
  MIN_GAP_MS,
  TIME_ZONE,
  earliestRunAt,
  failedRetryMsOf,
  formatKyiv,
  isDue,
  isRunning,
  kyivHour,
  nextScheduledRunAt,
  runHourOf,
};
