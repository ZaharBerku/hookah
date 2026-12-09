import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  DAY_MS,
  createScheduler,
  isDue,
  runDueSuppliers,
  startSupplierWatchScheduler,
  stopSupplierWatchScheduler,
} = require("../src/supplier-watch/scheduler.js");
const { withSupplierLock } = require("../src/supplier-watch/crawl.js");
const { SUPPLIER_UID } = require("../src/supplier-watch/content-types.js");

const NOW = new Date("2026-12-09T03:00:00.000Z");
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();

describe("supplier watch schedule", () => {
  test("a supplier is due when enabled and its last run is older than its interval", () => {
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastRunAt: null }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastRunAt: ago(7 * DAY_MS) }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastRunAt: ago(7 * DAY_MS - 5 * 60 * 1000) }, NOW), true, "within the slack of one tick");
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastRunAt: ago(6 * DAY_MS) }, NOW), false);
    assert.equal(isDue({ enabled: true, intervalDays: 1, lastRunAt: ago(DAY_MS + 1) }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: null, lastRunAt: ago(6 * DAY_MS) }, NOW), false, "the default interval is a week");
    assert.equal(isDue({ enabled: false, intervalDays: 1, lastRunAt: null }, NOW), false);
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastRunAt: ago(30 * 60 * 1000) }, NOW), false, "a run that just started is not due");
  });

  test("a failed run is retried after a day, other statuses wait for the interval", () => {
    const at = (lastRunStatus, days = 1) => ({ enabled: true, intervalDays: 7, lastRunAt: ago(days * DAY_MS), lastRunStatus });
    assert.equal(isDue(at("failed"), NOW), true);
    assert.equal(isDue(at("failed", 0.5), NOW), false);
    for (const status of ["blocked", "skipped", "partial", "ok", "running", null]) assert.equal(isDue(at(status), NOW), false, status);
    assert.equal(isDue(at("failed", 0.5), NOW, { failedRetryMs: DAY_MS / 4 }), true, "the retry delay is configurable");
    assert.equal(isDue({ ...at("failed", 0.5), intervalDays: 1 }, NOW, { failedRetryMs: 3 * DAY_MS }), false, "never later than the interval");
    assert.equal(isDue({ ...at("failed", 1), intervalDays: 1 }, NOW, { failedRetryMs: 3 * DAY_MS }), true);
  });

  test("a stopped scheduler runs no further supplier of its tick", async () => {
    const suppliers = ["a", "b", "c"].map((documentId, id) => ({ id, documentId, enabled: true, intervalDays: 7, lastRunAt: null }));
    const strapi = { db: { query: () => ({ findMany: async () => suppliers }) }, log: { error: () => {} } };
    let stopped = false;
    const ran = await runDueSuppliers({
      strapi,
      now: () => NOW,
      isStopped: () => stopped,
      runOne: async (supplier) => {
        if (supplier.documentId === "a") stopped = true;
      },
    });
    assert.deepEqual(ran, ["a"]);
  });

  test("shutdown waits for a run in progress, up to a timeout", async () => {
    const calls = [];
    const fakeStrapi = {
      config: { get: (key, fallback) => fallback },
      log: { error: (message) => calls.push(["error", message]), warn: (message) => calls.push(["warn", message]) },
      db: { query: () => ({ updateMany: async () => ({ count: 1 }) }) },
    };
    let finish;
    const running = withSupplierLock({ strapi: fakeStrapi, supplier: { id: 1, documentId: "slow" } }, () => new Promise((resolve) => {
      finish = resolve;
    }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await stopSupplierWatchScheduler(fakeStrapi, { timeoutMs: 20 }), false);
    assert.match(calls.at(-1)[1], /still going at shutdown/);
    const waiting = stopSupplierWatchScheduler(fakeStrapi, { timeoutMs: 5000 });
    finish({ status: "ok" });
    assert.equal(await waiting, true);
    assert.equal((await running).value.status, "ok");
    assert.equal(await stopSupplierWatchScheduler(fakeStrapi, { timeoutMs: 0 }), true, "nothing to wait for");
  });

  test("a failing lock release is logged and the run result is still returned", async () => {
    const errors = [];
    const writes = [];
    const fakeStrapi = {
      log: { error: (message) => errors.push(message) },
      db: {
        query: () => ({
          updateMany: async ({ data }) => {
            writes.push(data.lastRunStatus);
            if (data.lastRunStatus !== "running") throw new Error("database went away");
            return { count: 1 };
          },
        }),
      },
    };
    const supplier = { id: 1, documentId: "release" };
    const outcome = await withSupplierLock({ strapi: fakeStrapi, supplier }, async () => ({ status: "partial" }));
    assert.deepEqual(outcome, { locked: true, value: { status: "partial" } });
    assert.deepEqual(writes, ["running", "partial"]);
    assert.match(errors[0], /run status of release was not saved: database went away/);
    const again = await withSupplierLock({ strapi: fakeStrapi, supplier }, async () => ({ status: "ok" }));
    assert.equal(again.locked, true, "the in-process lock is released anyway");
  });

  test("due suppliers run one at a time and a failure does not stop the next", async () => {
    const suppliers = [
      { id: 1, documentId: "a", enabled: true, intervalDays: 7, lastRunAt: null },
      { id: 2, documentId: "b", enabled: true, intervalDays: 7, lastRunAt: ago(DAY_MS) },
      { id: 3, documentId: "c", enabled: true, intervalDays: 7, lastRunAt: ago(8 * DAY_MS) },
    ];
    const errors = [];
    const queries = [];
    const strapi = {
      db: {
        query: () => ({
          findMany: async (query) => {
            queries.push(query);
            return suppliers;
          },
        }),
      },
      log: { error: (message) => errors.push(message) },
    };
    let active = 0;
    const order = [];
    const ran = await runDueSuppliers({
      strapi,
      now: () => NOW,
      runOne: async (supplier) => {
        active += 1;
        assert.equal(active, 1, "never two runs at once");
        order.push(supplier.documentId);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        if (supplier.documentId === "a") throw new Error("boom");
      },
    });
    assert.deepEqual(queries[0].where, { enabled: true });
    assert.deepEqual(order, ["a", "c"]);
    assert.deepEqual(ran, ["c"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /a failed: boom/);
  });

  test("the timer ticks after the start delay, then after each tick ends, and stops cleanly", async () => {
    const timers = [];
    const cleared = [];
    const logs = [];
    let ticks = 0;
    const scheduler = createScheduler({
      tickMs: 3600_000,
      startDelayMs: 60_000,
      log: (message) => logs.push(message),
      tick: async () => {
        ticks += 1;
        if (ticks === 2) throw new Error("tick broke");
      },
      setTimer: (fn, delay) => {
        const timer = { fn, delay };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => cleared.push(timer),
    });
    scheduler.start();
    scheduler.start();
    assert.deepEqual(timers.map((timer) => timer.delay), [60_000]);
    await timers[0].fn();
    assert.equal(ticks, 1);
    assert.deepEqual(timers.map((timer) => timer.delay), [60_000, 3600_000]);
    await timers[1].fn();
    assert.equal(ticks, 2);
    assert.match(logs[0], /tick broke/);
    assert.equal(timers.length, 3, "a failed tick still schedules the next one");
    scheduler.stop();
    assert.deepEqual(cleared, [timers[2]]);
    await timers[2].fn();
    assert.equal(ticks, 2, "a stopped scheduler does not tick");
    assert.equal(scheduler.running, false);
  });

  test("the scheduler does not start when the config disables it", () => {
    const strapi = { config: { get: (key, fallback) => (key === "supplier-watch.schedulerEnabled" ? false : fallback) } };
    assert.equal(startSupplierWatchScheduler(strapi), null);
  });
});

describe("supplier watch scheduler on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  const problems = [];

  before(async () => {
    app = await startStrapi({
      name: "supplier_watch_scheduler",
      env: {
        SUPPLIER_WATCH_SCHEDULER: "true",
        SUPPLIER_WATCH_START_DELAY_MS: "0",
        SUPPLIER_WATCH_TICK_MS: "200",
        TELEGRAM_BOT_TOKEN: "",
      },
    });
    strapi = app.strapi;
    for (const level of ["error", "warn"]) {
      const original = strapi.log[level].bind(strapi.log);
      strapi.log[level] = (message, ...rest) => {
        problems.push([level, String(message)]);
        return original(message, ...rest);
      };
    }
  });

  after(() => app?.stop());

  test("boots with the scheduler on and no Telegram config, and runs a due supplier", async () => {
    assert.equal(strapi.config.get("supplier-watch.schedulerEnabled"), true);
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Scheduled", baseUrl: "https://supplier.test/", enabled: true },
    });
    const deadline = Date.now() + 10_000;
    let row;
    do {
      await new Promise((resolve) => setTimeout(resolve, 100));
      row = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    } while (row.lastRunStatus !== "skipped" && Date.now() < deadline);
    assert.equal(row.lastRunStatus, "skipped", "a supplier without watches is run and skipped");
    assert.equal(row.lastRunSummary.reason, "no-watches");
    assert.ok(row.lastRunAt);
    assert.deepEqual(problems, []);
  });
});
