import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, PROCESSING, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { TelegramError } = require("../src/supplier-watch/telegram");
const { registerOrderPosts } = require("../src/order-telegram/posts");
const { queueOrderPin, reconcileOrderPin, startOrderPins, stopOrderPins } = require("../src/order-telegram/pins");

const config = {
  pinOrders: true, botToken: "fake:bot", webhookSecret: "test-secret", channelId: "-1001234567890",
  groupId: "-1001234567891", publicUrl: "https://admin.example.test",
};
let app, strapi, f, calls, time, intercept;
let nextId = 8000;
const options = {
  now: () => time,
  pause: async (ms) => { time += ms; },
  async call(method, payload) {
    calls.push({ method, ...payload });
    await intercept?.(method, payload);
    return true;
  },
};
const reconcile = (order) => reconcileOrderPin(strapi, order.id, options);
const start = () => startOrderPins(strapi, options);
const setStatus = (order, status) => f.orders().where({ id: order.id }).update({ status });
const post = async (status, count = 1, firstPart = 1) => {
  const order = await f.insertOrder({ status });
  const posts = Array.from({ length: count }, () => ({ messageId: ++nextId, text: "Private Buyer" }));
  await registerOrderPosts(strapi, order.id, posts, { firstPart });
  return { ...order, messageId: posts[0].messageId };
};
const pin = ({ messageId }) => ({ method: "pinChatMessage", message_id: messageId, disable_notification: true });
const unpin = ({ messageId }) => ({ method: "unpinChatMessage", message_id: messageId });
const waitFor = async (check) => {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) assert.fail("pin request did not arrive");
    await delay(10);
  }
};

before(async () => {
  app = await startStrapi({ name: "order_pins", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  assert.equal(strapi.config.get("order-telegram.pinOrders"), false);
});
after(() => app?.stop());
beforeEach(async () => {
  await f.orders().delete();
  strapi.config.set("order-telegram", { ...config });
  strapi.orderTelegramClient = { call: async () => true };
  calls = [];
  time = Date.now();
  intercept = null;
});
afterEach(async () => {
  await strapi.db.settleTransactionHooks();
  await stopOrderPins(strapi);
  delete strapi.orderTelegramClient;
});

test("pins and the active list do not reuse registered messages after a channel change", async () => {
  const { loadActiveOrders } = require("../src/order-telegram/active-pages");
  const order = await post(PROCESSING);
  await reconcile(order);
  assert.deepEqual(calls.splice(0), [pin(order)]);
  assert.equal((await loadActiveOrders(strapi, time))[0].messageId, order.messageId);
  strapi.config.set("order-telegram", { ...config, channelId: "-1008888888888" });
  assert.deepEqual(await loadActiveOrders(strapi, time), []);
  await setStatus(order, DONE);
  await reconcile(order);
  assert.deepEqual(calls, []);
  strapi.config.set("order-telegram", { ...config });
  await reconcile(order);
  assert.deepEqual(calls, [unpin(order)]);
});

test("pins only part one, once per transition, including both closures and reopening", async () => {
  for (const closed of [DONE, CANCELLED]) {
    const order = await post(PROCESSING, 3);
    for (const status of [PROCESSING, SHIPPED, closed, closed, CONFIRMED]) {
      await setStatus(order, status);
      await reconcile(order);
    }
    assert.deepEqual(calls.splice(0), [pin(order), unpin(order), pin(order)]);
  }
});

test("does not touch manual pins, orders without status or continuations without part one", async () => {
  for (const order of [await post(null), await post(DONE), await post(SHIPPED, 1, 2)]) await reconcile(order);
  assert.deepEqual(calls, []);
  const order = await post(CONFIRMED);
  await reconcile(order);
  await setStatus(order, null);
  await reconcile(order);
  assert.deepEqual(calls, [pin(order), unpin(order)]);
});

test("disabled pins skip startup, registration, the queue and direct reconciliation", async () => {
  strapi.config.set("order-telegram.pinOrders", false);
  assert.equal(start(), undefined);
  const order = await post(PROCESSING);
  await queueOrderPin(strapi, order.id);
  await reconcile(order);
  assert.deepEqual(calls, []);
});

test("denials preserve the last applied state and defer retries for one minute", async (t) => {
  const warn = t.mock.method(strapi.log, "warn", () => {});
  const order = await post(PROCESSING);
  for (const status of [403, 400]) {
    intercept = () => { throw new TelegramError("Private Buyer " + order.messageId, status); };
    await reconcile(order);
    intercept = null;
    time += 59_999;
    await reconcile(order);
    assert.equal(calls.length, 1);
    time++;
    await reconcile(order);
    const action = status === 403 ? pin(order) : unpin(order);
    assert.deepEqual(calls.splice(0), [action, action]);
    await setStatus(order, DONE);
  }
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ["Order post pin failed HTTP 403"], ["Order post pin failed HTTP 400"],
  ]);
});

test("cancellation reverses a pin whose response timed out", async () => {
  const order = await post(PROCESSING);
  intercept = () => { throw new Error("request timed out"); };
  await reconcile(order);
  intercept = null;
  await setStatus(order, CANCELLED);
  await reconcile(order);
  await reconcile(order);
  assert.deepEqual(calls, [pin(order), unpin(order)]);
});

test("reopening reverses an unpin whose response timed out", async () => {
  const order = await post(CONFIRMED);
  await reconcile(order);
  await setStatus(order, DONE);
  intercept = () => { throw new Error("request timed out"); };
  await reconcile(order);
  intercept = null;
  await setStatus(order, SHIPPED);
  await reconcile(order);
  await reconcile(order);
  assert.deepEqual(calls, [pin(order), unpin(order), pin(order)]);
});

test("the sweep repairs a closed order left pending across restart", async () => {
  const order = await post(PROCESSING);
  let inFlight;
  intercept = async () => {
    inFlight = await strapi.db.connection("order_telegram_pins").where({ order_id: order.id }).first();
    throw new TelegramError("bad gateway", 502);
  };
  await start().tick();
  await stopOrderPins(strapi);
  intercept = null;
  await setStatus(order, DONE);
  await start().tick();
  assert.deepEqual(calls, [pin(order), unpin(order)]);
  assert.equal(inFlight?.state, "pending");
  assert.equal(Number(inFlight.message_id), order.messageId);
});

test("the next default sweep retries a denial even when the request took time", async () => {
  const order = await post(PROCESSING);
  const started = time;
  intercept = () => {
    time += 1500;
    throw new TelegramError("denied", 403);
  };
  const scheduler = start();
  await scheduler.tick();
  intercept = null;
  time = started + 60_000;
  await scheduler.tick();
  assert.deepEqual(calls, [pin(order), pin(order)]);
});

test("a denied retry cannot rule out a pin applied before a timeout", async () => {
  const order = await post(PROCESSING);
  intercept = () => { throw new Error("request timed out"); };
  await reconcile(order);
  intercept = () => { throw new TelegramError("denied", 403); };
  await start().tick();
  intercept = null;
  await setStatus(order, CANCELLED);
  time += 60_000;
  await start().tick();
  assert.deepEqual(calls, [pin(order), pin(order), unpin(order)]);
});

for (const [status, description] of [
  [403, "forbidden"], [400, "not enough rights to pin a message"],
  [400, "CHAT_ADMIN_REQUIRED"], [400, "need administrator rights"],
]) {
  test(`a ${status} denial stops only the current sweep for ${description}`, async (t) => {
    const warn = t.mock.method(strapi.log, "warn", () => {});
    const first = await post(PROCESSING);
    const second = await post(SHIPPED);
    intercept = () => { throw new TelegramError(description, status); };
    await start().tick();
    assert.deepEqual(calls, [pin(first)]);
    assert.equal(warn.mock.calls.length, 1);
    intercept = null;
    await queueOrderPin(strapi, second.id);
    assert.deepEqual(calls, [pin(first), pin(second)]);
  });
}

test("a post-specific 400 retries without starving later orders", async () => {
  const first = await post(PROCESSING);
  const second = await post(SHIPPED);
  const started = time;
  intercept = (_, payload) => {
    if (payload.message_id === first.messageId) throw new TelegramError("message can't be pinned", 400);
  };
  const scheduler = start();
  await scheduler.tick();
  assert.deepEqual(calls, [pin(first), pin(second)]);
  await reconcile(first);
  assert.equal(calls.length, 2);
  time = started + 60_000;
  await scheduler.tick();
  assert.deepEqual(calls, [pin(first), pin(second), pin(first)]);
});

test("sweep calls are spaced like the active list even after a missing post", async () => {
  const first = await post(CONFIRMED);
  const second = await post(PROCESSING);
  const started = time;
  const attempts = [];
  intercept = () => {
    attempts.push(time - started);
    if (attempts.length === 1) throw new TelegramError("message to pin not found", 400);
  };
  await start().tick();
  assert.deepEqual(calls, [pin(first), pin(second)]);
  assert.deepEqual(attempts, [0, 4000]);
});

test("shutdown aborts the wait between sweep calls", async () => {
  const first = await post(CONFIRMED);
  await post(PROCESSING);
  let waiting;
  startOrderPins(strapi, {
    ...options,
    pause(ms, value, { signal }) {
      waiting = signal;
      return delay(ms, value, { signal });
    },
  });
  await waitFor(() => waiting || calls.length > 1);
  await stopOrderPins(strapi);
  assert.equal(waiting?.aborted, true);
  assert.deepEqual(calls, [pin(first)]);
});

test("retryAfter pauses the entire sweep and queued pins until the deadline", async () => {
  const first = await post(PROCESSING);
  const second = await post(SHIPPED);
  intercept = () => { throw new TelegramError("slow down", 429, 13); };
  await start().tick();
  intercept = null;
  time += 12_999;
  await queueOrderPin(strapi, second.id);
  await stopOrderPins(strapi);
  await start().tick();
  assert.deepEqual(calls, [pin(first)]);
  time++;
  await start().tick();
  assert.deepEqual(calls, [pin(first), pin(first), pin(second)]);
});

test("closing during retryAfter never unpins a post whose first pin was denied", async () => {
  const order = await post(PROCESSING);
  const limited = await post(SHIPPED);
  intercept = () => { throw new TelegramError("denied", 403); };
  await reconcile(order);
  intercept = () => { throw new TelegramError("slow down", 429, 13); };
  await reconcile(limited);
  intercept = null;
  await reconcile(order);
  await setStatus(order, DONE);
  await reconcile(order);
  time += 60_000;
  await start().tick();
  assert.deepEqual(calls, [pin(order), pin(limited), pin(limited)]);
});

test("closing and reopening a manually unpinned order during retryAfter restores its pin once", async () => {
  const order = await post(PROCESSING);
  const limited = await post(SHIPPED);
  await reconcile(order);
  assert.deepEqual(calls.splice(0), [pin(order)]);
  intercept = () => { throw new TelegramError("slow down", 429, 13); };
  const scheduler = start();
  await scheduler.tick();
  assert.deepEqual(calls.splice(0), [pin(limited)]);
  intercept = null;
  for (const status of [DONE, CONFIRMED]) {
    await setStatus(order, status);
    await queueOrderPin(strapi, order.id);
  }
  assert.deepEqual(calls, []);
  time += 13_000;
  await scheduler.tick();
  await scheduler.tick();
  assert.deepEqual(calls, [pin(order), pin(limited)]);
});

test("a missing post is retired even across later status changes", async () => {
  const order = await post(PROCESSING);
  intercept = () => { throw new TelegramError("message to pin not found", 400); };
  await reconcile(order);
  time += 120_000;
  for (const status of [PROCESSING, DONE, CONFIRMED]) {
    await setStatus(order, status);
    await reconcile(order);
  }
  assert.deepEqual(calls, [pin(order)]);
});

test("already pinned and not modified count as successful pins", async () => {
  for (const message of ["already pinned", "message is not modified", "CHAT_NOT_MODIFIED"]) {
    const order = await post(SHIPPED);
    intercept = () => { throw new TelegramError(message, 400); };
    await reconcile(order);
    time += 120_000;
    await reconcile(order);
    intercept = null;
    await setStatus(order, DONE);
    await reconcile(order);
    assert.deepEqual(calls.splice(0), [pin(order), unpin(order)]);
  }
});

test("startup backfills open posts and repairs missed closures without replaying applied actions", async () => {
  const open = [await post(PROCESSING), await post(CONFIRMED), await post(SHIPPED)];
  await post(null);
  await post(CANCELLED);
  await post(PROCESSING, 1, 2);
  await start().tick();
  assert.deepEqual(calls, open.map(pin));
  await stopOrderPins(strapi);
  await setStatus(open[1], DONE);
  await start().tick();
  await start().tick();
  assert.deepEqual(calls, [...open.map(pin), unpin(open[1])]);
});

test("periodic repair retries network failures and stops on shutdown", async () => {
  const order = await post(CONFIRMED);
  intercept = () => { throw new Error("network failure"); };
  await startOrderPins(strapi, { ...options, intervalMs: 20 }).tick();
  intercept = null;
  time += 60_000;
  await waitFor(() => calls.length === 2);
  await stopOrderPins(strapi);
  await setStatus(order, DONE);
  await queueOrderPin(strapi, order.id);
  await delay(60);
  assert.deepEqual(calls, [pin(order), pin(order)]);
});

test("registration and committed updates use the configured channel and isolate Telegram failures", async () => {
  strapi.orderTelegramClient = {
    async call(method, payload) {
      if (!["pinChatMessage", "unpinChatMessage"].includes(method)) return true;
      calls.push({ method, ...payload });
      if (method === "unpinChatMessage") throw new TelegramError("denied", 403);
      return true;
    },
  };
  await startOrderPins(strapi).tick();
  const order = await post(PROCESSING);
  await waitFor(() => calls.length === 1);
  await assert.rejects(strapi.db.transaction(async () => {
    await f.updateOrder(order, { orderStatus: DONE });
    throw new Error("rollback");
  }), /rollback/);
  await strapi.db.settleTransactionHooks();
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(calls.length, 1);
  await f.updateOrder(order, { orderStatus: DONE });
  await waitFor(() => calls.length === 2);
  assert.equal(await f.statusOf(order), DONE);
  assert.deepEqual(calls, [pin(order), unpin(order)].map((action) => ({ chat_id: Number(config.channelId), ...action })));
});

test("a queued reconcile reads the status committed while the prior unpin is in flight", async () => {
  const order = await post(PROCESSING);
  await reconcile(order);
  const held = Promise.withResolvers();
  const applied = [];
  intercept = async (method) => {
    if (method === "unpinChatMessage") await held.promise;
    applied.push(method);
  };
  await setStatus(order, DONE);
  const closing = reconcile(order);
  await waitFor(() => calls.length === 2);
  const reopening = reconcile(order);
  try {
    await delay(25);
    await setStatus(order, CONFIRMED);
  } finally {
    held.resolve();
  }
  await Promise.all([closing, reopening]);
  assert.deepEqual(applied, ["unpinChatMessage", "pinChatMessage"]);
  assert.deepEqual(calls, [pin(order), unpin(order), pin(order)]);
  const saved = await strapi.db.connection("order_telegram_pins").where({ order_id: order.id }).first();
  assert.equal(saved.state, "pinned");
});

test("a failed table install is isolated from the queue and retried on the next attempt", async (t) => {
  await start().tick();
  await stopOrderPins(strapi);
  const order = await post(PROCESSING);
  const warn = t.mock.method(strapi.log, "warn", () => {});
  const db = strapi.db.connection;
  await db.schema.dropTableIfExists("order_telegram_pins");
  const failure = t.mock.method(db, "transaction", async () => { throw new Error("Private Buyer"); });
  await start().tick();
  await assert.doesNotReject(queueOrderPin(strapi, order.id));
  assert.deepEqual(calls, []);
  failure.mock.restore();
  await queueOrderPin(strapi, order.id);
  assert.deepEqual(calls, [pin(order)]);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ["Order post pin table installation failed"], ["Order post pin table installation failed"],
  ]);
});
