import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { CONFIRMED, DONE, createOrderFixtures } from "./order-fixtures.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  bootOrderReportWhenListening,
  createReconcileScheduler,
  kyivClock,
  reconcileOrders,
  startOrderReportReconcile,
  stopOrderReportReconcile,
} = require("../src/order-report/reconcile.js");
const { TRACKING, SHIPMENTS, trackingConfig } = require("../src/order-tracking/store");
const { resetLayoutCache } = require("../src/order-report/layout.js");
const { changeOrderItems } = require("../src/api/order/utils/order-item-changes.js");
const { REASON } = require("../src/order-telegram/texts.js");

const INCOME = "Доходи";
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-15T10:00:00.000Z");

let app;
let strapi;
let f;
let productSequence = 0;

before(async () => {
  app = await startStrapi({ name: "order_report_reconcile" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());
beforeEach(async () => {
  resetLayoutCache();
  const old = new Date("2000-01-01T00:00:00.000Z");
  await f.orders().update({ created_at: old, updated_at: old, delivery_loss_changed_at: null });
});

const daysAgo = (days) => new Date(NOW.getTime() - days * DAY_MS);

const createOrder = async ({ created, updated = created }) => {
  productSequence += 1;
  const product = await f.createProduct({ name: `Reconcile item ${productSequence}`, price: 120, stock: 10 });
  const order = await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]);
  await f.orders().where("id", order.id).update({ created_at: created, updated_at: updated });
  return order;
};

const captureLog = (level) => {
  const lines = [];
  const original = strapi.log[level];
  strapi.log[level] = (message) => lines.push(String(message));
  return { lines, restore: () => (strapi.log[level] = original) };
};

const withConfig = async (values, work) => {
  const previous = Object.fromEntries(
    Object.keys(values).map((key) => [key, strapi.config.get(`order-report.${key}`)])
  );
  for (const [key, value] of Object.entries(values)) strapi.config.set(`order-report.${key}`, value);
  try {
    return await work();
  } finally {
    for (const [key, value] of Object.entries(previous)) strapi.config.set(`order-report.${key}`, value);
  }
};

const fakeTimers = () => {
  const pending = new Set();
  return {
    setTimer: (callback, ms) => {
      const handle = { callback, ms };
      pending.add(handle);
      return handle;
    },
    clearTimer: (handle) => pending.delete(handle),
    pending,
    fire() {
      const [handle] = pending;
      assert.ok(handle, "no timer is pending");
      pending.delete(handle);
      handle.callback();
    },
  };
};

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};

const createOldOrders = async (count) => {
  const orders = [];
  for (let index = 0; index < count; index += 1) orders.push(await createOrder({ created: daysAgo(90) }));
  return orders;
};

const SUMMARY = { total: 0, synced: 0, unchanged: 0, failed: 0, stopped: false };

test("syncs orders created or updated within the window, oldest first, and pauses between them", async () => {
  const updatedLately = await createOrder({ created: daysAgo(10), updated: daysAgo(1) });
  const recent = await createOrder({ created: daysAgo(2) });
  const tooOld = await createOrder({ created: daysAgo(20), updated: daysAgo(9) });
  const middle = await createOrder({ created: daysAgo(6) });
  const fake = createFakeSheet();
  const pauses = [];

  const result = await reconcileOrders(strapi, {
    now: NOW,
    client: fake.client,
    pauseMs: 1500,
    sleep: async (ms) => pauses.push(ms),
  });

  assert.deepEqual(result, { ...SUMMARY, total: 3, synced: 3 });
  assert.deepEqual(pauses, [1500, 1500]);
  assert.equal(fake.findRow(INCOME, "B", updatedLately.id), 2);
  assert.equal(fake.findRow(INCOME, "B", middle.id), 3);
  assert.equal(fake.findRow(INCOME, "B", recent.id), 4);
  assert.equal(fake.findRow(INCOME, "B", tooOld.id), 0);
});

test("a second run finds nothing to write", async () => {
  await createOrder({ created: daysAgo(1) });
  await createOrder({ created: daysAgo(3) });
  const fake = createFakeSheet();
  await reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });
  const writes = fake.writes().length;

  const result = await reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });

  assert.deepEqual(result, { ...SUMMARY, total: 2, unchanged: 2 });
  assert.equal(fake.writes().length, writes);
});

test("an addition to an old order brings it back into the reconciliation window", async () => {
  const order = await createOrder({ created: daysAgo(90) });
  const [item] = await f.storedItems(order);
  const result = await changeOrderItems(strapi, order.id, {
    kind: "add",
    lines: [{ compositeId: item.compositeId, odId: item.odId, quantity: 2 }],
  });
  assert.equal(result.outcome, "changed");

  const fake = createFakeSheet();
  const summary = await reconcileOrders(strapi, { client: fake.client, pauseMs: 0 });
  assert.deepEqual(summary, { ...SUMMARY, total: 1, synced: 1 });
  assert.equal(fake.cell(INCOME, "G2"), 360);
});

test("removal and restoration bring an old order back into sheet reconciliation", async () => {
  const order = await createOrder({ created: daysAgo(90) });
  const [item] = await f.storedItems(order);
  await changeOrderItems(strapi, order.id, {
    kind: "add",
    lines: [{ compositeId: item.compositeId, odId: item.odId, quantity: 2 }],
  });
  const fake = createFakeSheet();
  for (const [kind, total] of [["remove", 240], ["restore", 360]]) {
    await f.orders().where("id", order.id).update({ updated_at: daysAgo(90) });
    const result = await changeOrderItems(strapi, order.id, {
      kind, reason: REASON.clientRefused, lines: [{ position: 2, quantity: 1 }],
    });
    assert.equal(result.outcome, "changed");
    const summary = await reconcileOrders(strapi, { client: fake.client, pauseMs: 0 });
    assert.deepEqual(summary, { ...SUMMARY, total: 1, synced: 1 });
    assert.equal(fake.cell(INCOME, "G2"), total);
  }
});

test("a delivery loss recorded or cleared inside the window brings an old order back into sheet reconciliation", async () => {
  const [recorded, cleared, outside] = await createOldOrders(3);
  const loss = (order, amount, changedAt) =>
    f.orders().where("id", order.id).update({ delivery_loss: amount, delivery_loss_changed_at: changedAt });
  await loss(recorded, 180, daysAgo(1));
  await loss(cleared, null, daysAgo(2));
  await loss(outside, 180, daysAgo(30));

  const fake = createFakeSheet();
  const summary = await reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });

  assert.deepEqual(summary, { ...SUMMARY, total: 2, synced: 2 });
  const rows = new Map([2, 3].map((row) => [fake.cell(INCOME, `B${row}`), fake.cell(INCOME, `Y${row}`)]));
  assert.equal(rows.get(recorded.id), 180);
  assert.ok(rows.has(cleared.id) && !rows.get(cleared.id));
});

for (const reconcileDays of [1, 2]) {
  test(`a delivery loss saved while a nightly run was reading is reconciled by the next run, window setting ${reconcileDays}`, async () => {
    const [recorded, cleared] = await createOldOrders(2);
    const loss = (order, amount, changedAt) =>
      f.orders().where("id", order.id).update({ delivery_loss: amount, delivery_loss_changed_at: changedAt });
    await loss(cleared, 180, daysAgo(0.5));
    const fake = createFakeSheet();
    const nightly = (now) => reconcileOrders(strapi, { now, client: fake.client, pauseMs: 0 });

    await withConfig({ reconcileDays }, async () => {
      assert.deepEqual(await nightly(NOW), { ...SUMMARY, total: 1, synced: 1 });
      // Both commands took their time just before that run read the orders and committed after it.
      const stamped = new Date(NOW.getTime() - 7);
      await loss(recorded, 180, stamped);
      await loss(cleared, null, stamped);
      assert.deepEqual(await nightly(new Date(NOW.getTime() + DAY_MS)), { ...SUMMARY, total: 2, synced: 2 });
    });

    const lossCell = (order) => fake.cell(INCOME, `Y${fake.findRow(INCOME, "B", order.id)}`);
    assert.equal(lossCell(recorded), 180);
    assert.ok(!lossCell(cleared));
  });
}

test("one failing order is logged and the others are still synced", async () => {
  const first = await createOrder({ created: daysAgo(3) });
  const second = await createOrder({ created: daysAgo(2) });
  const third = await createOrder({ created: daysAgo(1) });
  const fake = createFakeSheet();
  fake.failNext("batchUpdate", new Error("Google said no"));
  const errors = captureLog("error");
  const infos = captureLog("info");

  let result;
  try {
    result = await reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });
  } finally {
    errors.restore();
    infos.restore();
  }

  assert.deepEqual(result, { ...SUMMARY, total: 3, synced: 2, failed: 1 });
  assert.deepEqual(errors.lines, [`Order report reconcile: order ${first.id} failed: Google said no`]);
  assert.deepEqual(infos.lines, ["Order report reconcile: 3 orders, 2 synced, 0 unchanged, 1 failed"]);
  assert.equal(fake.findRow(INCOME, "B", first.id), 0);
  assert.ok(fake.findRow(INCOME, "B", second.id) > 0);
  assert.ok(fake.findRow(INCOME, "B", third.id) > 0);
});

test("three failures in a row stop the run", async () => {
  for (let day = 5; day >= 1; day -= 1) await createOrder({ created: daysAgo(day) });
  const fake = createFakeSheet();
  const broken = Object.fromEntries(
    Object.keys(fake.client).map((method) => [
      method,
      async () => {
        throw new Error("The headers of the sheet do not match");
      },
    ])
  );
  const errors = captureLog("error");

  let result;
  try {
    result = await reconcileOrders(strapi, { now: NOW, client: broken, pauseMs: 0 });
  } finally {
    errors.restore();
  }

  assert.deepEqual(result, { ...SUMMARY, total: 5, failed: 3, stopped: true });
  assert.equal(errors.lines.length, 4);
  assert.match(errors.lines[3], /stopped after 3 failed orders in a row/);
});

test("does nothing when Google Sheets is not configured", async () => {
  await createOrder({ created: daysAgo(1) });

  assert.deepEqual(await reconcileOrders(strapi, { now: NOW, client: null }), SUMMARY);
  assert.equal(startOrderReportReconcile(strapi), null);
  assert.equal(bootOrderReportWhenListening(strapi), false);
  assert.equal(await stopOrderReportReconcile(strapi), true);
});

test("starts only when the credentials are present and stops cleanly", async () => {
  const timers = fakeTimers();
  await withConfig({ sheetId: "sheet", clientEmail: "robot@example.com", privateKey: "key" }, async () => {
    const scheduler = startOrderReportReconcile(strapi, timers);
    assert.ok(scheduler);
    assert.equal(scheduler.running, true);
    assert.equal(timers.pending.size, 1);

    assert.equal(await stopOrderReportReconcile(strapi), true);
    assert.equal(scheduler.running, false);
    assert.equal(timers.pending.size, 0);
  });
});

test("Kyiv dates follow the Kyiv calendar day, not UTC", () => {
  assert.deepEqual(kyivClock(new Date("2026-12-15T21:30:00.000Z")), { day: "2026-12-15", hour: 23 });
  assert.deepEqual(kyivClock(new Date("2026-12-15T22:30:00.000Z")), { day: "2026-12-16", hour: 0 });
  assert.deepEqual(kyivClock(new Date("2026-07-15T21:30:00.000Z")), { day: "2026-07-16", hour: 0 });
});

test("runs once per Kyiv day at or after the reconcile hour", async () => {
  const clock = { now: new Date("2026-12-15T01:30:00.000Z") };
  const runs = [];
  const timers = fakeTimers();
  const scheduler = createReconcileScheduler({
    strapi,
    now: () => clock.now,
    reconcile: async (_strapi, options) => {
      runs.push(options.now.toISOString());
      return SUMMARY;
    },
    ...timers,
  });
  scheduler.start();
  try {
    const at = async (iso) => {
      clock.now = new Date(iso);
      timers.fire();
      await scheduler.tick();
    };
    await at("2026-12-15T01:30:00.000Z");
    assert.deepEqual(runs, []);
    await at("2026-12-15T02:05:00.000Z");
    assert.deepEqual(runs, ["2026-12-15T02:05:00.000Z"]);
    await at("2026-12-15T09:00:00.000Z");
    assert.equal(runs.length, 1);
    await at("2026-12-16T01:59:00.000Z");
    assert.equal(runs.length, 1);
    await at("2026-12-16T02:00:00.000Z");
    assert.deepEqual(runs.slice(1), ["2026-12-16T02:00:00.000Z"]);
    assert.equal(timers.pending.size, 1);
  } finally {
    await scheduler.stop();
  }
});

test("the day turns at Kyiv midnight", async () => {
  await withConfig({ reconcileHour: 0 }, async () => {
    const clock = { now: new Date("2026-12-15T21:30:00.000Z") };
    let runs = 0;
    const scheduler = createReconcileScheduler({
      strapi,
      now: () => clock.now,
      reconcile: async () => {
        runs += 1;
        return SUMMARY;
      },
      ...fakeTimers(),
    });
    scheduler.start();
    try {
      await scheduler.tick();
      assert.equal(runs, 1);
      clock.now = new Date("2026-12-15T21:59:00.000Z");
      await scheduler.tick();
      assert.equal(runs, 1);
      clock.now = new Date("2026-12-15T22:30:00.000Z");
      await scheduler.tick();
      assert.equal(runs, 2);
    } finally {
      await scheduler.stop();
    }
  });
});

test("a tick during a run does not start a second run", async () => {
  const clock = { now: new Date("2026-12-15T05:00:00.000Z") };
  const gate = deferred();
  let runs = 0;
  const timers = fakeTimers();
  const scheduler = createReconcileScheduler({
    strapi,
    now: () => clock.now,
    reconcile: async () => {
      runs += 1;
      await gate.promise;
      return SUMMARY;
    },
    ...timers,
  });
  scheduler.start();
  try {
    timers.fire();
    assert.equal(scheduler.busy, true);
    clock.now = new Date("2026-12-16T05:00:00.000Z");
    timers.fire();
    timers.fire();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runs, 1);

    gate.resolve();
    await scheduler.tick();
    assert.equal(scheduler.busy, false);
    timers.fire();
    await scheduler.tick();
    assert.equal(runs, 2);
  } finally {
    await scheduler.stop();
  }
});

test("stopping during a run halts it before the next order and waits for it", async () => {
  const orders = [];
  for (let day = 3; day >= 1; day -= 1) orders.push(await createOrder({ created: daysAgo(day) }));
  const fake = createFakeSheet();
  let scheduler;
  let stopping;
  const client = {
    ...fake.client,
    batchUpdate: async (data) => {
      await fake.client.batchUpdate(data);
      stopping ??= scheduler.stop();
    },
  };
  scheduler = createReconcileScheduler({
    strapi,
    now: () => new Date("2026-12-15T05:00:00.000Z"),
    reconcile: (target, options) => reconcileOrders(target, { ...options, now: NOW, client, pauseMs: 0 }),
    ...fakeTimers(),
  });
  scheduler.start();

  const result = await scheduler.tick();

  assert.equal(await stopping, true);
  assert.deepEqual(result, { ...SUMMARY, total: 3, synced: 1, stopped: true });
  assert.ok(fake.findRow(INCOME, "B", orders[0].id) > 0);
  assert.equal(fake.findRow(INCOME, "B", orders[1].id), 0);
  assert.equal(scheduler.running, false);
  assert.equal(scheduler.tick(), null);
});

test("stop gives up waiting after the timeout", async () => {
  const gate = deferred();
  const scheduler = createReconcileScheduler({
    strapi,
    now: () => new Date("2026-12-15T05:00:00.000Z"),
    reconcile: () => gate.promise,
    ...fakeTimers(),
  });
  scheduler.start();
  const run = scheduler.tick();

  assert.equal(await scheduler.stop({ waitMs: 10 }), false);
  gate.resolve(SUMMARY);
  await run;
});

for (const mode of ["live", "off", "dry-run"]) {
  test(`nightly tracking coverage with ${mode} mode includes each eligible order once`, async (t) => {
    const previous = strapi.config.get("order-tracking");
    strapi.config.set("order-tracking", { mode, apiKey: "test", verified: true });
    t.after(() => strapi.config.set("order-tracking", previous));
    const old = await createOrder({ created: daysAgo(30) });
    const recent = await createOrder({ created: daysAgo(1) });
    const empty = await createOrder({ created: daysAgo(30) });
    await f.orders().where({ id: old.id }).update({ status: CONFIRMED });
    await f.db(TRACKING).insert([old, recent, empty].map(({ id }) => ({
      order_id: id, version: 1, total: id === empty.id ? 0 : 2,
    })));
    t.after(async () => {
      await f.db(TRACKING).whereIn("order_id", [old.id, recent.id, empty.id]).delete();
    });
    const fake = createFakeSheet();
    const run = () => reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });
    const total = mode === "live" ? 3 : 1;
    assert.deepEqual(await run(), { ...SUMMARY, total, synced: total });
    assert.equal(fake.findRow(INCOME, "B", recent.id), total + 1);
    if (mode === "live") {
      assert.equal(fake.findRow(INCOME, "B", old.id), 2);
      assert.equal(fake.findRow(INCOME, "B", empty.id), 3);
      await f.orders().where({ id: old.id }).update({ status: DONE });
      assert.deepEqual(await run(), { ...SUMMARY, total: 2, unchanged: 2 });
    }
  });
}

test("reconciliation still covers recent orders without tracking tables", async (t) => {
  const previous = strapi.config.get("order-tracking");
  t.after(() => strapi.config.set("order-tracking", previous));
  strapi.config.set("order-tracking", { mode: "live", apiKey: "test", verified: true });
  assert.equal(trackingConfig(strapi).mode, "live");
  await createOrder({ created: daysAgo(30) });
  const recent = await createOrder({ created: daysAgo(1) });
  for (const table of [TRACKING, SHIPMENTS]) {
    await f.db.schema.renameTable(table, table + "_hidden");
    t.after(async () => {
      await f.db.schema.renameTable(table + "_hidden", table);
    });
  }
  const fake = createFakeSheet();
  const result = await reconcileOrders(strapi, { now: NOW, client: fake.client, pauseMs: 0 });
  assert.deepEqual(result, { ...SUMMARY, total: 1, synced: 1 });
  assert.equal(fake.findRow(INCOME, "B", recent.id), 2);
});
