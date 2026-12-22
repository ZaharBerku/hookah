import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { TelegramError, createTelegramClient } = require("../src/supplier-watch/telegram");
const { registerOrderPosts } = require("../src/order-telegram/posts");
const { resetOrderTelegramHandler } = require("../src/order-telegram/webhook");
const { syncTracking } = require("../src/order-tracking/sync");
const { refreshActiveIndex } = require("../src/order-telegram/active-index");
const { startActiveIndex, stopActiveIndex } = require("../src/order-telegram/active-scheduler");

const token = "fake:local-test-bot";
const group = -1009000000000;
const phone = "380500000000";
const ttn = "99000000000001";
let app, strapi, f, calls, messages, pinned, channel, time, client, config;
let nextId = 7000;
let nextChannel = -1001000000000;
const clock = { now: () => time, pause: async (ms) => { time += ms; } };
const refresh = () => refreshActiveIndex(strapi, clock);
const sends = () => calls.filter(({ method }) => method === "sendMessage");
const pinCalls = () => calls.filter(({ method }) => method === "pinChatMessage");
const root = () => [...pinned].find((id) => id !== 100);
const summary = () => messages.get(root());
const waitFor = async (check) => {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) assert.fail("index did not converge");
    await delay(10);
  }
};

before(async () => {
  app = await startStrapi({ name: "active_index", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

beforeEach(async () => {
  await f.orders().delete();
  calls = [];
  messages = new Map();
  pinned = new Set([100]);
  channel = --nextChannel;
  time = Date.parse("2026-12-20T12:00:00Z");
  config = {
    activeIndex: true, botToken: token, webhookSecret: "test-secret", channelId: String(channel),
    groupId: String(group), publicUrl: "https://admin.example.test",
  };
  strapi.config.set("order-telegram", config);
  resetOrderTelegramHandler(strapi);
  client = {
    async call(method, params) {
      calls.push({ method, ...params });
      if (method === "getChatMember") return { status: "administrator" };
      if (params.chat_id !== channel) return true;
      await client.intercept?.(method, params);
      if (method === "sendMessage") {
        messages.set(++nextId, params.text);
        return { message_id: nextId, chat: { id: channel } };
      }
      const id = params.message_id;
      if (method === "editMessageText") {
        if (!messages.has(id)) throw new TelegramError("Bad Request: message to edit not found", 400);
        if (messages.get(id) === params.text) throw new TelegramError("Bad Request: message is not modified", 400);
        messages.set(id, params.text);
        return true;
      }
      if (method === "pinChatMessage") {
        if (!messages.has(id)) throw new TelegramError("Bad Request: message to pin not found", 400);
        pinned.add(id);
        return true;
      }
      throw new Error("unexpected method");
    },
  };
  strapi.orderTelegramClient = client;
});
afterEach(async () => {
  await stopActiveIndex(strapi);
  await strapi.db.settleTransactionHooks();
  delete strapi.orderTelegramClient;
});

const insert = (status = PROCESSING) => f.insertOrder({ status, name: "Private Buyer", phone_number: phone });
const batch = async (n) => {
  const orders = [];
  for (let i = 0; i < n; i++) orders.push(await insert());
  return orders;
};

test("opt-in requires the configured orders bot and a numeric channel", async () => {
  for (const extra of [{ activeIndex: undefined }, { activeIndex: false }, { botToken: "" }, { channelId: "-123" }]) {
    strapi.config.set("order-telegram", { ...config, ...extra });
    assert.equal(await refresh(), "off");
  }
  assert.deepEqual(calls, []);
});

test("reuses the one pin and extra pages across restarts, clears stale pages and keeps other pins", async () => {
  assert.equal(await refresh(), "ok");
  const first = root();
  assert.deepEqual([...pinned], [100, first]);
  assert.match(summary(), /Активні замовлення.*0/);
  assert.equal(pinCalls()[0].disable_notification, true);
  const orders = await batch(25);
  await insert(DONE);
  await insert(CANCELLED);
  const legacy = await insert(null);
  await registerOrderPosts(strapi, orders[0].id, [
    { messageId: 4300, text: "Private Buyer" }, { messageId: 4301, text: phone },
  ]);
  await registerOrderPosts(strapi, orders[0].id, [{ messageId: 4302, text: ttn }]);
  await refresh();
  const second = [...messages.keys()].find((id) => id !== first);
  const base = "https://t.me/c/" + String(channel).slice(4) + "/";
  assert.ok(summary().includes(base + '4300">№' + orders[0].id));
  assert.doesNotMatch(summary(), /4301|4302/);
  assert.match(summary(), /Активні замовлення.*26/);
  assert.ok(summary().includes(base + second));
  assert.ok(messages.get(second).includes("№" + legacy.id + " · без допису"));
  assert.ok(messages.get(second).includes(base + first));
  assert.equal(sends().length, 2);
  assert.equal(pinCalls().length, 1);
  assert.doesNotMatch(JSON.stringify(calls), /Private Buyer|380500000000|99000000000001|fake:local-test-bot/);
  const count = calls.length;
  await refresh();
  assert.equal(calls.length, count);
  await f.orders().where({ id: legacy.id }).update({ status: DONE });
  await refresh();
  assert.doesNotMatch(messages.get(second), /№|href/);
  assert.match(summary(), /Активні замовлення.*25/);
  await insert(CONFIRMED);
  await refresh();
  assert.match(messages.get(second), /Підтверджено/);
  assert.deepEqual([...pinned], [100, first]);
  assert.equal(sends().length, 2);
  assert.ok(calls.every(({ method }) => ["editMessageText", "sendMessage", "pinChatMessage"].includes(method)));
});

test("repair restores deleted active pages and a lost pin even without changes", async () => {
  await batch(51);
  await refresh();
  const first = root();
  const [second, last] = [...messages.keys()].filter((id) => id !== first);
  messages.delete(second);
  pinned.delete(first);
  time += 3600_000;
  await refresh();
  assert.equal(root(), first);
  const replacement = [...messages.keys()].find((id) => id !== first && id !== last);
  assert.ok(summary().includes("/" + replacement + '"'));
  assert.ok(messages.get(last).includes("/" + replacement + '"'));
  assert.equal(messages.size, 3);
  messages.delete(first);
  pinned.delete(first);
  time += 3600_000;
  await refresh();
  assert.notEqual(root(), first);
  assert.deepEqual([...pinned], [100, root()]);
  assert.ok(messages.get(replacement).includes("/" + root() + '"'));
  assert.equal(messages.size, 3);
});

test("a permission failure or unknown edit error keeps the saved ID and never leaks request data", async (t) => {
  const logs = [];
  t.mock.method(strapi.log, "warn", (...args) => logs.push(args));
  client.intercept = (method) => {
    if (method === "pinChatMessage") throw new TelegramError("Forbidden " + token + phone + ttn, 403);
  };
  assert.equal(await refresh(), "failed");
  assert.equal(root(), undefined);
  time += 3600_000;
  delete client.intercept;
  await refresh();
  assert.equal(sends().length, 1);
  const first = root();
  await insert();
  client.intercept = () => { throw new TelegramError("message can't be edited " + token + phone, 400); };
  assert.equal(await refresh(), "failed");
  assert.ok(logs.length >= 2);
  assert.doesNotMatch(JSON.stringify(logs), /fake:local|380500000000|99000000000001/);
  delete client.intercept;
  time += 3600_000;
  await refresh();
  assert.match(summary(), /Активні замовлення.*1/);
  assert.equal(root(), first);
  assert.equal(sends().length, 1);
});

test("honors a Bot API retry_after across workers without creating another summary", async () => {
  const limited = createTelegramClient({
    token, fetchImpl: async () => Response.json({
      ok: false, description: "Too Many Requests", parameters: { retry_after: 125 },
    }, { status: 429 }),
  });
  client.intercept = (method) => {
    if (method === "pinChatMessage") return limited.call(method);
  };
  assert.equal(await refresh(), "failed");
  const count = calls.length;
  delete client.intercept;
  time += 124_999;
  await refresh();
  assert.equal(calls.length, count);
  time += 1;
  await refresh();
  assert.ok(root());
  assert.equal(sends().length, 1);
});

test("overlapping workers cannot allocate two pins, including during the first send", async () => {
  const started = Promise.withResolvers();
  const hold = Promise.withResolvers();
  client.intercept = async (method) => {
    if (method === "sendMessage" && sends().length === 1) {
      started.resolve();
      await hold.promise;
    }
  };
  const running = refresh();
  await Promise.race([started.promise, running]);
  try {
    await refresh();
  } finally {
    hold.resolve();
    await running;
  }
  assert.equal(sends().length, 1);
  assert.equal(pinCalls().length, 1);
});

const start = () => startActiveIndex(strapi, { ...clock, debounceMs: 5, intervalMs: 60_000 });
const post = async (message) => {
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": config.webhookSecret },
    body: JSON.stringify({ message: {
      message_id: ++nextId, chat: { id: group }, date: Math.floor(time / 1000), ...message,
    } }),
  });
  assert.equal(response.status, 200);
};

test("commits drive the index through creation, post registration, webhook, partial progress and closure", async () => {
  const scheduler = start();
  await scheduler.tick();
  const first = root();
  assert.match(summary(), /Активні замовлення.*0/);
  const product = await f.catalog.coal();
  const order = await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }], { phoneNumber: phone });
  await f.orders().where({ id: order.id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
  await waitFor(() => summary().includes("№" + order.id + " · без допису"));
  messages.set(3000, "🔄 В обробці\nPrivate Buyer");
  await registerOrderPosts(strapi, order.id, [{ messageId: 3000, text: messages.get(3000) }]);
  await waitFor(() => summary().includes('/3000">'));
  const thread = ++nextId;
  await post({
    message_id: thread, is_automatic_forward: true,
    forward_origin: { type: "channel", chat: { id: channel }, message_id: 3000 },
  });
  const comment = (text) => post({ message_thread_id: thread, from: { id: 501, first_name: "Admin" }, text });
  await comment("📦 resme");
  assert.equal(await f.statusOf(order), PROCESSING);
  await comment("📦 1/2 " + ttn);
  await waitFor(() => summary().includes("Бракує ТТН 1/2"));
  const another = "99000000000002";
  await comment("📦 2/2 " + another);
  await waitFor(() => summary().includes("видано 0/2") && !summary().includes("Бракує"));
  strapi.config.set("order-tracking", { mode: "live", apiKey: "local-test-key", verified: true });
  const poll = (code) => syncTracking(strapi, {
    now: clock.now,
    fetchImpl: async () => Response.json({
      success: true, errors: [], warnings: [],
      data: [ttn, another].map((Number) => ({
        Number, OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
        PhoneRecipient: phone, DateCreated: "18-12-2026 13:00:00",
        StatusCode: Number === ttn ? "9" : code,
        RecipientDateTime: Number === ttn || code === "9" ? "20.12.2026 12:00:00" : "",
      })),
    }),
  });
  assert.equal((await poll("1")).waiting, 1);
  await waitFor(() => summary().includes("видано 1/2"));
  assert.equal(await f.statusOf(order), PROCESSING);
  await comment("👌");
  await waitFor(() => summary().includes(CONFIRMED));
  assert.match(messages.get(3000), /Підтверджено/);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  await waitFor(() => summary().includes("📦 resume"));
  await comment("📦 resume");
  const confirm = calls.findLast((call) => call.chat_id === group && /confirm [a-f0-9]+/.test(call.text));
  await comment("📦 " + confirm.text.match(/confirm [a-f0-9]+/)[0]);
  await waitFor(() => !summary().includes("resume"));
  time += 15 * 60_000;
  assert.equal((await poll("9")).done, 1);
  await waitFor(() => summary().includes("Активні замовлення · 0"));
  assert.equal(await f.statusOf(order), DONE);
  assert.match(messages.get(3000), /Виконано/);
  assert.equal(root(), first);
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  await waitFor(() => summary().includes(CONFIRMED));
  await strapi.documents("api::order.order").delete({ documentId: order.documentId });
  await waitFor(() => summary().includes("Активні замовлення · 0"));
  const indexEdits = calls.filter((call) => call.message_id === first);
  assert.doesNotMatch(JSON.stringify(indexEdits), /Private Buyer|380500000000|9900000000000|Admin|local-test/);
});

test("restart reuses saved IDs, periodic repair catches missed changes and shutdown stops scheduling", async () => {
  await start().tick();
  const first = root();
  await stopActiveIndex(strapi);
  await insert();
  await startActiveIndex(strapi, { ...clock, intervalMs: 30 }).tick();
  assert.match(summary(), /Активні замовлення.*1/);
  await insert();
  await waitFor(() => summary().includes("Активні замовлення · 2"));
  await stopActiveIndex(strapi);
  assert.equal(root(), first);
  assert.equal(sends().length, 1);
  const count = calls.length;
  await insert();
  await delay(100);
  assert.equal(calls.length, count);
});

test("an interrupted edit retries on the same page and accepts an unchanged response", async () => {
  await insert();
  client.intercept = (method, params) => {
    if (method === "editMessageText") {
      messages.set(params.message_id, params.text);
      throw new Error("lost acknowledgement");
    }
  };
  assert.equal(await refresh(), "failed");
  assert.equal(pinCalls().length, 0);
  assert.equal(sends().length, 1);
  delete client.intercept;
  time += 60_000;
  assert.equal(await refresh(), "ok");
  assert.equal(sends().length, 1);
  assert.match(summary(), /Активні замовлення.*1/);
});

test("a change committed mid-refresh is not lost and a rollback never publishes its status", async () => {
  const order = await insert();
  const started = Promise.withResolvers();
  const hold = Promise.withResolvers();
  client.intercept = async (method) => {
    if (method === "editMessageText") {
      started.resolve();
      await hold.promise;
    }
  };
  const running = start().tick();
  try {
    await Promise.race([started.promise, running]);
    await f.updateOrder(order, { orderStatus: CONFIRMED });
  } finally {
    hold.resolve();
    await running;
  }
  await waitFor(() => summary().includes(CONFIRMED));
  const edits = calls.length;
  await assert.rejects(strapi.db.transaction(async () => {
    await f.updateOrder(order, { orderStatus: CANCELLED });
    throw new Error("abort");
  }), /abort/);
  await delay(50);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal(calls.length, edits);
});

test("a multi-batch load includes the last open order, even with a continuation but no original", async () => {
  const orders = await batch(201);
  const last = orders.at(-1);
  await registerOrderPosts(strapi, last.id, [{ messageId: 5533, text: "Private Buyer" }], { firstPart: 2 });
  await refresh();
  assert.match(summary(), /Активні замовлення.*201/);
  const all = [...messages.values()].join("\n");
  assert.ok(all.includes("№" + last.id + " · без допису"));
  assert.doesNotMatch(all, /5533">/);
  assert.equal(all.match(/№/g).length, 201);
  assert.equal(pinCalls().length, 1);
});

test("an early periodic sweep does not swallow a new update behind the old debounce timer", async () => {
  const scheduler = startActiveIndex(strapi, { ...clock, debounceMs: 100 });
  await scheduler.tick();
  const order = await insert();
  const started = Promise.withResolvers();
  const hold = Promise.withResolvers();
  client.intercept = async (method) => {
    if (method === "editMessageText") {
      started.resolve();
      await hold.promise;
    }
  };
  scheduler.schedule();
  const running = scheduler.tick();
  try {
    await Promise.race([started.promise, running]);
    await f.updateOrder(order, { orderStatus: CONFIRMED });
    await delay(120);
  } finally {
    hold.resolve();
    await running;
  }
  await waitFor(() => summary().includes(CONFIRMED));
});
