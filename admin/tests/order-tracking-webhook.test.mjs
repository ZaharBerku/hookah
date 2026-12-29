import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { DONE, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { startTracking, stopTracking } = require("../src/order-tracking/scheduler");
const { TRACKING, SHIPMENTS, PUSH, statusStamp } = require("../src/order-tracking/store");
const { syncOrder } = require("../src/order-tracking/sync");
const { readTrackingProgress } = require("../src/order-tracking/progress");

const secret = "testSecret123456".repeat(2);
const live = { mode: "live", verified: true, apiKey: "test-key", webhookSecret: secret };
const a = "20451623784535", b = "20451623784536";
const phone = "380500000000";
const notice = (number, code) => ({
  number,
  history_tracking: [
    { code, date: "2026-12-20T10:05:00.000000Z" },
    { code: "7", date: "2026-12-20T09:17:00.000000Z" },
  ],
});
const answer = (numbers, code = 7, extra = () => ({})) => Response.json({
  success: true,
  data: numbers.map((Number) => ({
    Number, StatusCode: code, OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
    PhoneRecipient: phone, DateCreated: "18-12-2026 13:00:00", CreatedOnTheBasis: [], Redelivery: 0,
    RecipientDateTime: code === 9 ? "20.12.2026 12:00:00" : "", ...extra(Number),
  })),
});

let app, strapi, f, time, calls, logs, timers, respond, active, peak;
const now = () => time;
const fetchImpl = async (url, { body }) => {
  if (url.startsWith("https://api.novapost.com/")) return new Response(null, { status: 503 });
  const request = JSON.parse(body);
  const numbers = request.methodProperties.Documents.map(({ DocumentNumber }) => DocumentNumber);
  calls.push([request.calledMethod, numbers]);
  peak = Math.max(peak, ++active);
  try {
    return await respond(numbers);
  } finally {
    active--;
  }
};
const options = () => ({
  now, fetchImpl,
  timers: {
    setTimeout(run, ms) {
      const timer = { run, at: time + ms, unref() { this.unreferenced = true; } };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  },
});
const advance = async (ms) => {
  time += ms;
  for (const timer of [...timers]) {
    if (timer.at > time) continue;
    timers.delete(timer);
    await timer.run();
  }
};
const start = async () => {
  const scheduler = startTracking(strapi, options());
  await scheduler.tick();
  return scheduler;
};
const tracked = async (numbers = [a], status = SHIPPED) => {
  const order = await f.insertOrder({ status, phone_number: phone, created_at: new Date("2026-12-18T09:00:00Z") });
  await f.db(TRACKING).insert({
    order_id: order.id, total: numbers.length, version: 1, status_stamp: statusStamp({ orderStatus: status }),
  });
  await f.db(SHIPMENTS).insert(numbers.map((ttn, i) => ({ order_id: order.id, slot: i + 1, ttn })));
  return order;
};
const postRaw = async (body, key, status) => {
  const response = await fetch(app.url + "/api/order-tracking/webhook", {
    method: "POST", headers: { "content-type": "application/json", ...(key && { "x-np-key": key }) },
    body, signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), status === 200 ? { ok: true } :
    { error: status === 503 ? "NOT_CONFIGURED" : "UNAUTHORIZED" });
};

const post = (body, key = secret, status = 200) => postRaw(JSON.stringify(body), key, status);
const subscribe = (numbers, code = "7") =>
  f.db(PUSH).insert(numbers.map((ttn) => ({ ttn, subscription_id: "sub", code })));

before(async () => {
  app = await startStrapi({ name: "tracking_webhook", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
beforeEach(async (t) => {
  await f.db(PUSH).delete();
  await f.db(SHIPMENTS).delete();
  await f.db(TRACKING).delete();
  time = Date.parse("2026-12-20T12:00:00Z");
  calls = [];
  logs = [];
  timers = new Set();
  active = peak = 0;
  respond = answer;
  strapi.config.set("order-tracking", { ...live });
  strapi.config.set("order-telegram", { publicUrl: "https://shop.example" });
  for (const level of ["info", "warn", "error"]) t.mock.method(strapi.log, level, (...args) => logs.push(args));
});
afterEach(async () => {
  await stopTracking(strapi);
  await strapi.db.settleTransactionHooks();
});
after(() => app?.stop());

test("disabled push and missing, wrong or differently sized keys never queue checks", async () => {
  await tracked();
  const scheduler = await start();
  calls.length = 0;
  strapi.config.set("order-tracking", { ...live, webhookSecret: "" });
  await post({ number: a }, secret, 503);
  strapi.config.set("order-tracking", { ...live });
  for (const key of [null, "short", "x".repeat(secret.length), secret + "x"]) await post({ number: a }, key, 401);
  await scheduler.tick();
  assert.deepEqual(calls, []);
  assert.ok(!logs.some(([line]) => line.startsWith("Order tracking check ")));
});

test("the route acknowledges before the carrier responds and checks every slot within the same window", async () => {
  const order = await tracked([a, b]);
  const scheduler = await start();
  assert.deepEqual(calls, [["getStatusDocuments", [a, b]]]);
  time += 1000;
  const gate = Promise.withResolvers();
  respond = async (numbers) => {
    await gate.promise;
    return answer(numbers, 9);
  };
  try {
    await post({ number: a });
  } finally {
    gate.resolve();
  }
  await scheduler.tick();
  assert.deepEqual(calls, [["getStatusDocuments", [a, b]], ["getStatusDocuments", [a, b]]]);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal(Number((await f.db(TRACKING).where({ order_id: order.id }).first()).poll_at), time);
  assert.ok(logs.some(([line]) => line.startsWith("Order tracking check ") && line.includes('"done":1')));
});

test("unknown and closed shipments, test numbers and invalid payloads get the same acknowledgment", async () => {
  await tracked([a], DONE);
  await tracked([b]);
  const scheduler = await start();
  calls.length = 0;
  for (const body of [{ number: "20500000000001" }, { number: a }, { number: "SHPL0000000001" },
    { number: Number(b) }, { number: "00000000000000" }, {}, [], "text", null]) await post(body);
  await scheduler.tick();
  assert.deepEqual(calls, []);
  assert.equal(timers.size, 0);
});

test("truncated JSON is authenticated and ignored without a carrier check", async () => {
  await tracked();
  const scheduler = await start();
  calls.length = 0;
  await postRaw('{"number":', secret, 200);
  await postRaw('{"number":', null, 401);
  await scheduler.tick();
  assert.deepEqual(calls, []);
  assert.ok(!logs.some(([line]) => line.startsWith("Order tracking check ")));
});

test("scalar JSON still requires authorization and other routes retain strict JSON parsing", async () => {
  await post(null, null, 401);
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "key" },
    body: "null",
  });
  assert.equal(response.status, 400);
});

test("pending waybills collapse by order with the latest hint per waybill", async () => {
  const scheduler = await start();
  await tracked([a, b]);
  scheduler.check({ ttn: a, hint: "9" });
  scheduler.check({ ttn: b, hint: "7" });
  await scheduler.check({ ttn: a, hint: "7" });
  assert.deepEqual(calls, [["getStatusDocuments", [a, b]]]);
  assert.equal(timers.size, 0);
});

test("a notification received during a sweep runs after it without overlapping requests", async () => {
  await tracked([a, b]);
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  respond = async (numbers) => {
    entered.resolve();
    await gate.promise;
    return answer(numbers);
  };
  const scheduler = startTracking(strapi, options());
  await entered.promise;
  try {
    await Promise.all([post({ number: a }), post({ number: b })]);
    assert.equal(calls.length, 1);
  } finally {
    gate.resolve();
  }
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(calls.length, 2);
  assert.equal(peak, 1);
});

test("a sweep requested during a check waits for it and polls both orders", async () => {
  const scheduler = await start();
  await tracked([a]);
  await tracked([b]);
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  respond = async (numbers) => {
    entered.resolve();
    await gate.promise;
    return answer(numbers);
  };
  const check = scheduler.check({ ttn: a, hint: null });
  await entered.promise;
  const sweep = scheduler.tick();
  gate.resolve();
  await Promise.all([check, sweep]);
  assert.deepEqual(calls, [["getStatusDocuments", [a]], ["getStatusDocuments", [a]], ["getStatusDocuments", [b]]]);
  assert.equal(peak, 1);
});

for (const result of ["old code", "network failure"]) {
  test("a same-window sweep completes an order after a notification check with " + result, async () => {
    const scheduler = await start();
    const order = await tracked();
    if (result === "network failure") respond = () => { throw new Error("offline"); };
    await scheduler.check({ ttn: a, hint: "9" });
    assert.equal(await f.statusOf(order), SHIPPED);
    time += 1000;
    respond = (numbers) => answer(numbers, 9);
    await scheduler.tick();
    assert.equal(calls.length, 2);
    assert.equal(await f.statusOf(order), DONE);
  });
}

test("a notification between two sweep ticks preserves the first sweep claim", async () => {
  await tracked();
  const first = time;
  const scheduler = await start();
  time += 1000;
  await scheduler.check({ ttn: a, hint: "7" });
  await scheduler.tick();
  assert.equal(calls.length, 2);
  const row = await f.db(TRACKING).first();
  assert.equal(Number(row.sweep_at), first);
  assert.equal(Number(row.poll_at), time);
});

test("a check just before the window boundary leaves the next sweep eligible", async () => {
  const scheduler = await start();
  await tracked();
  time += 899_999;
  await scheduler.check({ ttn: a, hint: null });
  time += 1;
  await scheduler.tick();
  assert.equal(calls.length, 2);
  assert.equal(Number((await f.db(TRACKING).first()).sweep_at), time);
});

test("an order whose parcels all send notifications is swept once a day", async () => {
  await tracked([a, b]);
  await subscribe([a, b]);
  const scheduler = await start();
  assert.equal(calls.length, 1);
  time += 900_000;
  await scheduler.tick();
  time = Date.parse("2026-12-20T23:59:59Z");
  await scheduler.tick();
  assert.equal(calls.length, 1);
  time += 1000;
  await scheduler.tick();
  assert.equal(calls.length, 2);
});

for (const [name, prepare] of [
  ["one parcel has sent no notification", async () => {
    await subscribe([a]);
    await subscribe([b], null);
  }],
  ["one parcel is leaving the subscription", async () => {
    await subscribe([a, b]);
    await f.db(PUSH).where({ ttn: b }).update({ removing: true });
  }],
  ["the carrier poll has not caught up with a notified status", async () => {
    await subscribe([a, b]);
    await f.db(PUSH).where({ ttn: b }).update({ code: "9" });
  }],
  ["notifications are switched off", async () => {
    await subscribe([a, b]);
    strapi.config.set("order-tracking", { ...live, webhookSecret: "" });
  }],
]) {
  test("the 15-minute sweep stays while " + name, async () => {
    await tracked([a, b]);
    await prepare();
    const scheduler = await start();
    time += 900_000;
    await scheduler.tick();
    assert.equal(calls.length, 2);
  });
}

test("matching codes without a normal carrier state keep the 15-minute sweep", async () => {
  const order = await tracked([a, b]);
  await subscribe([a, b], "9");
  respond = (numbers) => answer(numbers, 9, (number) => number === b ? { RecipientDateTime: "" } : {});
  const scheduler = await start();
  assert.equal((await f.db(TRACKING).first()).settled_at, null);
  const progress = (await readTrackingProgress(strapi, [order.id], time + 1_800_001)).get(order.id);
  assert.deepEqual([progress.delivered, progress.problem], [0, "stale"]);
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, 2);
});

test("a notification is confirmed by one regular sweep before the order returns to the daily sweep", async () => {
  await tracked();
  await subscribe([a], null);
  const scheduler = await start();
  await post(notice(a, 7));
  await scheduler.tick();
  const row = await f.db(PUSH).first();
  assert.deepEqual([row.code, Number(row.code_at)], ["7", Date.parse("2026-12-20T10:05:00Z") * 1000]);
  assert.equal(calls.length, 2);
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, 3);
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, 3);
});

test("an older or repeated notification keeps the recorded status, and an unclear one keeps the 15-minute sweep", async () => {
  await tracked();
  await subscribe([a], null);
  const scheduler = await start();
  const at = (code, date) => ({ number: a, history_tracking: [{ code, date }] });
  await post(at("7", "2026-12-20T10:05:00.000000Z"));
  await scheduler.tick();
  time += 900_000;
  await scheduler.tick();
  assert.equal(Number((await f.db(TRACKING).first()).settled_at), time);
  await post(at("5", "2026-12-20T10:03:00.000000Z"));
  await post(at("7", "2026-12-20T10:05:00.000000Z"));
  await scheduler.tick();
  const row = await f.db(PUSH).first();
  assert.deepEqual([row.code, Number(row.code_at)], ["7", Date.parse("2026-12-20T10:05:00Z") * 1000]);
  time += 900_000;
  await scheduler.tick();
  assert.equal(Number((await f.db(TRACKING).first()).settled_at), time);
  await post(at("8", "2026-12-20T10:05:00.000001Z"));
  assert.equal((await f.db(PUSH).first()).code, "8");
  for (const unclear of [at("9", "2026-12-20T10:05:00.000001Z"), { number: a }]) {
    await f.db(TRACKING).update({ settled_at: time });
    await f.db(PUSH).update({ code: "7" });
    await post(unclear);
    assert.equal((await f.db(PUSH).first()).code, "?");
    assert.equal((await f.db(TRACKING).first()).settled_at, null);
  }
  await scheduler.tick();
  const before = calls.length;
  time += 900_000;
  await scheduler.tick();
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, before + 2);
});

test("a notification that cannot be saved is refused and still checked", async () => {
  await tracked();
  const scheduler = await start();
  const connection = strapi.db.connection;
  let failing = true;
  strapi.db.connection = new Proxy(connection, {
    apply(target, self, args) {
      if (failing && args[0] === SHIPMENTS) {
        failing = false;
        throw new Error("offline");
      }
      return Reflect.apply(target, self, args);
    },
  });
  try {
    const response = await fetch(app.url + "/api/order-tracking/webhook", {
      method: "POST", headers: { "content-type": "application/json", "x-np-key": secret },
      body: JSON.stringify(notice(a, 7)), signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "UNAVAILABLE" });
  } finally {
    strapi.db.connection = connection;
  }
  await scheduler.tick();
  assert.equal(failing, false);
  assert.equal(calls.length, 2);
  assert.ok(!logs.some((line) => JSON.stringify(line).includes(a)));
});

test("a carrier answer requested before a notification is discarded", async () => {
  const order = await tracked();
  const scheduler = await start();
  time += 900_000;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  respond = async (numbers) => {
    entered.resolve();
    await gate.promise;
    return answer(numbers, 9);
  };
  const sweep = scheduler.tick();
  await entered.promise;
  respond = (numbers) => answer(numbers, 103);
  try {
    await post(notice(a, 103));
  } finally {
    gate.resolve();
  }
  await sweep;
  await scheduler.tick();
  assert.equal(calls.length, 3);
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("the 15-minute sweep keeps looking for a notified status that the carrier poll does not show yet", async () => {
  const order = await tracked();
  await subscribe([a]);
  const scheduler = await start();
  respond = () => { throw new Error("offline"); };
  await post(notice(a, 9));
  await scheduler.tick();
  respond = answer;
  await advance(60_000);
  assert.equal(calls.length, 3);
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, 4);
  time += 900_000;
  respond = (numbers) => answer(numbers, 9);
  await scheduler.tick();
  assert.equal(calls.length, 5);
  assert.equal(await f.statusOf(order), DONE);
});

test("a daily sweep whose answer is discarded is repeated at the next 15-minute run", async () => {
  const order = await tracked();
  await subscribe([a]);
  const scheduler = await start();
  time = Date.parse("2026-12-21T00:00:00Z");
  respond = async (numbers) => {
    await f.orders().where({ id: order.id }).update({ updated_at: new Date(time) });
    return answer(numbers, 9);
  };
  await scheduler.tick();
  assert.equal(await f.statusOf(order), SHIPPED);
  time += 900_000;
  respond = (numbers) => answer(numbers, 9);
  await scheduler.tick();
  assert.equal(calls.length, 3);
  assert.equal(await f.statusOf(order), DONE);
});

test("a notification acknowledged just before a restart still gets a sweep within 15 minutes", async () => {
  const order = await tracked();
  await subscribe([a]);
  await start();
  await stopTracking(strapi);
  await post(notice(a, 9));
  assert.equal(calls.length, 1);
  time += 900_000;
  respond = (numbers) => answer(numbers, 9);
  await start();
  assert.equal(calls.length, 2);
  assert.equal(await f.statusOf(order), DONE);
});

test("an edited recipient or a missing carrier answer keeps the 15-minute sweep", async () => {
  const order = await tracked();
  await subscribe([a]);
  const scheduler = await start();
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000001" });
  time += 900_000;
  respond = () => answer([]);
  await scheduler.tick();
  assert.equal(calls.length, 2);
  time += 900_000;
  await scheduler.tick();
  assert.equal(calls.length, 3);
});

test("a newer lagging notification gets a full minute before the only retry", async () => {
  const scheduler = await start();
  await tracked();
  await scheduler.check({ ttn: a, hint: "9" });
  await advance(55_000);
  await scheduler.check({ ttn: a, hint: "9" });
  assert.equal(timers.size, 1);
  await advance(5000);
  assert.equal(calls.length, 2);
  await advance(54_999);
  assert.equal(calls.length, 2);
  await advance(1);
  assert.equal(calls.length, 3);
  await advance(60_000);
  assert.equal(calls.length, 3);
  assert.equal(timers.size, 0);
});

for (const [first, second, retries] of [[7, 9, 1], [9, 7, 1], [7, "7", 0]]) {
  test("tied latest codes " + first + " and " + second + (retries ? " cause one retry" : " need no retry"), async () => {
    await tracked();
    const scheduler = await start();
    calls.length = 0;
    const date = "2026-12-20T10:05:00.000002Z";
    await post({ number: a, history_tracking: [
      { date: "2026-12-20T10:05:00.000001Z", code: 9 },
      { date, code: first }, { date, code: second },
    ] });
    await scheduler.tick();
    assert.equal(timers.size, retries);
    await advance(60_000);
    await advance(60_000);
    assert.equal(calls.length, 1 + retries);
    assert.equal(timers.size, 0);
  });
}

test("only the newest dated code triggers one second look when tracking lags", async () => {
  const order = await tracked();
  const scheduler = await start();
  calls.length = 0;
  await post(notice(a, 9));
  await scheduler.tick();
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(timers.size, 1);
  assert.ok([...timers][0].unreferenced);
  await advance(59_999);
  assert.equal(calls.length, 1);
  await advance(1);
  assert.equal(calls.length, 2);
  await advance(60_000);
  assert.equal(calls.length, 2);
  assert.equal(timers.size, 0);
});

test("a matching numeric status and a missing history need no retry", async () => {
  await tracked();
  const scheduler = await start();
  const offsets = { number: a, history_tracking: [
    { code: "9", date: "2026-12-20T11:00:00+02:00" },
    { code: "7", date: "2026-12-20T10:00:00Z" },
  ] };
  for (const body of [notice(a, "7"), { number: a }, offsets]) {
    await post(body);
    await scheduler.tick();
    assert.equal(timers.size, 0);
  }
  assert.equal(calls.length, 4);
});

test("a failed request without a hint retries once and logs only outcome counts", async () => {
  const scheduler = await start();
  const order = await tracked();
  logs.length = 0;
  respond = () => { throw new Error([a, order.id, secret, phone, live.apiKey].join(" ")); };
  await scheduler.check({ ttn: a, hint: null });
  assert.equal(timers.size, 1);
  await advance(60_000);
  assert.equal(calls.length, 2);
  assert.equal(timers.size, 0);
  assert.equal(logs.length, 2);
  for (const [line, ...extra] of logs) {
    assert.deepEqual(extra, []);
    assert.match(line, /^Order tracking check \{/);
    const counts = JSON.parse(line.slice("Order tracking check ".length));
    assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0), 1);
    for (const key of Object.keys(counts)) {
      assert.ok(["waiting", "failed", "problem", "done", "shipped", "skipped", "stale"].includes(key));
    }
  }
});

test("stop clears pending checks and retry timers", async () => {
  const scheduler = await start();
  await tracked();
  await scheduler.check({ ttn: a, hint: "9" });
  assert.equal(timers.size, 1);
  scheduler.check({ ttn: a, hint: null });
  await scheduler.stop();
  assert.equal(timers.size, 0);
  await advance(60_000);
  await post({ number: a });
  assert.equal(calls.length, 1);
});

test("the pending map admits 1000 distinct waybills, drops the next and accepts hint updates", async () => {
  const scheduler = await start();
  await tracked([a]);
  await tracked([b]);
  for (let i = 0; i < 999; i++) scheduler.check({ ttn: String(30000000000000 + i), hint: null });
  scheduler.check({ ttn: a, hint: "9" });
  scheduler.check({ ttn: b, hint: "7" });
  await scheduler.check({ ttn: a, hint: "7" });
  assert.deepEqual(calls, [["getStatusDocuments", [a]]]);
  assert.equal(timers.size, 0);
});

test("on-demand checks leave dry-run orders untouched and return string codes in live mode", async () => {
  const order = await tracked();
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  const before = await f.db(TRACKING).first();
  assert.deepEqual(await syncOrder(strapi, order.id, options()), { outcome: "skipped", codes: null });
  assert.deepEqual(calls, []);
  assert.deepEqual(await f.db(TRACKING).first(), before);
  assert.equal((await f.db(SHIPMENTS).first()).carrier, null);
  strapi.config.set("order-tracking", { ...live });
  assert.deepEqual(await syncOrder(strapi, order.id, options()), { outcome: "waiting", codes: new Map([[a, "7"]]) });
});
