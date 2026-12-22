import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { CANCELLED, CONFIRMED, DONE, PROCESSING, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { parseTracking } = require("../src/order-tracking/commands");
const { applyTracking } = require("../src/order-tracking/operations");
const { startTracking, stopTracking } = require("../src/order-tracking/scheduler");
const { TRACKING, SHIPMENTS } = require("../src/order-tracking/store");
const { pushConfig, syncPush, queuePushSync } = require("../src/order-tracking/push");

const base = "https://api.novapost.com/v.1.0";
const auth = base + "/clients/authorization?apiKey=test%2Bkey";
const subscribers = base + "/tracking-push/subscribers";
const list = subscribers + "?page=1";
const numbers = subscribers + "/42/numbers";
const secret = "testSecret123456".repeat(2);
const live = { mode: "live", verified: true, apiKey: "test+key", webhookSecret: " " + secret + " " };
const url = "https://shop.example/api/order-tracking/webhook";
const subscription = {
  type: "numbers", url, isActive: true, contentType: "application/json",
  secretToken: secret, secretTokenHeaderName: "X-NP-Key",
};
const empty = { added: 0, missed: 0, removed: 0, failed: 0 };
const a = "20500000000001";
const b = "20500000000002";
const c = "20500000000003";
const table = "order_tracking_push";
let app, strapi, f, logs, calls, time;
const now = () => time;
const recorded = () => f.db(table).orderBy("ttn").pluck("ttn");
const tracked = async (ttns, status = PROCESSING, total = ttns.length) => {
  const order = await f.insertOrder({ status });
  await f.db(TRACKING).insert({ order_id: order.id, total, version: 1 });
  await f.db(SHIPMENTS).insert(ttns.map((ttn, i) => ({ order_id: order.id, slot: i + 1, ttn })));
  return order;
};

before(async () => {
  app = await startStrapi({ name: "tracking_push", listen: true });
  f = createOrderFixtures(app.strapi);
});
beforeEach(async () => {
  await f.db(SHIPMENTS).delete();
  await f.db(TRACKING).delete();
  await f.db(table).delete();
  logs = [];
  calls = [];
  time = Date.parse("2026-12-20T12:00:00Z");
  const { db, config, server } = app.strapi;
  const log = (...args) => logs.push(args);
  strapi = { db, config, server, log: { info: log, warn: log, error: log, debug: log } };
  config.set("order-tracking", { ...live });
  config.set("order-telegram", { publicUrl: " https://shop.example/// " });
});
afterEach(async () => {
  await stopTracking(strapi);
  await strapi.db.settleTransactionHooks();
});
after(() => app?.stop());

const carrier = (respond) => async (path, options) => {
  const { method, headers, body, cache, redirect, signal } = options;
  const call = { path: String(path), method, headers: new Headers(headers), cache, redirect, signal,
    body: body && JSON.parse(body) };
  calls.push(call);
  const response = await respond?.(call);
  if (response) return response;
  if (call.path === auth) return Response.json({ jwt: "test-jwt" });
  if (call.path === list) return Response.json({ current_page: 1, last_page: 0, per_page: 15, total: 0, items: [] });
  if (call.path === subscribers) return Response.json({ id: 42 }, { status: 201 });
  if (method === "PUT") return new Response(null, { status: 204 });
  if (method === "DELETE") return Response.json({ status: "success" });
  if (call.path === numbers) return Response.json({ addedNumbers: call.body.numbers, missedNumbers: [] });
  return new Response(null, { status: 500 });
};

test("the sweep finishes before push starts and a rejected request logs only counters", async () => {
  await tracked([a]);
  const fetchImpl = carrier(({ path }) => {
    if (path === "https://api.novaposhta.ua/v2.0/json/") return Response.json({ success: true, data: [] });
    if (path === numbers) throw new Error([path, a, secret, live.apiKey, "test-jwt"].join(" "));
  });
  const scheduler = startTracking(strapi, { now, fetchImpl });
  await scheduler.tick();
  assert.deepEqual(calls.map(({ path }) => path), ["https://api.novaposhta.ua/v2.0/json/", auth, list, subscribers, numbers]);
  assert.equal(logs.length, 2);
  assert.match(logs[0][0], /^Order tracking \{/);
  assert.deepEqual(logs[1], ["Order tracking push " + JSON.stringify({ ...empty, failed: 1 })]);
  for (const value of [a, secret, live.apiKey, "test-jwt", "https://", "sweep failed"]) {
    assert.ok(!JSON.stringify(logs).includes(value));
  }
});

test("a tracking command queues one refresh after commit and none after rollback", async () => {
  const order = await f.insertOrder({ status: PROCESSING });
  const calls = [];
  strapi.orderTrackingPushRunner = async () => {
    calls.push(strapi.db.inTransaction());
    throw new Error(secret);
  };
  const add = () => applyTracking(strapi, order.id, parseTracking(a), {
    messageId: 100, actor: "admin", admin: true, now: () => new Date(time),
  });
  await assert.rejects(strapi.db.transaction(async () => {
    assert.equal((await add()).outcome, "tracking");
    throw new Error("rollback");
  }), /rollback/);
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(calls, []);
  assert.equal((await add()).outcome, "tracking");
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(calls, [false]);
  assert.equal((await add()).outcome, "duplicate");
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(calls, [false]);
  assert.ok(!JSON.stringify(logs).includes(secret));
});

const run = (respond, signal) => syncPush(strapi, { fetchImpl: carrier(respond), now, signal });

test("queued sync logs only non-zero counters even when a failure resolves normally", async () => {
  strapi.orderTrackingPushRunner = () => run(({ path }) => {
    throw new Error([path, a, secret, live.apiKey, "test-jwt"].join(" "));
  });
  queuePushSync(strapi);
  await new Promise(setImmediate);
  assert.deepEqual(logs, [["Order tracking push " + JSON.stringify({ ...empty, failed: 1 })]]);
  logs.length = 0;
  strapi.orderTrackingPushRunner = () => empty;
  queuePushSync(strapi);
  await new Promise(setImmediate);
  assert.deepEqual(logs, []);
});

test("disabled or malformed configuration makes no requests and queues no work", async () => {
  let queued = 0;
  strapi.orderTrackingPushRunner = () => { queued++; };
  for (const [change, publicUrl = "https://shop.example"] of [
    [{ mode: "dry-run" }], [{ verified: false }], [{ apiKey: "" }], [{ webhookSecret: "" }],
    [{ webhookSecret: secret + "-" }], [{ webhookSecret: secret.slice(1) }], [{ webhookSecret: "x".repeat(601) }],
    [{}, "http://shop.example"], [{}, "https://"], [{}, ""],
  ]) {
    strapi.config.set("order-tracking", { ...live, ...change });
    strapi.config.set("order-telegram", { publicUrl });
    assert.deepEqual(pushConfig(strapi), { enabled: false });
    assert.deepEqual(await run(), empty);
    queuePushSync(strapi);
  }
  assert.equal(queued, 0);
  assert.deepEqual(calls, []);
});

test("creates a numbers subscription and records only requested confirmed numbers of active orders", async () => {
  assert.deepEqual(pushConfig(strapi), { enabled: true, apiKey: live.apiKey, secret, url });
  await tracked([a], PROCESSING);
  await tracked([b], CONFIRMED);
  await tracked([c], SHIPPED);
  await tracked(["20500000000004"], CANCELLED);
  await tracked(["20500000000005"], DONE);
  await tracked(["20500000000006"], PROCESSING, 0);
  const summary = await run(({ path }) => path === numbers &&
    Response.json({ addedNumbers: [a, a, c, "20500000000004"], missedNumbers: [b] }));
  assert.deepEqual(calls.map(({ method, path, body }) => [method, path, body]), [
    ["GET", auth, undefined], ["GET", list, undefined], ["POST", subscribers, subscription],
    ["POST", numbers, { numbers: [a, b, c] }],
  ]);
  for (const call of calls) {
    assert.equal(call.headers.get("Authorization"), call.path === auth ? null : "test-jwt");
    if (call.body) assert.equal(call.headers.get("content-type"), "application/json");
    assert.equal(call.redirect, "error");
    assert.equal(call.cache, "no-store");
    assert.ok(call.signal instanceof AbortSignal);
  }
  assert.deepEqual(summary, { ...empty, added: 2, missed: 1 });
  assert.deepEqual(await recorded(), [a, c]);
});

test("numeric results confirm only requested numbers and retry missed numbers", async () => {
  await tracked([a, b]);
  const result = await run(({ path }) => path === numbers &&
    Response.json({ addedNumbers: [Number(a), Number(c)], missedNumbers: [Number(b), Number(c)] }));
  assert.deepEqual(await recorded(), [a]);
  assert.deepEqual(result, { ...empty, added: 1, missed: 1 });
  calls.length = 0;
  assert.deepEqual(await run(), { ...empty, added: 1 });
  assert.deepEqual(calls.map(({ body }) => body), [{ numbers: [b] }]);
});

test("a trailing slash on the listed webhook URL refreshes the numbers subscription without creating one", async () => {
  const result = await run(({ path }) => path === list && Response.json({ last_page: 1, items: [
    { id: 41, type: "account", url: url + "/" },
    { id: 42, type: "numbers", url: url + "/" },
  ] }));
  assert.deepEqual(result, empty);
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ["GET", auth], ["GET", list], ["PUT", subscribers + "/42"],
  ]);
  assert.deepEqual(calls.at(-1).body, subscription);
});

test("refreshes only the first matching subscription, including matches on later pages", async () => {
  await tracked([a]);
  const page2 = subscribers + "?page=2";
  const respond = ({ path }) => {
    if (path === list) return Response.json({ last_page: 2, items: [
      { id: 3, type: "numbers", url: url + "/other" }, { id: 4, type: "account", url },
    ] });
    if (path === page2) return Response.json({ last_page: 2, items: [
      { id: "42", type: "numbers", url, isActive: false }, { id: 43, type: "numbers", url },
    ] });
  };
  assert.deepEqual(await run(respond), { ...empty, added: 1 });
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ["GET", auth], ["GET", list], ["GET", page2], ["PUT", subscribers + "/42"], ["POST", numbers],
  ]);
  assert.deepEqual(calls[3].body, subscription);
  calls.length = 0;
  assert.deepEqual(await run(), empty);
  assert.deepEqual(calls, []);
});

test("a plain-text successful update allows numbers to be added", async () => {
  await tracked([a]);
  const update = new Response("OK", { status: 200 });
  const result = await run(({ path, method }) => {
    if (path === list) return Response.json({ last_page: 1, items: [{ id: 42, type: "numbers", url }] });
    if (method === "PUT") return update;
  });
  assert.deepEqual(result, { ...empty, added: 1 });
  assert.equal(update.bodyUsed, true);
  assert.deepEqual(await recorded(), [a]);
});

test("an update refused as missing clears the recorded notifications", async () => {
  await tracked([a]);
  await f.db(table).insert({ ttn: a, subscription_id: "42", code: "5", code_at: 1 });
  const summary = await run(({ path, method }) => {
    if (path === list) return Response.json({ last_page: 1, items: [{ id: 42, type: "numbers", url }] });
    if (method === "PUT") return new Response(null, { status: 404 });
  });
  assert.equal(summary.failed, 1);
  assert.deepEqual(await f.db(table).first("code", "code_at"), { code: null, code_at: null });
});

test("stops after 20 pages without creating a duplicate on an incomplete search", async () => {
  const summary = await run(({ path }) => path !== auth && Response.json({ last_page: 21, items: [] }));
  assert.equal(summary.failed, 1);
  assert.equal(calls.length, 21);
  assert.equal(calls.at(-1).path, subscribers + "?page=20");
});

test("failed authorization, lookup or update preserves confirmations and retries the full update", async () => {
  await tracked([a, b]);
  await f.db(table).insert({ ttn: a, subscription_id: "42" });
  const found = () => Response.json({ last_page: 1, items: [{ id: 42, type: "numbers", url }] });
  for (const respond of [
    () => Response.json({ jwt: "" }),
    ({ path }) => path === list && Response.json({ error: "unavailable" }),
    ({ path }) => path === list ? found() : new Response(null, { status: 503 }),
  ]) {
    assert.deepEqual(await run(respond), { ...empty, failed: 1 });
    assert.deepEqual(await recorded(), [a]);
  }
  assert.ok(!calls.some(({ path }) => path === numbers));
  calls.length = 0;
  assert.equal((await run(({ path }) => path === list && found())).added, 1);
  assert.deepEqual(calls.map(({ path }) => path), [list, subscribers + "/42", numbers]);
  assert.deepEqual(calls.at(-1).body, { numbers: [b] });
});

test("clears old confirmations before creation and resends all open numbers after a missing id", async () => {
  await tracked([a, b]);
  await f.db(table).insert({ ttn: a, subscription_id: "42" });
  let atCreation;
  const result = await run(async ({ path }) => {
    if (path !== subscribers) return;
    atCreation = await recorded();
    return Response.json({}, { status: 201 });
  });
  assert.deepEqual(result, { ...empty, failed: 1 });
  assert.deepEqual(atCreation, []);
  assert.deepEqual(await recorded(), []);
  calls.length = 0;
  const retry = await run(({ path }) => path === list &&
    Response.json({ last_page: 1, items: [{ id: 42, type: "numbers", url }] }));
  assert.deepEqual(calls.map(({ path }) => path), [list, subscribers + "/42", numbers]);
  assert.deepEqual(calls.at(-1).body, { numbers: [a, b] });
  assert.deepEqual(retry, { ...empty, added: 2 });
  assert.deepEqual(await recorded(), [a, b]);
});

for (const status of ["success", "partial_success", "error", "unavailable"]) {
  test("removing a completed order and a detached shipment handles " + status, async () => {
    const order = await tracked([a]);
    await tracked([b, c]);
    assert.equal((await run()).added, 3);
    await f.orders().where({ id: order.id }).update({ status: DONE });
    await f.db(SHIPMENTS).where({ ttn: b }).delete();
    calls.length = 0;
    const result = await run(() => Response.json({ status }, { status: status === "unavailable" ? 503 : 200 }));
    assert.deepEqual(calls.map(({ path, method, body }) => [path, method, body]),
      [[numbers, "DELETE", { numbers: [a, b] }]]);
    const ok = ["success", "partial_success"].includes(status);
    assert.deepEqual(await recorded(), ok ? [c] : [a, b, c]);
    assert.equal(result.removed, ok ? 2 : 0);
    assert.equal(result.failed > 0, !ok);
  });
}

test("retries missed numbers on the next run and refreshes the token at 45 minutes", async () => {
  await tracked([a]);
  const missed = ({ path }) => path === numbers &&
    Response.json({ addedNumbers: [], missedNumbers: [a] }, { status: 400 });
  assert.deepEqual(await run(missed), { ...empty, missed: 1 });
  assert.deepEqual(await recorded(), []);
  calls.length = 0;
  time += 45 * 60_000 - 1;
  assert.equal((await run(missed)).missed, 1);
  time++;
  assert.equal((await run()).added, 1);
  assert.deepEqual(calls.map(({ path }) => path), [numbers, auth, numbers]);
  assert.deepEqual(await recorded(), [a]);
});

test("chunks adds and removals into batches of at most 100", async () => {
  const ttns = Array.from({ length: 201 }, (_, i) => String(20600000000000 + i));
  for (let i = 0; i < ttns.length; i += 70) await tracked(ttns.slice(i, i + 70));
  assert.equal((await run()).added, 201);
  await f.db(SHIPMENTS).delete();
  assert.equal((await run()).removed, 201);
  for (const method of ["POST", "DELETE"]) {
    const batches = calls.filter((call) => call.path === numbers && call.method === method);
    assert.deepEqual(batches.map(({ body }) => body.numbers.length), [100, 100, 1]);
    assert.deepEqual(batches.flatMap(({ body }) => body.numbers), ttns);
  }
});

for (const rejected of [1, 2]) {
  test("retries exactly once after a 401 with " + rejected + " rejected tokens", async () => {
    await tracked([a]);
    let attempts = 0;
    const summary = await run(({ path }) => {
      if (path === auth) return Response.json({ jwt: "token-" + attempts });
      if (path === numbers && ++attempts <= rejected) return new Response(null, { status: 401 });
    });
    assert.deepEqual(calls.map(({ path }) => path), [auth, list, subscribers, numbers, auth, numbers]);
    assert.deepEqual(calls.filter(({ path }) => path === numbers).map(({ headers }) => headers.get("Authorization")),
      ["token-0", "token-1"]);
    assert.equal(summary.failed, rejected - 1);
    assert.deepEqual(await recorded(), rejected === 1 ? [a] : []);
  });
}

test("a missing subscription forces a fresh lookup on the next run", async () => {
  await tracked([a]);
  assert.equal((await run()).added, 1);
  await f.db(table).update({ code: "5", code_at: 1 });
  await tracked([b]);
  assert.equal((await run(({ path }) => path === numbers && new Response(null, { status: 404 }))).failed, 1);
  assert.deepEqual(await recorded(), [a]);
  assert.deepEqual(await f.db(table).first("code", "code_at"), { code: null, code_at: null });
  calls.length = 0;
  const replacement = subscribers + "/43/numbers";
  const summary = await run(({ path }) => {
    if (path === subscribers) return Response.json({ id: 43 }, { status: 201 });
    if (path === replacement) return Response.json({ addedNumbers: [b], missedNumbers: [a] });
  });
  assert.deepEqual(calls.map(({ path }) => path), [list, subscribers, replacement]);
  assert.deepEqual(calls.at(-1).body, { numbers: [a, b] });
  assert.deepEqual(summary, { ...empty, added: 1, missed: 1 });
  assert.deepEqual(await recorded(), [b]);
});

test("bad responses, timeouts, redirects and network failures never acknowledge a number or leak details", async (t) => {
  await tracked([a]);
  const privateData = [auth, a, secret, live.apiKey, "test-jwt"].join(" ");
  const timeout = t.mock.method(AbortSignal, "timeout");
  for (const fail of [
    () => { throw new Error(privateData); },
    () => { throw new DOMException(privateData, "TimeoutError"); },
    () => new Response(privateData),
    () => Response.json({ addedNumbers: [a], missedNumbers: [], large: "x".repeat(2 * 1024 * 1024) }),
    () => Response.json({ addedNumbers: [a], missedNumbers: [] }, { headers: { "content-length": "2097153" } }),
    () => Response.redirect("https://other.example"),
    () => Response.json({ addedNumbers: [a] }, { status: 500 }),
    () => Response.json({ addedNumbers: a, missedNumbers: [] }),
  ]) {
    const result = await run(({ path }) => path === numbers && fail());
    assert.deepEqual(result, { ...empty, failed: 1 });
    assert.deepEqual(await recorded(), []);
  }
  assert.equal(timeout.mock.callCount(), calls.length);
  assert.ok(timeout.mock.calls.every(({ arguments: args }) => args[0] === 10_000));
  const controller = new AbortController();
  await run(() => {
    controller.abort();
    return Response.json({ addedNumbers: [a], missedNumbers: [] });
  }, controller.signal);
  assert.ok(calls.at(-1).signal.aborted);
  assert.deepEqual(await recorded(), []);
  assert.deepEqual(logs, []);
});

test("overlapping requests coalesce into one later run with fresh state", async () => {
  await tracked([a]);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const respond = async ({ path }) => {
    if (path !== numbers) return;
    started.resolve();
    await resume.promise;
    return Response.json({ addedNumbers: [], missedNumbers: [a, b] }, { status: 400 });
  };
  const first = run(respond);
  await started.promise;
  await tracked([b]);
  const others = [run(respond), run(respond)];
  assert.equal(calls.length, 4);
  resume.resolve();
  await Promise.all([first, ...others]);
  assert.deepEqual(calls.filter(({ path }) => path === numbers).map(({ body }) => body.numbers), [[a], [a, b]]);
});

test("a sweep with no push changes emits no push log", async () => {
  await startTracking(strapi, { now, fetchImpl: carrier() }).tick();
  assert.deepEqual(calls.map(({ path }) => path), [auth, list, subscribers]);
  assert.equal(logs.length, 1);
  assert.match(logs[0][0], /^Order tracking \{/);
});

test("a restart with a different subscription resends every open number and forgets closed ones", async () => {
  const closed = await tracked([c]);
  await tracked([a, b]);
  assert.equal((await run()).added, 3);
  await f.orders().where({ id: closed.id }).update({ status: DONE });
  strapi = { ...strapi };
  calls.length = 0;
  const replacement = subscribers + "/43/numbers";
  const result = await run(({ path }) => {
    if (path === list) return Response.json({ last_page: 1, items: [{ id: "43", type: "numbers", url }] });
    if (path === replacement) return Response.json({ addedNumbers: [a, b], missedNumbers: [] });
  });
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ["GET", auth], ["GET", list], ["PUT", subscribers + "/43"], ["POST", replacement],
  ]);
  assert.deepEqual(calls.at(-1).body, { numbers: [a, b] });
  assert.deepEqual(result, { ...empty, added: 2 });
  assert.deepEqual(await f.db(table).orderBy("ttn").select("ttn", "subscription_id"),
    [{ ttn: a, subscription_id: "43" }, { ttn: b, subscription_id: "43" }]);
});

for (const item of [{ type: "numbers", address: url }, { kind: "numbers", url }]) {
  test("a subscription list missing " + (item.type ? "url" : "type") + " preserves confirmations", async () => {
    await tracked([a]);
    await run();
    strapi = { ...strapi };
    const before = await f.db(table).select();
    calls.length = 0;
    const result = await run(({ path }) => path === list && Response.json({ last_page: 1, items: [item] }));
    assert.deepEqual(result, { ...empty, failed: 1 });
    assert.deepEqual(calls.map(({ path }) => path), [auth, list]);
    assert.deepEqual(await f.db(table).select(), before);
  });
}

test("a reopened order retries a lost removal as an addition until confirmed", async () => {
  const order = await tracked([a]);
  await run();
  await f.orders().where({ id: order.id }).update({ status: DONE });
  const subscribed = new Set([a]);
  let marked;
  const failure = await run(async ({ method, body }) => {
    if (method !== "DELETE") return;
    marked = (await f.db(table).first()).removing;
    for (const ttn of body.numbers) subscribed.delete(ttn);
    throw new Error("connection lost");
  });
  assert.equal(failure.failed, 1);
  assert.equal(subscribed.size, 0);
  await f.orders().where({ id: order.id }).update({ status: PROCESSING });
  calls.length = 0;
  const missed = await run(() => Response.json({ addedNumbers: [], missedNumbers: [a] }));
  assert.equal(missed.missed, 1);
  assert.ok(marked);
  assert.ok((await f.db(table).first()).removing);
  await f.db(table).update({ code: "5", code_at: 1 });
  const retry = await run(({ method, body }) => {
    if (method === "POST") for (const ttn of body.numbers) subscribed.add(ttn);
  });
  assert.equal(retry.added, 1);
  assert.ok(subscribed.has(a));
  const readded = await f.db(table).first();
  assert.deepEqual([Boolean(readded.removing), readded.code, readded.code_at], [false, null, null]);
  assert.deepEqual(await run(), empty);
  assert.deepEqual(calls.map(({ method, body }) => [method, body.numbers]), [["POST", [a]], ["POST", [a]]]);
});

test("a failed removal is retried while the order remains closed", async () => {
  const order = await tracked([a]);
  await run();
  await f.orders().where({ id: order.id }).update({ status: DONE });
  calls.length = 0;
  assert.equal((await run(() => new Response(null, { status: 503 }))).failed, 1);
  assert.ok((await f.db(table).first()).removing);
  assert.equal((await run()).removed, 1);
  assert.deepEqual(calls.map(({ method }) => method), ["DELETE", "DELETE"]);
  assert.deepEqual(await recorded(), []);
});

for (const source of ["queued", "sweep"]) {
  test("shutdown drains the " + source + " addition without starting another batch", async () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const fetchImpl = carrier(async ({ path }) => {
      if (path === numbers) {
        entered.resolve();
        await release.promise;
      }
    });
    const scheduler = startTracking(strapi, { now, fetchImpl });
    await scheduler.tick();
    const ttns = Array.from({ length: 101 }, (_, i) => String(20600000000000 + i));
    await tracked(ttns.slice(0, 70));
    await tracked(ttns.slice(70));
    strapi.orderTrackingPushRunner = () => syncPush(strapi, { now, fetchImpl });
    if (source === "queued") queuePushSync(strapi);
    else scheduler.tick();
    await entered.promise;
    queuePushSync(strapi);
    let stopped = false;
    const stopping = scheduler.stop().then(() => { stopped = true; });
    await new Promise(setImmediate);
    const early = stopped;
    release.resolve();
    await stopping;
    const atStop = await recorded();
    assert.equal(early, false);
    assert.deepEqual(atStop, ttns.slice(0, 100));
    assert.equal(calls.filter(({ path }) => path === numbers).length, 1);
  });
}

test("a push queued after stop makes no request", async () => {
  const scheduler = startTracking(strapi, { now, fetchImpl: carrier() });
  await scheduler.tick();
  await scheduler.stop();
  calls.length = 0;
  await tracked([a]);
  let invoked = false;
  strapi.orderTrackingPushRunner = () => { invoked = true; return run(); };
  queuePushSync(strapi);
  await new Promise(setImmediate);
  assert.equal(invoked, false);
  assert.deepEqual(calls, []);
});

test("startup warns only for configured but unusable live notifications", async () => {
  const warnings = [];
  strapi.log.warn = (...args) => warnings.push(args);
  for (const [webhookSecret, publicUrl, count] of [
    [secret + "=", "https://shop.example", 1], [secret, "http://shop.example", 1],
    ["", "https://shop.example", 0], [secret, "https://shop.example", 0],
  ]) {
    warnings.length = 0;
    strapi.config.set("order-tracking", { ...live, webhookSecret });
    strapi.config.set("order-telegram", { publicUrl });
    const scheduler = startTracking(strapi, { now, fetchImpl: carrier() });
    await scheduler.tick();
    await scheduler.stop();
    assert.equal(warnings.length, count);
    if (count) assert.deepEqual(warnings, [["Order tracking notifications disabled. Check the webhook secret and HTTPS public URL."]]);
  }
});
