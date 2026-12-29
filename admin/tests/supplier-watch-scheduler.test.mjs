import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  DAY_MS,
  MAX_TICK_MS,
  bootSupplierWatchWhenListening,
  createScheduler,
  isDue,
  runDueSuppliers,
  startSupplierWatchScheduler,
  stopSupplierWatchScheduler,
  tickMsOf,
} = require("../src/supplier-watch/scheduler.js");
const { RUN_LEASE_MS, STALE_RUN_MS, withSupplierLock } = require("../src/supplier-watch/crawl.js");
const { SUPPLIER_UID } = require("../src/supplier-watch/content-types.js");
const { MIN_GAP_MS, earliestRunAt, kyivHour, nextScheduledRunAt } = require("../src/supplier-watch/schedule.js");

// 03:00 in Kyiv (UTC+2 in winter), the default night hour.
const NOW = new Date("2026-12-09T01:00:00.000Z");
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();

describe("supplier watch schedule", () => {
  test("a supplier is due in its night hour when its last scheduled run is older than its interval", () => {
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastScheduledRunAt: null }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastScheduledRunAt: ago(7 * DAY_MS) }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastScheduledRunAt: ago(7 * DAY_MS - 5 * 60 * 1000) }, NOW), true, "a run late in last week's night hour keeps this week's night");
    assert.equal(isDue({ enabled: true, intervalDays: 7, lastScheduledRunAt: ago(6 * DAY_MS) }, NOW), false);
    assert.equal(isDue({ enabled: true, intervalDays: 1, lastScheduledRunAt: ago(DAY_MS + 1) }, NOW), true);
    assert.equal(isDue({ enabled: true, intervalDays: null, lastScheduledRunAt: ago(6 * DAY_MS) }, NOW), false, "the default interval is a week");
    assert.equal(isDue({ enabled: false, intervalDays: 1, lastScheduledRunAt: null }, NOW), false);
    assert.equal(
      isDue({ enabled: true, intervalDays: 7, lastScheduledRunAt: ago(8 * DAY_MS), lastRunAt: ago(DAY_MS), lastRunStatus: "ok" }, NOW),
      true,
      "a later manual report or partial run does not delay the schedule"
    );
  });

  test("scheduled runs start only in the supplier's night hour, Kyiv time", () => {
    const fresh = { enabled: true, intervalDays: 7, lastScheduledRunAt: null };
    assert.equal(kyivHour(NOW), 3);
    assert.equal(isDue(fresh, new Date("2026-12-09T00:59:59.000Z")), false, "02:59 in Kyiv");
    assert.equal(isDue(fresh, new Date("2026-12-09T01:59:59.000Z")), true, "03:59 in Kyiv");
    assert.equal(isDue(fresh, new Date("2026-12-09T02:00:00.000Z")), false, "04:00 in Kyiv");
    assert.equal(isDue({ ...fresh, runHour: 0 }, new Date("2026-12-08T22:30:00.000Z")), true, "midnight in Kyiv is the previous UTC day");
    assert.equal(isDue({ ...fresh, runHour: 23 }, NOW), false);
    assert.equal(isDue({ ...fresh, runHour: null }, NOW), true, "the default hour is 3");
    assert.equal(isDue({ ...fresh, runHour: 3 }, new Date("2026-07-09T00:30:00.000Z")), true, "summer time is UTC+3");
    assert.equal(isDue({ ...fresh, runHour: 3 }, new Date("2026-07-09T01:30:00.000Z")), false);
  });

  test("the night hour follows the DST switches of Kyiv", () => {
    const fresh = { enabled: true, intervalDays: 1, lastScheduledRunAt: null };
    assert.equal(kyivHour(new Date("2026-03-29T00:30:00.000Z")), 2, "02:30 before clocks go forward");
    assert.equal(kyivHour(new Date("2026-03-29T01:00:00.000Z")), 4, "03:00 does not exist on the spring night");
    assert.equal(
      nextScheduledRunAt(fresh, new Date("2026-03-28T23:00:00.000Z")).toISOString(),
      "2026-03-30T00:00:00.000Z",
      "a 03:00 supplier skips the spring night and runs at 03:00 summer time the next night"
    );
    const firstPass = new Date("2026-10-25T00:10:00.000Z");
    const repeat = new Date("2026-10-25T01:10:00.000Z");
    const latePass = new Date("2026-10-25T01:59:00.000Z");
    assert.equal(kyivHour(firstPass), 3);
    assert.equal(kyivHour(repeat), 3, "03:00 repeats when clocks go back");
    assert.equal(isDue(fresh, firstPass), true);
    const ranOnce = { ...fresh, lastScheduledRunAt: firstPass.toISOString(), lastScheduledRunStatus: "failed" };
    assert.equal(isDue(ranOnce, repeat, { failedRetryMs: 60 * 1000 }), false, "no second run in the repeated hour");
    assert.equal(isDue(ranOnce, latePass, { failedRetryMs: 60 * 1000 }), false);
    assert.ok(MIN_GAP_MS > latePass.getTime() - firstPass.getTime());
    const weekly = { enabled: true, intervalDays: 7, lastScheduledRunAt: "2026-10-21T00:55:00.000Z", lastScheduledRunStatus: "ok" };
    assert.equal(isDue(weekly, new Date("2026-10-28T01:00:00.000Z")), true, "03:55 summer time last week, 03:00 winter time this week");
  });

  test("the interval keeps the same night hour each week, with slack for a late start", () => {
    const at = (iso) => ({ enabled: true, intervalDays: 7, lastScheduledRunAt: iso, lastScheduledRunStatus: "ok" });
    const lastWeek = at("2026-12-02T01:05:00.000Z");
    assert.equal(isDue(lastWeek, NOW), true, "03:05 last week makes 03:00 this week eligible");
    assert.equal(isDue(lastWeek, new Date("2026-12-08T01:30:00.000Z")), false, "a day early");
    const lateLastWeek = at("2026-12-02T01:59:00.000Z");
    assert.equal(isDue(lateLastWeek, NOW), true);
    assert.equal(earliestRunAt(lateLastWeek).toISOString(), "2026-12-08T22:59:00.000Z");
    assert.equal(nextScheduledRunAt(lastWeek, new Date("2026-12-03T12:00:00.000Z")).toISOString(), "2026-12-09T01:00:00.000Z");
    assert.equal(nextScheduledRunAt(lastWeek, new Date("2026-12-09T01:20:00.000Z")).toISOString(), "2026-12-09T01:20:00.000Z", "inside the hour it is now");
    assert.equal(nextScheduledRunAt({ ...lastWeek, enabled: false }, NOW), null);
  });

  test("a failed scheduled run waits for the next night window", () => {
    const failed = { enabled: true, intervalDays: 7, lastScheduledRunAt: "2026-12-08T01:10:00.000Z", lastScheduledRunStatus: "failed" };
    assert.equal(isDue(failed, new Date("2026-12-08T14:00:00.000Z")), false, "a day has not passed and it is daytime");
    assert.equal(isDue(failed, new Date("2026-12-09T00:30:00.000Z")), false, "02:30 is not the night hour");
    assert.equal(isDue(failed, NOW), true, "03:00 the next night");
    assert.equal(isDue(failed, NOW, { failedRetryMs: 6 * 60 * 60 * 1000 }), true);
    assert.equal(
      nextScheduledRunAt(failed, new Date("2026-12-08T03:00:00.000Z"), { failedRetryMs: 60 * 1000 }).toISOString(),
      NOW.toISOString(),
      "even a short retry delay waits for the next night hour"
    );
  });

  test("the tick is capped so every night hour sees a tick", () => {
    const strapiWith = (value) => ({ config: { get: (key, fallback) => (key === "supplier-watch.schedulerTickMs" ? value : fallback) } });
    assert.equal(tickMsOf(strapiWith(undefined)), 5 * 60 * 1000);
    assert.equal(tickMsOf(strapiWith(60 * 60 * 1000)), MAX_TICK_MS);
    assert.equal(tickMsOf(strapiWith(200)), 200);
    assert.equal(tickMsOf(strapiWith(0)), 5 * 60 * 1000);
  });

  test("a supplier whose turn comes after the night hour has ended waits for its next night", async () => {
    const suppliers = ["a", "b"].map((documentId, id) => ({ id, documentId, enabled: true, intervalDays: 7, lastScheduledRunAt: null }));
    const strapi = { db: { query: () => ({ findMany: async () => suppliers }) }, log: { error: () => {} } };
    let clock = NOW.getTime();
    const ran = await runDueSuppliers({
      strapi,
      now: () => new Date(clock),
      runOne: async () => {
        clock += 61 * 60 * 1000;
      },
    });
    assert.deepEqual(ran, ["a"]);
  });

  test("due suppliers run least recently scheduled first", async () => {
    const suppliers = [
      { id: 1, documentId: "daily", enabled: true, intervalDays: 1, lastScheduledRunAt: ago(DAY_MS) },
      { id: 2, documentId: "weekly", enabled: true, intervalDays: 7, lastScheduledRunAt: ago(8 * DAY_MS) },
      { id: 3, documentId: "fresh", enabled: true, intervalDays: 7, lastScheduledRunAt: null },
    ];
    const strapi = { db: { query: () => ({ findMany: async () => suppliers }) }, log: { error: () => {} } };
    const ran = await runDueSuppliers({ strapi, now: () => NOW, runOne: async () => {} });
    assert.deepEqual(ran, ["fresh", "weekly", "daily"]);
  });

  test("a supplier with a run in progress is not due until the run lock is stale", () => {
    const running = (startedAgo) => ({
      enabled: true,
      intervalDays: 7,
      lastScheduledRunAt: ago(8 * DAY_MS),
      lastRunAt: ago(startedAgo),
      lastRunStatus: "running",
    });
    assert.equal(isDue(running(30 * 60 * 1000), NOW), false);
    assert.equal(isDue(running(STALE_RUN_MS + 1000), NOW), true);
  });

  test("a failed scheduled run is retried the next night, other statuses wait for the interval", () => {
    const at = (lastScheduledRunStatus, days = 1) => ({ enabled: true, intervalDays: 7, lastScheduledRunAt: ago(days * DAY_MS), lastScheduledRunStatus });
    assert.equal(isDue(at("failed"), NOW), true);
    assert.equal(isDue(at("failed", 0.5), NOW), false);
    for (const status of ["blocked", "skipped", "partial", "ok", null]) assert.equal(isDue(at(status), NOW), false, status);
    assert.equal(
      isDue({ ...at("ok"), lastRunStatus: "failed", lastRunAt: ago(DAY_MS) }, NOW),
      false,
      "a failed manual run does not bring the scheduled run forward"
    );
    assert.equal(isDue(at("failed", 0.5), NOW, { failedRetryMs: DAY_MS / 4 }), true, "the retry delay is configurable");
    assert.equal(isDue(at("failed", 1 / 48), NOW, { failedRetryMs: 60 * 1000 }), false, "never twice in one night");
    assert.equal(isDue({ ...at("failed", 0.5), intervalDays: 1 }, NOW, { failedRetryMs: 3 * DAY_MS }), false, "never later than the interval");
    assert.equal(isDue({ ...at("failed", 1), intervalDays: 1 }, NOW, { failedRetryMs: 3 * DAY_MS }), true);
  });

  test("a stopped scheduler runs no further supplier of its tick", async () => {
    const suppliers = ["a", "b", "c"].map((documentId, id) => ({ id, documentId, enabled: true, intervalDays: 7, lastScheduledRunAt: null }));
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

  test("a supplier is not due while its run goes on, and is due once the lease of a dead run ends", () => {
    const running = { enabled: true, intervalDays: 7, lastScheduledRunAt: null, lastRunAt: ago(60 * 60 * 1000), lastRunStatus: "running" };
    const leaseUntil = (ms) => ({ ...running, runLeaseUntil: new Date(NOW.getTime() + ms).toISOString() });
    assert.equal(isDue(leaseUntil(1000), NOW), false);
    assert.equal(isDue({ ...leaseUntil(1000), lastRunAt: ago(STALE_RUN_MS + 1000) }, NOW), false, "a renewed lease outweighs the age of the run");
    assert.equal(isDue(leaseUntil(-1000), NOW), true);
    assert.equal(isDue({ ...leaseUntil(1000), lastRunStatus: "ok" }, NOW), false, "a lease outweighs the status too");
    assert.equal(isDue({ ...running, runLeaseUntil: null }, NOW), false, "a run of a version without leases is judged by its age");
  });

  test("due suppliers run one at a time and a failure does not stop the next", async () => {
    const suppliers = [
      { id: 1, documentId: "a", enabled: true, intervalDays: 7, lastScheduledRunAt: null },
      { id: 2, documentId: "b", enabled: true, intervalDays: 7, lastScheduledRunAt: ago(DAY_MS) },
      { id: 3, documentId: "c", enabled: true, intervalDays: 7, lastScheduledRunAt: ago(8 * DAY_MS) },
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

  test("the watch boots only once the HTTP server listens", async () => {
    const httpServer = new EventEmitter();
    const resets = [];
    const strapi = {
      server: { httpServer },
      config: { get: (key, fallback) => (key === "supplier-watch.schedulerEnabled" ? false : fallback) },
      log: { warn: () => {}, error: () => {} },
      db: {
        query: () => ({
          updateMany: async (query) => {
            resets.push(query);
            return { count: 0 };
          },
        }),
      },
    };
    assert.equal(bootSupplierWatchWhenListening(strapi), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(resets, [], "a console or data transfer that never listens leaves run locks alone");
    httpServer.emit("listening");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(resets.length, 1);
    assert.equal(resets[0].where.lastRunStatus, "running");
    assert.equal(bootSupplierWatchWhenListening({}), false, "no HTTP server, no boot");
    await stopSupplierWatchScheduler(strapi, { timeoutMs: 0 });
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
      listen: true,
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
      data: { name: "Scheduled", baseUrl: "https://supplier.test/", enabled: true, runHour: kyivHour(new Date()) },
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
    assert.equal(row.lastScheduledRunStatus, "skipped");
    assert.equal(new Date(row.lastScheduledRunAt).getTime(), new Date(row.lastRunAt).getTime());
    assert.equal(row.lastFullRunStatus, "skipped");
    assert.deepEqual(problems, []);
  });

  test("the boot of a process that only moderates reviews leaves live runs alone and fails dead ones, also later", async () => {
    const addRunning = async (name, leaseMs) => {
      const { id } = await strapi.documents(SUPPLIER_UID).create({ data: { name, baseUrl: "https://supplier.test/", enabled: false } });
      const data = { lastRunStatus: "running", lastRunAt: new Date(), runLeaseUntil: new Date(Date.now() + leaseMs) };
      await strapi.db.query(SUPPLIER_UID).update({ where: { id }, data });
      return id;
    };
    const statusOf = async (id) => (await strapi.db.query(SUPPLIER_UID).findOne({ where: { id } })).lastRunStatus;
    const live = await addRunning("Live", RUN_LEASE_MS);
    const dead = await addRunning("Dead", -1000);

    const config = { "supplier-watch.schedulerEnabled": false, "supplier-watch.commandsEnabled": true };
    const moderating = {
      server: { httpServer: new EventEmitter() },
      config: { get: (key, fallback) => config[key] ?? fallback },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      db: strapi.db,
    };
    const setTimer = globalThis.setTimeout;
    let check;
    globalThis.setTimeout = (run, delay, ...rest) => {
      if (delay === RUN_LEASE_MS) check = run;
      return setTimer(run, delay, ...rest);
    };
    try {
      bootSupplierWatchWhenListening(moderating);
      moderating.server.httpServer.emit("listening");
      const deadline = Date.now() + 5000;
      while ((!check || (await statusOf(dead)) === "running") && Date.now() < deadline) {
        await new Promise((resolve) => setTimer(resolve, 20));
      }
      assert.deepEqual([await statusOf(live), await statusOf(dead)], ["running", "failed"]);

      await strapi.db.query(SUPPLIER_UID).update({ where: { id: live }, data: { runLeaseUntil: new Date(Date.now() - 1000) } });
      await check();
      assert.equal(await statusOf(live), "failed", "a run that dies after the boot is noticed too");
    } finally {
      globalThis.setTimeout = setTimer;
      await stopSupplierWatchScheduler(moderating, { timeoutMs: 0 });
    }
  });
});
