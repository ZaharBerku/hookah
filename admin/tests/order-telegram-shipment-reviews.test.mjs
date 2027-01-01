import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, PROCESSING, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { ORDER_COMMENT_UID, ORDER_SHIPMENT_REVIEW_UID } = require("../src/order-telegram/content-types");
const { registerOrderPosts } = require("../src/order-telegram/posts");
const { startOrderRefreshes, stopOrderRefreshes } = require("../src/order-telegram/refresh-worker");
const { resetOrderTelegramHandler } = require("../src/order-telegram/webhook");
const { claimReview, readReviews, releaseUnsentReview } = require("../src/order-tracking/reviews");
const { startTracking, stopTracking, refreshTracking } = require("../src/order-tracking/scheduler");
const { readTracking, SHIPMENTS, TRACKING } = require("../src/order-tracking/store");
const { TelegramError, TIMED_OUT } = require("../src/telegram/client");

const groupId = -1001000000002;
const channelId = -1001000000001;
const config = {
  channelId, groupId, botToken: "123456:test-token", webhookSecret: "test-secret", publicUrl: "https://admin.example.test",
};
const chat = { id: groupId, type: "supergroup" };
const bot = { id: 123456, is_bot: true, first_name: "Orders" };
const user = (id) => ({ id, is_bot: false, first_name: "Admin" });
const live = { mode: "live", apiKey: "test-only", verified: true };
const phone = "380500000000";
const at = Date.parse("2026-12-20T12:00:00Z");
const date = at / 1000;
let app, strapi, f, client, carrier, requests;
let sequence = 8000;
const next = () => ++sequence;
const number = () => String(99000000000000 + next());

const reviews = () => f.db(strapi.db.metadata.get(ORDER_SHIPMENT_REVIEW_UID).tableName);
const current = async ({ id, slot = 1 }) => (await readReviews(strapi, f.db, [id])).get(id)?.get(slot);
const calls = (method) => client.calls.filter((entry) => entry.method === method).map((entry) => entry.params);
const warnings = () => calls("sendMessage").filter((entry) => entry.text.startsWith("⚠️"));
const confirmationLine = () => {
  const line = calls("sendMessage").at(-1).text.split("\n").at(-1);
  assert.match(line, /^📦👍 \d{15}$/u);
  return line;
};
const edits = () => calls("editMessageText").filter((entry) => entry.chat_id === groupId);
const buttons = () => edits().filter((entry) => entry.reply_markup?.inline_keyboard.length);
const answers = () => calls("answerCallbackQuery");
const waitFor = async (read, description) => {
  const deadline = Date.now() + 2500;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail("Missing " + description);
    await delay(5);
  }
};

const fakeClient = () => ({
  calls: [],
  messages: new Map(),
  callbacks: [],
  member: (id) => ({ user: user(id), status: "administrator" }),
  async call(method, params) {
    const reply = this.messages.get(params.reply_parameters?.message_id);
    const result = method === "sendMessage" ? {
      message_id: next(), from: bot, chat: { ...chat, id: params.chat_id }, date, text: params.text,
      ...(reply && { message_thread_id: reply.message_thread_id ?? reply.message_id, reply_to_message: reply }),
    } : method === "getChatMember" ? this.member(params.user_id) : true;
    const call = { method, params, result, locked: strapi.db.inTransaction() };
    this.calls.push(call);
    call.result = await this.intercept?.(method, params, result) ?? result;
    return call.result;
  },
});
const row = (ttn, fields = {}) => ({
  Number: ttn, StatusCode: "1", OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
  DateCreated: "18.12.2026 14:00:00", CityRecipient: "Луцьк (Волинська обл.)",
  WarehouseRecipientNumber: "5", WarehouseRecipient: "Відділення №5: вул. Галицька, 200",
  PhoneRecipient: "", RecipientFullName: "", ...fields,
});
const fetchImpl = async (_, { body }) => {
  const { Documents } = JSON.parse(body).methodProperties;
  const numbers = Documents.map(({ DocumentNumber }) => DocumentNumber);
  requests.push({ numbers, phones: Documents.map(({ Phone }) => Phone), locked: strapi.db.inTransaction() });
  return Response.json({ success: true, data: await carrier(numbers), errors: [], warnings: [] });
};

before(async () => {
  app = await startStrapi({ name: "shipment_replies", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
beforeEach(async () => {
  await f.db(TRACKING).delete();
  await f.db(SHIPMENTS).delete();
  await reviews().delete();
  client = fakeClient();
  strapi.orderTelegramClient = client;
  strapi.config.set("order-telegram", { ...config });
  strapi.config.set("order-tracking", { ...live });
  resetOrderTelegramHandler(strapi);
  requests = [];
  carrier = (numbers) => numbers.map((ttn) => row(ttn));
  await startTracking(strapi, { fetchImpl, now: () => at }).tick();
  await startOrderRefreshes(strapi).tick();
});
afterEach(async () => {
  await strapi.db.settleTransactionHooks();
  await stopTracking(strapi);
  await stopOrderRefreshes(strapi);
  delete strapi.orderTelegramClient;
});
after(() => app?.stop());

const post = async (body, status = 200, secret = config.webhookSecret) => {
  if (body.message) client.messages.set(body.message.message_id, body.message);
  if (body.callback_query) client.callbacks.push(body.callback_query);
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify({ update_id: next(), ...body }),
  });
  assert.equal(response.status, status);
  return response.json();
};
const discussion = async (existing) => {
  const order = existing ?? await f.insertOrder({
    status: PROCESSING, name: "Іван", last_name: "Петренко", phone_number: phone, created_at: new Date("2026-12-18T09:00:00Z"),
    address: "Київ, Київська обл.", department: "Відділення №1: вул. Соборна, 22", delivery_type: "warehouse",
    order: [{ name: "Coal", quantity: 1, price: 100 }],
  });
  const channelMessageId = next();
  const thread = next();
  const text = "🔄 " + PROCESSING + "\n👤 Client";
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text }]);
  await post({ message: {
    message_id: thread, chat, date, is_automatic_forward: true, text,
    forward_origin: { type: "channel", chat: { id: channelId, type: "channel" }, message_id: channelMessageId, date },
  } });
  const say = async (text, actor = 101) => {
    const message_id = next();
    await post({ message: { message_id, message_thread_id: thread, chat, date, from: user(actor), text } });
    return message_id;
  };
  return { ...order, channelMessageId, thread, say };
};
const register = async ({ slot = 1, total = 1, existing } = {}) => {
  const order = await discussion(existing);
  const ttn = number();
  const commentId = await order.say("📦 " + (total > 1 ? slot + "/" + total + " " : "") + ttn);
  assert.ok(calls("sendMessage").some((reply) => reply.text.includes("Зареєстровано ТТН") &&
    reply.reply_parameters.message_id === commentId));
  return { ...order, ttn, commentId, slot, total };
};
const query = (flow, action, actor = 102) => ({
  id: String(next()), from: user(actor), chat_instance: "12345",
  message: {
    message_id: flow.prompt.message_id, message_thread_id: flow.thread, chat, date, from: bot,
    reply_markup: flow.prompt.reply_markup, text: flow.prompt.text,
  },
  data: flow.prompt.reply_markup.inline_keyboard[action === "yes" ? 0 : 1][0].callback_data,
});
const click = (flow, action, actor) => post({ callback_query: query(flow, action, actor) });
const opened = async (flow, index = 0) => {
  const edit = await waitFor(() => buttons()[index], "keyboard on the saved warning");
  const sent = client.calls.find((call) => call.method === "sendMessage" && call.result.message_id === edit.message_id);
  assert.ok(sent);
  assert.equal(sent.params.reply_markup, undefined);
  assert.equal(sent.params.reply_parameters.allow_sending_without_reply ?? false, false);
  await waitFor(async () => (await current(flow))?.delivery === null, "keyboard acknowledgment");
  return { ...flow, prompt: { ...sent.params, ...edit } };
};
const openReviewInDiscussion = async (options) => opened(await register(options));
const terminal = async (flow) => {
  const edit = await waitFor(() => edits().find((entry) => entry.message_id === flow.prompt.message_id &&
    entry.reply_markup?.inline_keyboard.length === 0), "answer with keyboard removed");
  return edit.text;
};

test("two admins clicking opposite buttons commit one decision", async () => {
  const flow = await openReviewInDiscussion();
  assert.equal(flow.prompt.reply_parameters.message_id, flow.commentId);
  assert.deepEqual(flow.prompt.reply_markup.inline_keyboard.map((row) => row[0].text),
    ["Так, клієнт змінив адресу", "Ні, замінити ТТН"]);
  assert.equal(flow.prompt.chat_id, groupId);
  assert.equal(flow.prompt.reply_markup.inline_keyboard.flat().length, 2);
  assert.ok(flow.prompt.text.includes("№" + flow.id + " · посилка 1/1 · ТТН …" + flow.ttn.slice(-4)));
  assert.match(flow.prompt.text, /У замовленні — Київ, відділення №1/);
  assert.match(flow.prompt.text, /У ТТН — Луцьк, відділення №5/);
  assert.match(flow.prompt.text, /Звірте їх із відправником/);
  assert.match(flow.prompt.text, /Це ТТН цього клієнта й він погодив нову адресу\?/);
  for (const { callback_data } of flow.prompt.reply_markup.inline_keyboard.flat()) {
    assert.ok(Buffer.byteLength(callback_data) <= 64);
    assert.match(callback_data, /^(?:yes|no):[a-f0-9]{32}$/);
  }
  assert.deepEqual(requests, [{ numbers: [flow.ttn], phones: [phone], locked: false }]);
  await Promise.all([click(flow, "yes", 101), click(flow, "no", 102)]);
  const saved = await current(flow);
  const count = await reviews().where("order_id", flow.id).whereNotNull("decision");
  assert.equal(count.length, 1);
  assert.equal(saved.decision.actorId, saved.decision.action === "yes" ? 101 : 102);
  assert.equal(saved.token, null);
  assert.equal(answers().length, 2);
  assert.equal(answers().filter((answer) => /підтверджено|відхилено/.test(answer.text)).length, 1);
  const text = await terminal(flow);
  assert.match(text, saved.decision.action === "yes" ? /Зміну адреси підтверджено/ : /📦 номер/);
  await click(flow, "no");
  assert.equal(answers().length, 3);
  assert.deepEqual((await current(flow)).decision, saved.decision);
  assert.equal(edits().at(-1).text, text);
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany({ where: { messageId: flow.commentId } });
  assert.deepEqual(comments.map(({ text }) => text), ["[tracking]"]);
  const visible = JSON.stringify([comments, warnings(), edits(), answers()]);
  assert.doesNotMatch(visible, /Галицька|Соборна|Петренко|Іван|38050000000/);
  assert.ok(!visible.includes(flow.ttn));
  assert.ok(client.calls.every((call) => !call.locked));
});

test("only the current administrator of the verified discussion can use the saved bot message", async () => {
  const flow = await openReviewInDiscussion();
  const original = query(flow, "yes");
  await post({ callback_query: original }, 401, "bad");
  assert.equal(answers().length, 0);
  await flow.say("Так");
  await flow.say("Ні");
  assert.equal((await current(flow)).decision, null);
  const bad = [
    { message: undefined }, { from: undefined }, { from: user(0) }, { from: bot }, { from: user(bot.id) },
    { inline_message_id: "other" }, { data: original.data + "x" }, { data: "yes" }, { data: [original.data] },
    ...[
      { date: 0 }, { date: undefined }, { from: user(102) }, { from: { ...bot, id: 123455 } },
      { sender_chat: chat }, { forward_origin: { type: "user" } }, { is_automatic_forward: true },
      { chat: { id: groupId, type: "channel" } }, { via_bot: bot },
      { forward_date: date }, { chat: { ...chat, id: groupId - 10 } }, { message_id: next() },
      { message_thread_id: next() }, { message_thread_id: null },
    ].map((fields) => ({ message: { ...original.message, ...fields } })),
  ];
  for (const overrides of bad) {
    const id = String(next());
    await post({ callback_query: { ...original, id, ...overrides } });
    assert.equal(answers().at(-1)?.callback_query_id, id);
    assert.equal((await current(flow)).decision, null);
  }
  for (const mode of ["off", "dry-run"]) {
    strapi.config.set("order-tracking", { ...live, mode });
    await click(flow, "yes");
    assert.equal((await current(flow)).decision, null);
  }
  strapi.config.set("order-tracking", { ...live });
  strapi.config.set("order-telegram", { ...config, channelId: channelId - 10 });
  await click(flow, "yes");
  strapi.config.set("order-telegram", { ...config });
  assert.equal((await current(flow)).decision, null);
  client.member = (id) => ({ user: user(id), status: "member" });
  await click(flow, "yes", 101);
  assert.equal((await current(flow)).decision, null);
  client.member = (id) => ({ user: user(id + 1), status: "administrator" });
  await click(flow, "yes", 101);
  assert.equal((await current(flow)).decision, null);
  client.member = (id) => ({ user: user(id), status: "creator" });
  await click(flow, "no", 101);
  assert.equal((await current(flow)).decision.action, "no");
  assert.deepEqual(calls("getChatMember").slice(-3), Array(3).fill({ chat_id: groupId, user_id: 101 }));
  assert.equal(answers().length, bad.length + 6);
  assert.match(await terminal(flow), /📦 номер/);
});

test("the replacement proposal anchors the next warning and a different administrator can request a new parcel", async () => {
  const first = await openReviewInDiscussion({ slot: 2, total: 3 });
  const ttn = number();
  const proposal = await first.say("📦🔁 2/3 " + ttn);
  const code = confirmationLine();
  await first.say(code, 102);
  assert.equal(requests.length, 1);
  assert.equal((await current(first)).decision, null);
  assert.equal((await readTracking(f.db, first.id)).shipments[0].ttn, first.ttn);
  await first.say(code);
  const second = await opened(first, 1);
  assert.equal(second.prompt.reply_parameters.message_id, proposal);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].numbers, [ttn]);
  await terminal(first);
  await click(first, "yes");
  assert.equal((await current(second)).decision, null);
  await click(second, "no");
  assert.equal((await current(second)).decision.actorId, 102);
  assert.match(await terminal(second), /📦 2\/3 номер/);
  assert.equal((await readTracking(f.db, first.id)).shipments.length, 0);
});

test("a change of bot during an admin lookup invalidates the click before commit", async () => {
  const flow = await openReviewInDiscussion();
  client.intercept = (method) => {
    if (method === "getChatMember") strapi.config.set("order-telegram", { ...config, botToken: "654321:other" });
  };
  await click(flow, "yes");
  assert.equal(answers().length, 1);
  assert.equal((await current(flow)).decision, null);
  assert.equal(requests.length, 1);
  assert.equal(edits().length, 1);
});

test("approval acknowledges while the previous poll is waiting and queues one fresh check", async () => {
  const flow = await openReviewInDiscussion();
  const pending = Promise.withResolvers();
  carrier = async ([ttn]) => {
    await pending.promise;
    return [row(ttn, { StatusCode: "9", RecipientDateTime: "20.12.2026 12:00:00" })];
  };
  const poll = refreshTracking(strapi, flow.id);
  try {
    await waitFor(() => requests.length === 2, "poll preceding approval");
    carrier = ([ttn]) => [row(ttn, { StatusCode: "104" })];
    await click(flow, "yes");
    assert.equal(answers().length, 1);
    assert.match(await terminal(flow), /Зміну адреси підтверджено\. Чекаю на перевірку Нової пошти/);
    assert.equal(requests.length, 2);
  } finally {
    pending.resolve();
  }
  assert.equal((await poll).outcome, "stale");
  await waitFor(async () => (await readTracking(f.db, flow.id)).shipments[0]?.carrier.stage === "redirected", "fresh poll");
  assert.equal(requests.length, 3);
  assert.equal(await f.statusOf(flow), PROCESSING);
  assert.equal((await readTracking(f.db, flow.id)).shipments[0].collectedFor, null);
  assert.equal(warnings().length, 1);
  carrier = ([ttn]) => [row(ttn, { WarehouseRecipient: "Поштомат №9", WarehouseRecipientNumber: "9" })];
  await refreshTracking(strapi, flow.id);
  const second = await opened(flow, 1);
  assert.match(second.prompt.text, /поштомат №9/);
  assert.match(second.prompt.text, /відділення №5/);
  await click(flow, "no");
  assert.equal((await current(flow)).decision, null);
  assert.equal(buttons().length, 2);
});

const recover = (flow) => require("../src/order-telegram/shipment-reviews")
  .recoverShipmentReviews(strapi, { orderId: flow.id });
const dueNow = (flow) => reviews().where("order_id", flow.id).update({ ready_at: 0 });
const idle = () => waitFor(() => startOrderRefreshes(strapi).active.size === 0, "delivery completion");
const retryNow = async (flow) => {
  await dueNow(flow);
  await recover(flow);
};
const paused = (flow) => waitFor(async () => {
  const entry = await current(flow);
  return entry?.readyAt > Date.now() && !entry.owner && entry;
}, "retry delay");
const sending = (method, params) => method === "sendMessage" && params.text.startsWith("⚠️");
const missing = () => new TelegramError("Telegram answered HTTP 400: Bad Request: message to be replied not found", 400);
const deleted = () => new TelegramError("Telegram answered HTTP 400: Bad Request: message to edit not found", 400);
const targets = () => warnings().map((reply) => reply.reply_parameters.message_id);
const moveThread = (flow, thread) => post({ message: {
  message_id: thread, chat, date, is_automatic_forward: true,
  forward_origin: { type: "channel", chat: { id: channelId, type: "channel" }, message_id: flow.channelMessageId, date },
} });

test("only a missing comment permits a fallback and both failed replies stay threaded", async (t) => {
  const logs = [];
  t.mock.method(strapi.log, "warn", (...args) => logs.push(args));
  let failure = new TelegramError("Bad Request: unrelated", 400);
  client.intercept = (method, params) => {
    if (sending(method, params) && failure) throw failure;
  };
  const flow = await register();
  await paused(flow);
  assert.deepEqual(targets(), [flow.commentId]);
  failure = new TelegramError("Forbidden private-text " + phone + " " + flow.ttn + " " + config.botToken, 403);
  await dueNow(flow);
  await recover(flow);
  assert.deepEqual(targets(), [flow.commentId, flow.commentId]);
  failure = missing();
  await dueNow(flow);
  await recover(flow);
  assert.deepEqual(targets().slice(2), [flow.commentId, flow.thread]);
  assert.equal((await paused(flow)).delivery, "prompt");
  client.intercept = (method, params) => {
    if (sending(method, params) && params.reply_parameters.message_id === flow.commentId) throw missing();
  };
  await dueNow(flow);
  await recover(flow);
  const saved = await opened(flow);
  assert.equal(saved.prompt.reply_parameters.message_id, flow.thread);
  assert.deepEqual(targets().slice(4), [flow.commentId, flow.thread]);
  assert.ok(warnings().every((reply) => reply.chat_id === groupId && !reply.reply_parameters.allow_sending_without_reply));
  for (const code of [400, 403]) assert.ok(logs.some((args) => String(args).includes("Order " + flow.id) &&
    String(args).includes("prompt") && String(args).includes("HTTP " + code)));
  for (const value of ["private-text", phone, flow.ttn, config.botToken, (await current(flow)).token]) {
    assert.ok(!JSON.stringify(logs).includes(value));
  }
});

test("a moved discussion blocks fallback and a changed channel or group cannot redirect a retry", async (t) => {
  const logs = [];
  t.mock.method(strapi.log, "warn", (message) => logs.push(message));
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (sending(method, params)) {
      await pending.promise;
      throw missing();
    }
  };
  const flow = await register();
  try {
    await waitFor(() => warnings()[0], "send before discussion moved");
    await moveThread(flow, next());
  } finally {
    pending.resolve();
  }
  await waitFor(() => startOrderRefreshes(strapi).active.size === 0, "missing comment response");
  await stopOrderRefreshes(strapi);
  assert.deepEqual(targets(), [flow.commentId]);
  client.intercept = undefined;
  await reviews().update({ lease_until: 0, ready_at: 0 });
  logs.length = 0;
  await startOrderRefreshes(strapi).tick();
  assert.deepEqual(targets(), [flow.commentId]);
  assert.ok(logs.some((message) => message.includes("Order " + flow.id) && message.includes("prompt")));
  for (let i = 0; i < 6; i++) await retryNow(flow);
  assert.ok(logs.filter((message) => message.includes("no verified discussion")).length <= 3);
  assert.ok((await current(flow)).readyAt > Date.now());
  await moveThread(flow, flow.thread);
  for (const change of [{ channelId: channelId - 10 }, { groupId: groupId - 10 }]) {
    strapi.config.set("order-telegram", { ...config, ...change });
    await dueNow(flow);
    await recover(flow);
    assert.deepEqual(targets(), [flow.commentId]);
  }
  strapi.config.set("order-telegram", { ...config });
  await dueNow(flow);
  await recover(flow);
  const saved = await opened(flow);
  await moveThread(flow, next());
  await click(saved, "yes");
  assert.equal((await current(flow)).decision, null);
  assert.equal(answers().length, 1);
});

test("a legacy shipment survives a lost send acknowledgment and worker restart with only one actionable reply", async () => {
  await stopOrderRefreshes(strapi);
  strapi.config.set("order-tracking", { mode: "off" });
  const flow = await register();
  assert.equal(requests.length, 0);
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  await startTracking(strapi).tick();
  assert.equal(await current(flow), undefined);
  strapi.config.set("order-tracking", { ...live });
  await startTracking(strapi).tick();
  await strapi.db.settleTransactionHooks();
  assert.equal((await current(flow)).delivery, "prompt");
  assert.equal(warnings().length, 0);
  let lost;
  client.intercept = (method, params, result) => {
    if (sending(method, params)) {
      lost = result.message_id;
      throw new TelegramError("Telegram request timed out");
    }
  };
  const before = Date.now();
  await startOrderRefreshes(strapi).tick();
  const retry = await paused(flow);
  assert.ok(retry.readyAt >= before + 5000);
  assert.equal(retry.messageId, null);
  assert.deepEqual(targets(), [flow.thread]);
  assert.equal(buttons().length, 0);
  await recover(flow);
  assert.equal(warnings().length, 1);
  await stopOrderRefreshes(strapi);
  client.intercept = undefined;
  await dueNow(flow);
  await startOrderRefreshes(strapi).tick();
  const saved = await opened(flow);
  assert.deepEqual(targets(), [flow.thread, flow.thread]);
  assert.notEqual(saved.prompt.message_id, lost);
  assert.equal(buttons().length, 1);
  const old = query(saved, "no");
  old.message.message_id = lost;
  await post({ callback_query: old });
  assert.equal((await current(flow)).decision, null);
  await click(saved, "no");
  assert.equal((await current(flow)).decision.action, "no");
  assert.match(await terminal(saved), /📦 номер/);
});

test("a new delivery lease fences the expired sender and concurrent recovery", async () => {
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (sending(method, params)) await pending.promise;
  };
  const flow = await register();
  let lost;
  try {
    lost = await waitFor(() => client.calls.find(({ method, params }) => sending(method, params))?.result.message_id,
      "first leased send");
    const original = await current(flow);
    assert.ok(original.owner);
    assert.equal(original.messageId, null);
    await recover(flow);
    assert.equal(warnings().length, 1);
    client.intercept = undefined;
    await reviews().where("id", original.id).update({ lease_until: Date.now() - 1 });
    await Promise.all([recover(flow), recover(flow)]);
  } finally {
    pending.resolve();
  }
  await stopOrderRefreshes(strapi);
  const saved = await opened(flow);
  assert.deepEqual(targets(), [flow.commentId, flow.commentId]);
  assert.notEqual(saved.prompt.message_id, lost);
  assert.equal((await current(flow)).messageId, saved.prompt.message_id);
  assert.equal(buttons().length, 1);
});

test("shutdown after the initial send leaves only a persisted keyboard edit for startup", async () => {
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (sending(method, params)) await pending.promise;
  };
  const flow = await register();
  await waitFor(() => warnings()[0], "send before worker shutdown");
  const stopping = stopOrderRefreshes(strapi);
  pending.resolve();
  await stopping;
  assert.equal((await current(flow)).delivery, "buttons");
  await recover(flow);
  assert.equal(buttons().length, 0);
  await startOrderRefreshes(strapi).tick();
  assert.equal(warnings().length, 1);
  assert.equal(buttons().length, 1);
  assert.equal((await current(flow)).delivery, null);
});

test("a lost keyboard and terminal acknowledgment retry only the saved message without reviving a decision", async () => {
  let retry = true;
  client.intercept = (method, params) => {
    if (method === "answerCallbackQuery") throw new TelegramError("Telegram did not answer");
    if (method !== "editMessageText" || params.chat_id !== groupId) return;
    if (retry) throw new TelegramError("Telegram answered HTTP 429", 429, 30);
    throw new TelegramError("Telegram answered HTTP 400: Bad Request: message is not modified", 400);
  };
  const before = Date.now();
  const flow = await register();
  const job = await paused(flow);
  assert.ok(job.readyAt >= before + 30000);
  assert.equal(job.delivery, "buttons");
  retry = false;
  await dueNow(flow);
  await recover(flow);
  const saved = await opened(flow);
  assert.equal(buttons().length, 2);
  assert.deepEqual(buttons()[0], buttons()[1]);
  retry = true;
  await click(saved, "no");
  const rejected = await paused(flow);
  assert.equal(rejected.delivery, "rejected");
  assert.equal(rejected.token, null);
  await click(saved, "yes");
  await recover(flow);
  assert.equal(answers().length, 2);
  assert.equal(edits().length, 3);
  retry = false;
  await dueNow(flow);
  await recover(flow);
  assert.equal(edits().length, 4);
  assert.ok(edits().every((edit) => edit.message_id === job.messageId));
  assert.deepEqual(edits().at(-1).reply_markup, { inline_keyboard: [] });
  assert.match(edits().at(-1).text, /📦 номер/);
  assert.equal((await current(flow)).delivery, null);
  assert.deepEqual((await current(flow)).decision, rejected.decision);
  assert.equal(warnings().length, 1);
});

for (const kind of ["approved", "rejected", "retired"]) {
  test("a deleted " + kind + " reply settles without another edit or post", async (t) => {
    const logs = [];
    t.mock.method(strapi.log, "warn", (message) => logs.push(message));
    const flow = await openReviewInDiscussion();
    const { id } = await current(flow);
    client.intercept = (method, params) => {
      if (method === "editMessageText" && params.message_id === flow.prompt.message_id) throw deleted();
    };
    if (kind === "retired") await f.updateOrder(flow, { department: "Відділення №9" });
    else await click(flow, kind === "approved" ? "yes" : "no");
    await terminal(flow);
    await idle();
    await retryNow(flow);
    const saved = await reviews().where({ id }).first();
    assert.equal(saved.delivery, null);
    assert.equal(saved.owner, null);
    assert.equal(saved.token, null);
    if (kind === "retired") assert.equal(saved.active_key, null);
    else assert.equal((await current(flow)).decision.action, kind === "approved" ? "yes" : "no");
    assert.equal(edits().length, 2);
    assert.equal(warnings().length, 1);
    assert.ok(logs.some((message) => message.includes("Order " + flow.id) && message.includes(kind) && message.includes("400")));
  });
}

test("a deleted keyboard target gets one fresh anchored prompt and only its new message can vote", async () => {
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId && buttons().length === 1) throw deleted();
  };
  const flow = await register();
  const original = await waitFor(() => buttons()[0], "first keyboard");
  await idle();
  await retryNow(flow);
  const saved = await opened(flow, 1);
  assert.deepEqual(targets(), [flow.commentId, flow.commentId]);
  assert.notEqual(saved.prompt.message_id, original.message_id);
  assert.equal(saved.prompt.message_id, (await current(flow)).messageId);
  assert.equal(warnings()[0].text, warnings()[1].text);
  await click({ ...flow, prompt: original }, "yes");
  assert.equal((await current(flow)).decision, null);
  await click(saved, "no");
  assert.equal((await current(flow)).decision.action, "no");
  assert.ok(client.calls.every((call) => !call.locked));
});

test("an unrelated bad request and a permission failure keep the same keyboard target retryable", async () => {
  let error = new TelegramError("Bad Request: can't parse entities", 400);
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId && error) throw error;
  };
  const flow = await register();
  const first = await paused(flow);
  error = new TelegramError("message to edit not found", 403);
  await retryNow(flow);
  assert.equal((await paused(flow)).messageId, first.messageId);
  error = null;
  await retryNow(flow);
  const saved = await opened(flow, 2);
  assert.equal(saved.prompt.message_id, first.messageId);
  assert.equal(warnings().length, 1);
});

test("a replacement receipt cannot restore the deleted message id", async () => {
  client.intercept = (method, params, result) => {
    if (method === "editMessageText" && params.chat_id === groupId) throw deleted();
    if (sending(method, params) && buttons().length) return { ...result, message_id: buttons()[0].message_id };
  };
  const flow = await register();
  await waitFor(() => buttons()[0], "first keyboard");
  await idle();
  await retryNow(flow);
  assert.equal(warnings().length, 2);
  assert.equal(buttons().length, 1);
  assert.equal((await current(flow)).messageId, null);
  await click({ ...flow, prompt: buttons()[0] }, "yes");
  assert.equal((await current(flow)).decision, null);
});

test("repeatedly deleted keyboards stop after one replacement and leave the evidence unresolved", async () => {
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId) throw deleted();
  };
  const flow = await register();
  await waitFor(() => buttons()[0], "first keyboard");
  await stopOrderRefreshes(strapi);
  await dueNow(flow);
  await startOrderRefreshes(strapi).tick();
  for (let i = 0; i < 3; i++) await retryNow(flow);
  await refreshTracking(strapi, flow.id);
  await idle();
  assert.deepEqual(targets(), [flow.commentId, flow.commentId]);
  assert.equal(buttons().length, 2);
  assert.notEqual(buttons()[0].message_id, buttons()[1].message_id);
  for (const prompt of buttons()) await click({ ...flow, prompt }, "yes");
  const saved = await current(flow);
  assert.equal(saved.messageId, null);
  assert.equal(saved.delivery, null);
  assert.equal(saved.evidence.phase, "pending");
  assert.equal(saved.decision, null);
  assert.equal(await f.statusOf(flow), PROCESSING);
});

test("shutdown during a replacement claim leaves the unsent prompt ready on restart", async () => {
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId && buttons().length === 1) throw deleted();
  };
  let stopping;
  const stopOnClaim = ({ sql, bindings }) => {
    if (buttons().length !== 1 || warnings().length !== 1 || !/update .*order_shipment_reviews.*lease_until/i.test(sql) ||
      !bindings.some((value) => Number(value) > Date.now())) return;
    f.db.off("query", stopOnClaim);
    stopping = stopOrderRefreshes(strapi);
  };
  f.db.on("query", stopOnClaim);
  let flow;
  try {
    flow = await register();
    await waitFor(() => !!stopping, "shutdown during replacement claim");
    await stopping;
  } finally {
    f.db.off("query", stopOnClaim);
  }
  const unsent = await current(flow);
  assert.deepEqual(targets(), [flow.commentId]);
  assert.equal(unsent.delivery, "prompt");
  assert.equal(unsent.scope.missingMessageId, buttons()[0].message_id);
  assert.equal(unsent.messageId, null);
  assert.equal(unsent.owner, null);
  assert.equal(unsent.leaseUntil, 0);
  assert.equal(unsent.attempts, 0);
  await startOrderRefreshes(strapi).tick();
  const saved = await opened(flow, 1);
  const sent = await current(flow);
  assert.deepEqual(targets(), [flow.commentId, flow.commentId]);
  assert.equal(buttons().length, 2);
  assert.notEqual(sent.messageId, unsent.scope.missingMessageId);
  assert.equal(sent.messageId, saved.prompt.message_id);
  assert.equal(sent.token, unsent.token);
  assert.equal(sent.decision, null);
});

test("returning an unsent edit preserves retries and cannot release a newer owner or decision", async () => {
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId) throw new TelegramError(TIMED_OUT);
  };
  const flow = await register();
  await paused(flow);
  await stopOrderRefreshes(strapi);
  await dueNow(flow);
  const before = await current(flow);
  assert.equal(before.attempts, 1);
  assert.equal(before.scope.keyboardRepair, "needed");
  const now = Date.now();
  const first = await claimReview(strapi, before.id, now);
  assert.equal(first.kind, "buttons");
  assert.equal(await releaseUnsentReview(strapi, first), true);
  assert.deepEqual(await current(flow), before);
  const nextOwner = await claimReview(strapi, before.id, now);
  assert.notEqual(nextOwner.owner, first.owner);
  const claimed = await current(flow);
  assert.equal(await releaseUnsentReview(strapi, first), false);
  assert.deepEqual(await current(flow), claimed);
  await click({ ...flow, prompt: buttons()[0] }, "no");
  const decided = await current(flow);
  assert.equal(decided.decision.action, "no");
  assert.equal(await releaseUnsentReview(strapi, nextOwner), false);
  assert.deepEqual(await current(flow), decided);
});

test("a late missing keyboard cannot disturb a decision or replace its final edit", async () => {
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (method === "editMessageText" && params.reply_markup?.inline_keyboard.length) {
      await pending.promise;
      throw deleted();
    }
  };
  const flow = await register();
  try {
    const prompt = await waitFor(() => buttons()[0], "first keyboard");
    await click({ ...flow, prompt }, "no");
    await waitFor(async () => (await current(flow)).delivery === null, "terminal edit");
  } finally {
    pending.resolve();
  }
  await idle();
  await retryNow(flow);
  assert.equal((await current(flow)).decision.action, "no");
  assert.equal(warnings().length, 1);
  assert.equal(edits().length, 2);
});

for (const [failure, error] of [
  ["timed-out", new TelegramError(TIMED_OUT)],
  ["gateway-failed", new TelegramError("Telegram answered HTTP 504", 504)],
]) {
  test("a " + failure + " keyboard applied after a decision is repaired once across a restart without a new vote", async () => {
    let late, visible;
    client.intercept = (method, params) => {
      if (method !== "editMessageText" || params.chat_id !== groupId) return;
      if (!late) {
        late = params;
        throw error;
      }
      visible = params;
    };
    const flow = await register();
    await paused(flow);
    await retryNow(flow);
    const saved = await opened(flow, 1);
    await click(saved, "no");
    await terminal(saved);
    await idle();
    const final = visible;
    const { decision, readyAt } = await current(flow);
    assert.equal(decision.action, "no");
    assert.deepEqual(final.reply_markup.inline_keyboard, []);
    visible = late;
    await click(saved, "yes");
    await recover(flow);
    assert.equal(edits().length, 3);
    await stopOrderRefreshes(strapi);
    await dueNow(flow);
    await startOrderRefreshes(strapi).tick();
    assert.equal(visible.reply_markup.inline_keyboard.length, 0);
    assert.deepEqual(visible, final);
    assert.ok(readyAt > Date.now());
    await retryNow(flow);
    assert.equal(edits().length, 4);
    assert.equal(warnings().length, 1);
    assert.equal(answers().length, 2);
    assert.deepEqual((await current(flow)).decision, decision);
    assert.equal((await current(flow)).delivery, null);
    assert.deepEqual((await readTracking(f.db, flow.id)).shipments, []);
  });
}

test("a revoked keyboard timing out after retirement gets one delayed edit of the old message", async () => {
  let late, visible;
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (method !== "editMessageText" || params.chat_id !== groupId) return;
    if (!late) {
      late = params;
      await pending.promise;
      throw new TelegramError(TIMED_OUT);
    }
    visible = params;
  };
  const flow = await register();
  try {
    await waitFor(() => late, "keyboard edit");
    await f.updateOrder(flow, { phoneNumber: "380500000009" });
    await waitFor(() => visible && !visible.reply_markup.inline_keyboard.length, "retirement");
    await waitFor(async () => !(await reviews().where("message_id", late.message_id).first()).delivery, "acknowledgment");
  } finally {
    pending.resolve();
  }
  await idle();
  const final = visible;
  assert.match(final.text, /неактуальне/);
  visible = late;
  await click({ ...flow, prompt: late }, "yes");
  await recover(flow);
  assert.equal(visible, late);
  await retryNow(flow);
  assert.deepEqual(visible, final);
  await retryNow(flow);
  assert.equal(edits().length, 3);
  assert.equal(warnings().length, 1);
  assert.equal((await current(flow)).decision, null);
  assert.equal(await f.statusOf(flow), PROCESSING);
});

test("a late keyboard during a terminal edit triggers another edit without a second decision", async () => {
  const keyboard = Promise.withResolvers();
  const terminalEdit = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (method !== "editMessageText" || params.chat_id !== groupId) return;
    if (params.reply_markup.inline_keyboard.length) await keyboard.promise;
    else if (edits().length === 2) await terminalEdit.promise;
  };
  const flow = await register();
  try {
    const prompt = await waitFor(() => buttons()[0], "first keyboard");
    assert.equal((await current(flow)).messageId, prompt.message_id);
    await click({ ...flow, prompt }, "no");
    await waitFor(() => edits()[1], "first terminal edit");
    keyboard.resolve();
    await waitFor(() => edits()[2], "repair after late keyboard");
    assert.deepEqual(edits()[2], edits()[1]);
    assert.deepEqual(edits()[2].reply_markup.inline_keyboard, []);
  } finally {
    keyboard.resolve();
    terminalEdit.resolve();
  }
  await stopOrderRefreshes(strapi);
  const latest = await current(flow);
  assert.equal(latest.delivery, null);
  assert.equal(latest.token, null);
  assert.equal(latest.decision.action, "no");
  assert.equal(answers().length, 1);
});

test("an in-flight rejection cannot leave an obsolete replacement request after the slot is filled", async () => {
  const flow = await openReviewInDiscussion();
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (method === "editMessageText" && params.message_id === flow.prompt.message_id) await pending.promise;
  };
  try {
    await click(flow, "no");
    assert.match(await terminal(flow), /📦 номер/);
    const replacement = number();
    carrier = ([ttn]) => [row(ttn, { CityRecipient: "Київ", WarehouseRecipientNumber: "1", WarehouseRecipient: "Відділення №1" })];
    await flow.say("📦 " + replacement);
    assert.equal((await readTracking(f.db, flow.id)).shipments[0].ttn, replacement);
  } finally {
    pending.resolve();
  }
  await waitFor(() => startOrderRefreshes(strapi).active.size === 0, "rejection edit completion");
  await recover(flow);
  const last = edits().filter((edit) => edit.message_id === flow.prompt.message_id).at(-1);
  assert.match(last.text, /ТТН відхилено/);
  assert.doesNotMatch(last.text, /📦 номер|Потрібна нова ТТН/);
  assert.deepEqual(last.reply_markup.inline_keyboard, []);
});

test("a committed recipient edit retires its saved warning immediately", async () => {
  const flow = await openReviewInDiscussion();
  await f.updateOrder(flow, { department: "Відділення №9" });
  assert.match(await terminal(flow), /неактуальне/);
  await click(flow, "yes");
  assert.equal((await current(flow)).decision, null);
  assert.equal(requests.length, 1);
  assert.equal(answers().length, 1);
});

test("an in-flight rejection uses the corrected shipment count in the replacement command", async () => {
  const flow = await openReviewInDiscussion({ slot: 2, total: 3 });
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (method === "editMessageText" && params.message_id === flow.prompt.message_id) await pending.promise;
  };
  try {
    await click(flow, "no");
    assert.match(await terminal(flow), /📦 2\/3 номер/);
    await flow.say("📦🔢 2");
    const code = confirmationLine();
    await flow.say(code);
    assert.equal((await readTracking(f.db, flow.id)).total, 2);
  } finally {
    pending.resolve();
  }
  await waitFor(() => startOrderRefreshes(strapi).active.size === 0, "corrected rejection completion");
  assert.match(edits().at(-1).text, /📦 2\/2 номер/);
});

test("the receipt and callback use the same verified message with either discussion proof", async () => {
  for (const omitted of ["reply_to_message", "message_thread_id"]) {
    client.intercept = (method, params, result) => {
      if (sending(method, params)) delete result[omitted];
    };
    const index = buttons().length;
    const flow = await opened(await register(), index);
    const sent = client.calls.find((call) => call.result?.message_id === flow.prompt.message_id).result;
    assert.equal(Object.hasOwn(sent, omitted), false);
    assert.equal(sent.reply_to_message?.message_id ?? sent.message_thread_id,
      omitted === "message_thread_id" ? flow.commentId : flow.thread);
    const callback = query(flow, "no");
    callback.message = { ...sent, message_thread_id: flow.thread, reply_markup: flow.prompt.reply_markup };
    await post({ callback_query: callback });
    assert.equal(client.callbacks.at(-1).message.message_id, sent.message_id);
    assert.equal((await current(flow)).decision.action, "no");
    assert.match(await terminal(flow), /відхилено/);
  }
});

for (const [field, change] of [
  ["missing author", () => ({ from: undefined })],
  ["missing group", () => ({ chat: undefined })],
  ["missing discussion", () => ({ message_thread_id: undefined, reply_to_message: undefined })],
  ["invalid author", () => ({ from: { ...bot, is_bot: false } })],
  ["indirect bot", () => ({ via_bot: bot })],
  ["forward", () => ({ forward_origin: { type: "user" } })],
  ["channel", () => ({ chat: { ...chat, type: "channel" } })],
  ["invalid target", () => ({ reply_to_message: null })],
  ["invalid thread", () => ({ message_thread_id: null })],
  ["target thread", (params) => ({ reply_to_message: { ...params.reply_parameters, message_thread_id: next() } })],
  ["sender", () => ({ from: { ...bot, id: bot.id + 1 } })],
  ["anonymous sender", () => ({ sender_chat: chat })],
  ["thread", () => ({ message_thread_id: next() })],
  ["chat", () => ({ chat: { ...chat, id: groupId - 10 } })],
  ["reply target", () => ({ reply_to_message: { message_id: next() } })],
  ["reply chat", (params) => ({ reply_to_message: { ...params.reply_parameters, chat: { id: groupId - 1 } } })],
  ["message", (params) => ({ message_id: params.reply_parameters.message_id })],
]) {
  test("a mismatched Telegram send receipt for the " + field + " cannot trigger buttons or duplicate posts", async (t) => {
    const logs = [];
    t.mock.method(strapi.log, "warn", (...args) => logs.push(args));
    client.intercept = (method, params, result) => {
      if (sending(method, params)) return JSON.parse(JSON.stringify({ ...result, ...change(params), text: "private-text " + phone }));
    };
    const flow = await register();
    await waitFor(() => warnings()[0], "Telegram receipt");
    await idle();
    await refreshTracking(strapi, flow.id);
    for (let i = 0; i < 4; i++) await retryNow(flow);
    const saved = await current(flow);
    assert.equal(warnings().length, 1);
    assert.equal(buttons().length, 0);
    assert.equal(saved.messageId, null);
    assert.equal(saved.delivery, null);
    assert.equal(saved.evidence.phase, "pending");
    assert.equal(saved.decision, null);
    assert.ok(logs.some((args) => String(args).includes("Order " + flow.id) && String(args).includes("prompt")));
    for (const value of ["private-text", phone, flow.ttn, config.botToken, saved.token]) {
      assert.ok(!JSON.stringify(logs).includes(value));
    }
  });
}

test("identity conflicts and terminal documents give private replacement instructions only once", async () => {
  for (const [fields, reason] of [
    [{ PhoneRecipient: "380500000009", RecipientFullName: "Андрій Шевчук" }, /телефон, ім’я або прізвище/],
    [{ DateCreated: "17.12.2026 14:00:00" }, /до замовлення/],
    [{ StatusCode: "2" }, /видалено/],
  ]) {
    carrier = ([ttn]) => [row(ttn, fields)];
    const count = warnings().length;
    const flow = await register({ slot: 2, total: 3 });
    const notice = await waitFor(() => warnings()[count], "notice for an unconfirmable waybill");
    assert.equal(notice.reply_parameters.message_id, flow.commentId);
    assert.equal(notice.reply_markup, undefined);
    assert.match(notice.text, reason);
    assert.match(notice.text, /📦🔁 2\/3 номер/u);
    if (fields.PhoneRecipient) assert.match(notice.text, /Strapi/);
    assert.ok(!notice.text.includes(flow.ttn));
    assert.doesNotMatch(notice.text, /38050000000|Андрій|Шевчук|Галицька/);
    await refreshTracking(strapi, flow.id);
    await recover(flow);
    assert.equal(warnings().length, count + 1);
    assert.equal((await current(flow)).token, null);
    assert.equal(buttons().length, 0);
  }
});

test("a redirect without a new point is informational until the carrier names it", async () => {
  carrier = ([ttn]) => [row(ttn, {
    StatusCode: "104", CityRecipient: "Київ", WarehouseRecipientNumber: "", WarehouseRecipient: "",
  })];
  const flow = await register();
  const notice = await waitFor(() => warnings()[0], "redirect notice");
  assert.match(notice.text, /Переадресовано/);
  assert.match(notice.text, /актуальний номер/);
  assert.equal(notice.reply_markup, undefined);
  await refreshTracking(strapi, flow.id);
  assert.equal(warnings().length, 1);
  carrier = ([ttn]) => [row(ttn, {
    StatusCode: "104", PhoneRecipient: phone, RecipientFullName: "Петренко Іван",
    CityRecipient: "Київ (Одеська обл.)", WarehouseRecipientNumber: "1", WarehouseRecipient: "Відділення №1",
  })];
  await refreshTracking(strapi, flow.id);
  const saved = await opened(flow);
  assert.match(saved.prompt.text, /Київська обл\./);
  assert.match(saved.prompt.text, /Одеська обл\./);
  assert.doesNotMatch(saved.prompt.text, /Звірте|Петренко|Іван/);
  assert.equal(warnings().length, 2);
});

const manualStatus = async (flow, text, status, reason) => {
  const id = await flow.say(text);
  assert.equal(await f.statusOf(flow), status);
  const comment = await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { messageId: id } });
  assert.equal(comment.statusSet, status);
  assert.doesNotMatch(JSON.stringify(comment.commandState), /warning|address|identity|replacement|⚠️/i);
  const reactions = calls("setMessageReaction").filter((reaction) => reaction.message_id === id);
  assert.deepEqual(reactions.map((reaction) => reaction.reaction), [[{ type: "emoji", emoji: "👍" }]]);
  const replies = calls("sendMessage").filter((reply) => reply.reply_parameters?.message_id === id);
  assert.equal(replies.length, 1, "one reminder in reply to the manual command");
  const [reply] = replies;
  assert.equal(reply.chat_id, groupId);
  assert.equal(reply.reply_markup, undefined);
  assert.ok(!reply.reply_parameters.allow_sending_without_reply);
  assert.match(reply.text, /^⚠️/);
  assert.match(reply.text, reason);
  const visible = JSON.stringify([comment.commandState, reply.text]);
  assert.doesNotMatch(visible, /38050000000|Петренко|Іван|Андрій|Шевчук|Галицька|Соборна/);
  assert.ok(!visible.includes(flow.ttn));
  assert.ok(client.calls.every((call) => !call.locked));
  return id;
};

test("free notes, captions and replays leave a pending address decision actionable", async () => {
  const flow = await openReviewInDiscussion();
  const review = await current(flow);
  const before = await f.orderRow(flow);
  const tracked = await readTracking(f.db, flow.id);
  const callCount = client.calls.length;
  for (const text of [
    "📦 відправлено о 14:30", "✅ ще не отримано", "🚫 1шт", "💳 не оплачено", "📦 ✅",
    "👍", "📦👍", "000000000000123", "📦👍 000000000000123 later",
    "↩️ 180 грн ще не витратили", "↩️ Ні, забрав", "↩️ 180 💸", "💸💳 00000000000000000001 note",
  ]) {
    const message_id = next();
    const message = { message_id, message_thread_id: flow.thread, chat, date, from: user(101), caption: text, photo: [] };
    await post({ message });
    await post({ edited_message: { ...message, caption: "✅", edit_date: date + 1 } });
    await post({ message });
  }
  assert.equal(client.calls.length, callCount);
  await flow.say("📦👍 000000000000123");
  await flow.say("📦👍 " + review.token);
  assert.deepEqual(await f.orderRow(flow), before);
  assert.deepEqual(await readTracking(f.db, flow.id), tracked);
  assert.deepEqual(await current(flow), review);
  await click(flow, "yes");
  assert.equal((await current(flow)).decision.action, "yes");
});

test("delivery costs, payments and refunds can be undone independently while an address is pending", async () => {
  const flow = await openReviewInDiscussion();
  const review = await current(flow);
  const money = async () => {
    const { delivery_loss, paid, refund, refund_amount } = await f.orderRow(flow);
    return [delivery_loss, Boolean(paid), refund, refund_amount];
  };
  await flow.say("↩️180");
  await flow.say("💳");
  await flow.say("💸 30");
  assert.deepEqual(await money(), [180, true, "partial", 30]);
  const replies = calls("sendMessage").length;
  await flow.say("↩️ Ні, забрав");
  await flow.say("↩️ 150 грн ще не витратили");
  assert.equal(calls("sendMessage").length, replies);
  for (const text of ["↩️ 0671234567", "↩️ " + flow.ttn, "↩️ 000000000000123", "↩️ abcd1234abcd"]) {
    const id = await flow.say(text);
    const saved = await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { messageId: id } });
    assert.equal(saved.text, "[tracking]");
    assert.ok(!JSON.stringify([saved, calls("sendMessage")]).includes(text.slice(3).trim()));
  }
  assert.deepEqual(await money(), [180, true, "partial", 30]);
  await flow.say("💸↩️");
  assert.deepEqual(await money(), [180, true, null, null]);
  await flow.say("💳↩️");
  assert.deepEqual(await money(), [180, false, null, null]);
  await flow.say("↩️↩️");
  assert.deepEqual(await money(), [null, false, null, null]);
  assert.deepEqual(await current(flow), review);
  await click(flow, "no");
  assert.equal((await current(flow)).decision.action, "no");
});

for (const change of ["recipient", "buyer"]) {
  test("address approval and buyer visibility follow the delivery contact after changing the " + change, async () => {
    const { readTrackingProgress } = await import("../src/order-tracking/progress.js");
    const { parcelView } = await import("../src/order-portal/parcels.js");
    const who = { name: "Олена", lastName: "Іваненко", phone: "+380 67 333 22 11" };
    const existing = await f.insertOrder({
      status: PROCESSING, name: "Іван", last_name: "Петренко", phone_number: phone,
      other_recipient: JSON.stringify(who), created_at: new Date("2026-12-18T09:00:00Z"),
      address: "Київ", department: "Відділення №1", delivery_type: "warehouse",
      order: [{ name: "Coal", quantity: 1, price: 100 }],
    });
    const fields = { StatusCode: "4", PhoneRecipient: "380673332211", RecipientFullName: "Іваненко Олена" };
    carrier = ([ttn]) => [row(ttn, fields)];
    const flow = await openReviewInDiscussion({ existing });
    const view = async () => (await readTrackingProgress(strapi, [flow.id], at, { project: parcelView })).get(flow.id);
    assert.deepEqual(requests[0].phones, ["380673332211"]);
    assert.doesNotMatch(flow.prompt.text, /Петренко|Іван|Олена|38067|38050/iu);
    assert.equal((await view()).parcels[0].ttn, undefined);
    await f.orders().where({ id: flow.id }).update(change === "recipient"
      ? { other_recipient: JSON.stringify({ ...who, lastName: "Бондар" }) } : { phone_number: "380500000111" });
    await click(flow, "yes");
    if (change === "recipient") {
      assert.equal((await current(flow)).decision, null);
      assert.equal(requests.length, 1);
      assert.equal((await view()).parcels[0].ttn, undefined);
      return;
    }
    await waitFor(async () => (await view()).parcels[0].ttn === flow.ttn, "fresh accepted parcel");
    assert.equal(await f.statusOf(flow), SHIPPED);
    Object.assign(fields, { StatusCode: "9", RecipientDateTime: "20.12.2026 12:00:00", PhoneRecipient: phone });
    await refreshTracking(strapi, flow.id);
    assert.equal((await readTracking(f.db, flow.id)).shipments[0].collectedFor, null);
    assert.equal(await f.statusOf(flow), SHIPPED);
    assert.equal((await view()).parcels[0].ttn, undefined);
  });
}

test("manual status keeps stock and reporting intact and fences an older poll during address review", async (t) => {
  const product = await f.createProduct({ name: "Coal", stock: 4 });
  const existing = await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }], {
    phoneNumber: phone, address: "Київ", department: "Відділення №1",
  });
  await f.orders().where({ id: existing.id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
  const flow = await openReviewInDiscussion({ existing });
  const reserved = await f.stock(product);
  const sheet = createFakeSheet();
  strapi.orderReportClient = sheet.client;
  t.after(() => { delete strapi.orderReportClient; });
  const pending = Promise.withResolvers();
  carrier = async ([ttn]) => {
    await pending.promise;
    return [row(ttn, { StatusCode: "9", RecipientDateTime: "20.12.2026 12:00:00", PhoneRecipient: phone })];
  };
  const poll = refreshTracking(strapi, flow.id);
  try {
    await waitFor(() => requests.length === 2, "carrier check before shipping");
    await manualStatus(flow, "📦", SHIPPED, /адрес/);
    assert.equal((await current(flow)).decision, null);
    await waitFor(() => sheet.cell("Доходи", "H2") === SHIPPED, "shipment report");
    assert.equal(sheet.cell("Доходи", "I2"), "Перевірити");
    assert.equal(sheet.cell("Доходи", "W2"), undefined);
    await manualStatus(flow, "✅", DONE, /адрес/);
    await waitFor(() => sheet.cell("Доходи", "H2") === DONE, "completion report");
    assert.equal(sheet.cell("Доходи", "I2"), "Так");
    assert.equal(sheet.cell("Доходи", "W2"), undefined);
  } finally {
    pending.resolve();
  }
  assert.equal((await poll).outcome, "stale");
  assert.equal(requests.length, 2);
  assert.equal((await readTracking(f.db, flow.id)).shipments[0].collectedFor, null);
  assert.equal(await f.isReserved(flow), true);
  assert.deepEqual(await f.stock(product), reserved);
  assert.ok(!(await f.orderRow(flow)).paid);
  assert.match(await terminal(flow), /неактуальне/);
  await click(flow, "yes");
  assert.match(answers().at(-1).text, /неактуальне/);
  assert.equal((await current(flow)).decision, null);
  assert.equal(warnings().length, 3);
});

test("manual status leaves the question actionable after shipping and warns once per command after rejection", async () => {
  const flow = await openReviewInDiscussion();
  const shipped = await manualStatus(flow, "📦", SHIPPED, /адрес/);
  await click(flow, "no");
  assert.match(await terminal(flow), /Потрібна нова ТТН/);
  const same = await manualStatus(flow, "📦", SHIPPED, /Потрібна нова ТТН/);
  await post({ message: { message_id: same, message_thread_id: flow.thread, chat, date, from: user(101), text: "📦" } });
  assert.equal(Number((await f.orderRow(flow)).status_comment_id), shipped);
  const done = await manualStatus(flow, "✅", DONE, /Потрібна нова ТТН/);
  assert.deepEqual(calls("setMessageReaction").map((reaction) => reaction.message_id), [shipped, same, done]);
  await flow.say("✅");
  const messages = calls("sendMessage").length;
  await flow.say("📦 відправлено о 14:30");
  assert.equal(calls("sendMessage").length, messages);
  assert.deepEqual(targets(), [flow.commentId, shipped, same, done]);
  assert.equal(await f.statusOf(flow), DONE);
  assert.equal((await current(flow)).decision.action, "no");
  const state = await readTracking(f.db, flow.id);
  assert.equal(state.total, 1);
  assert.deepEqual(state.shipments, []);
  assert.equal(requests.length, 1);
});

test("manual status can ship after rejection without a number and a failed command earns no reminder", async () => {
  const flow = await openReviewInDiscussion();
  await click(flow, "no");
  await terminal(flow);
  const items = await f.storedItems(flow);
  await f.orders().where({ id: flow.id }).update({ stock_reserved: false, order: "[]" });
  await flow.say("📦");
  assert.match(calls("sendMessage").at(-1).text, /Команду не виконано/);
  assert.equal(await f.statusOf(flow), PROCESSING);
  assert.equal(calls("setMessageReaction").length, 0);
  assert.deepEqual(targets(), [flow.commentId]);
  await f.orders().where({ id: flow.id }).update({ stock_reserved: true, order: JSON.stringify(items) });
  await manualStatus(flow, "📦", SHIPPED, /Потрібна нова ТТН/);
  assert.deepEqual((await readTracking(f.db, flow.id)).shipments, []);
});

for (const [field, fields] of [
  ["phone", { PhoneRecipient: "380500000009" }],
  ["name", { RecipientFullName: "Андрій Шевчук" }],
]) {
  test("manual status warns about a " + field + " conflict without changing payment or confirming receipt", async () => {
    carrier = ([ttn]) => [row(ttn, fields)];
    const flow = await register();
    await waitFor(() => warnings()[0], "identity notice");
    await flow.say("💳");
    const shipped = await manualStatus(flow, "📦", SHIPPED, /одержувача/);
    const done = await manualStatus(flow, "✅", DONE, /одержувача/);
    assert.deepEqual(targets(), [flow.commentId, shipped, done]);
    assert.ok((await f.orderRow(flow)).paid);
    const [shipment] = (await readTracking(f.db, flow.id)).shipments;
    assert.equal(shipment.confirmedFor, null);
    assert.equal(shipment.collectedFor, null);
    assert.equal(buttons().length, 0);
    assert.equal(requests.length, 1);
  });
}

for (const [stage, fields, reason] of [
  ["deleted", { StatusCode: "2" }, /видалено/],
  ["old", { DateCreated: "17.12.2026 14:00:00" }, /до замовлення/],
  ["redirected", { StatusCode: "104", WarehouseRecipientNumber: "", WarehouseRecipient: "" }, /переадрес/iu],
  ["mismatch", { WarehouseRecipientNumber: "", WarehouseRecipient: "" }, /доставки/],
]) {
  test("manual status names the unresolved " + stage + " problem on completion", async () => {
    carrier = ([ttn]) => [row(ttn, fields)];
    const flow = await register();
    await waitFor(async () => (await readTracking(f.db, flow.id)).shipments[0]?.carrier?.stage === stage, stage);
    await manualStatus(flow, "✅", DONE, reason);
    assert.equal((await readTracking(f.db, flow.id)).shipments[0].collectedFor, null);
  });
}

test("manual status reminders skip stale and denied commands and stay silent outside live mode", async () => {
  const flow = await openReviewInDiscussion();
  await flow.say("👌");
  await post({ message: {
    message_id: next(), message_thread_id: flow.thread, chat, date: date - 1, from: user(101), text: "✅",
  } });
  assert.match(calls("sendMessage").at(-1).text, /новіше рішення/);
  client.member = (id) => ({ user: user(id), status: id === 105 ? "member" : "administrator" });
  await flow.say("📦", 105);
  assert.match(calls("sendMessage").at(-1).text, /лише адміни/);
  assert.equal(await f.statusOf(flow), CONFIRMED);
  for (const mode of ["off", "dry-run"]) {
    strapi.config.set("order-tracking", { ...live, mode });
    await flow.say("📦");
    assert.equal(await f.statusOf(flow), SHIPPED);
  }
  assert.deepEqual(targets(), [flow.commentId]);
  assert.equal((await current(flow)).decision, null);
});

test("manual status skips the reminder if tracking stops while Telegram acknowledges the reaction", async () => {
  const flow = await openReviewInDiscussion();
  client.intercept = (method) => {
    if (method === "setMessageReaction") strapi.config.set("order-tracking", { mode: "off" });
  };
  await flow.say("📦");
  assert.equal(await f.statusOf(flow), SHIPPED);
  assert.equal(calls("setMessageReaction").length, 1);
  assert.deepEqual(targets(), [flow.commentId]);
});

test("manual status and post refresh finish during a private reminder outage without leaking the Telegram error", async (t) => {
  const flow = await openReviewInDiscussion();
  const logs = [];
  t.mock.method(strapi.log, "error", (...args) => logs.push(args));
  const pending = Promise.withResolvers();
  client.intercept = async (method, params) => {
    if (sending(method, params)) {
      await pending.promise;
      throw new Error("private-text " + phone + " " + flow.ttn + " " + config.botToken);
    }
  };
  let id;
  try {
    id = await manualStatus(flow, "📦", SHIPPED, /адрес/);
    assert.ok(calls("editMessageText").some((edit) => edit.message_id === flow.channelMessageId && edit.text.includes(SHIPPED)));
  } finally {
    pending.resolve();
  }
  await waitFor(() => logs.some((args) => String(args).includes("Order comment " + id)), "private send failure");
  for (const value of ["private-text", phone, flow.ttn, config.botToken]) assert.ok(!JSON.stringify(logs).includes(value));
  assert.deepEqual(targets(), [flow.commentId, id]);
});

test("a new region is visible and a later masked identity needs no second keyboard", async () => {
  const fields = { CityRecipient: "Іванівка", PhoneRecipient: phone, RecipientFullName: "Петренко Іван" };
  carrier = ([ttn]) => [row(ttn, fields)];
  const existing = await f.insertOrder({
    status: PROCESSING, name: "Іван", last_name: "Петренко", phone_number: phone, created_at: new Date("2026-12-18T09:00:00Z"),
    address: "Київ", department: "Відділення №1", delivery_type: "warehouse",
  });
  const first = await openReviewInDiscussion({ existing });
  const { token } = await current(first);
  Object.assign(fields, { PhoneRecipient: "", RecipientFullName: "" });
  await refreshTracking(strapi, first.id);
  await idle();
  assert.equal((await current(first)).token, token);
  assert.equal(buttons().length, 1);
  assert.doesNotMatch(first.prompt.text, /не надала|Петренко/);
  await click(first, "yes");
  await terminal(first);
  await refreshTracking(strapi, first.id);
  fields.CityRecipient = "Іванівка (Одеська обл.)";
  await refreshTracking(strapi, first.id);
  const newer = await opened(first, 1);
  assert.match(newer.prompt.text, /Раніше погоджено.*Іванівка.*область — немає даних/);
  assert.match(newer.prompt.text, /У ТТН.*Іванівка.*Одеська обл/);
  assert.match(first.prompt.text, /Якщо.*звірте/iu);
  await click(first, "no");
  assert.equal((await current(first)).decision, null);
});

test("after a redirect and approval an order edit keeps the hold and explains manual control", async () => {
  carrier = ([ttn]) => [row(ttn, { StatusCode: 104, CityRecipient: "Луцьк" })];
  const flow = await openReviewInDiscussion();
  await click(flow, "yes");
  await terminal(flow);
  await refreshTracking(strapi, flow.id);
  assert.equal((await current(flow)).decision.action, "yes");
  await f.updateOrder(flow, { address: "Луцьк", department: "Відділення №5" });
  carrier = ([ttn]) => [row(ttn, { StatusCode: 9, CityRecipient: "Луцьк", PhoneRecipient: phone,
    RecipientDateTime: "20.12.2026 11:00:00" })];
  await refreshTracking(strapi, flow.id);
  await refreshTracking(strapi, flow.id);
  const notice = await waitFor(() => warnings()[1], "redirect held after recipient edit");
  assert.match(notice.text, /актуальний номер.*пункт.*вручну/su);
  assert.doesNotMatch(notice.text, /не підтвердила/);
  assert.equal(warnings().length, 2);
  await click(flow, "no");
  const { shipments } = await readTracking(f.db, flow.id);
  assert.equal(shipments[0].carrier.stage, "redirected");
  assert.equal(shipments[0].collectedFor, null);
  assert.equal(await f.statusOf(flow), PROCESSING);
  await manualStatus(flow, "✅", DONE, /переадресування.*ТТН.*пункт.*вручну/isu);
});

test("a proven partial change gets one threaded notice before a complete question", async () => {
  for (const fields of [
    { CityRecipient: "Луцьк", WarehouseRecipientNumber: "", WarehouseRecipient: "" },
    { CityRecipient: "" }, { CityRecipient: "Бульвар Шевченка, 19" },
    { CityRecipient: "Садовий тупик" }, { CityRecipient: "мкр-н Тестовий" },
  ]) {
    const count = warnings().length;
    const index = buttons().length;
    carrier = ([ttn]) => [row(ttn, fields)];
    const flow = await register();
    await refreshTracking(strapi, flow.id);
    await idle();
    assert.equal(warnings().length, count + 1);
    const notice = warnings()[count];
    assert.equal(notice.reply_parameters.message_id, flow.commentId);
    assert.match(notice.text, /дані доставки.*не збігаються/iu);
    assert.doesNotMatch(notice.text, /Шевченка|Галицька|Садовий|Тестовий|до замовлення|Це ТТН/);
    assert.equal(notice.reply_markup, undefined);
    assert.equal(buttons().length, index);
    const saved = await current(flow);
    assert.equal(saved.token, null);
    assert.equal(saved.evidence.summary, null);
    carrier = ([ttn]) => [row(ttn)];
    await refreshTracking(strapi, flow.id);
    const complete = await opened(flow, index);
    assert.match(complete.prompt.text, /Луцьк.*№5/);
    assert.equal(warnings().length, count + 2);
  }
});

test("an explicit invalid message id replaces a keyboard once and retires an absent terminal target", async () => {
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId &&
      (buttons().length === 1 || !params.reply_markup.inline_keyboard.length)) {
      throw new TelegramError("Telegram answered HTTP 400: Bad Request: MESSAGE_ID_INVALID", 400);
    }
  };
  const flow = await register();
  await waitFor(() => buttons()[0], "first keyboard");
  await idle();
  assert.equal(warnings().length, 2);
  const saved = await opened(flow, 1);
  assert.notEqual(saved.prompt.message_id, buttons()[0].message_id);
  await click({ ...flow, prompt: buttons()[0] }, "yes");
  assert.equal((await current(flow)).decision, null);
  await click(saved, "no");
  await terminal(saved);
  await idle();
  for (let i = 0; i < 4; i++) await retryNow(flow);
  const retired = await current(flow);
  assert.equal(retired.decision.action, "no");
  assert.equal(retired.delivery, null);
  assert.equal(retired.messageId, null);
  assert.equal(edits().length, 3);
  assert.equal(warnings().length, 2);
});

test("repeated permission and rate limit errors back off with bounded private warnings then recover", async (t) => {
  const logs = [];
  t.mock.method(strapi.log, "warn", (message) => logs.push(message));
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.chat_id === groupId) {
      throw new TelegramError("MESSAGE_ID_INVALID private-text " + phone, buttons().length < 5 ? 403 : 429, 120);
    }
  };
  const flow = await register();
  const first = await paused(flow);
  const before = Date.now();
  for (let i = 0; i < 7; i++) await retryNow(flow);
  const saved = await paused(flow);
  assert.ok(saved.readyAt >= before + 120000);
  assert.equal(saved.messageId, first.messageId);
  assert.equal(saved.scope.keyboardRepair, undefined);
  const issues = logs.filter((message) => message.includes("shipment review buttons"));
  assert.ok(issues.length >= 1 && issues.length <= 3);
  assert.ok(issues[0].includes("HTTP 403"));
  for (const secret of ["private-text", phone, flow.ttn, saved.token]) assert.ok(!JSON.stringify(issues).includes(secret));
  client.intercept = undefined;
  await retryNow(flow);
  assert.equal((await current(flow)).delivery, null);
  assert.ok(buttons().every((edit) => edit.message_id === first.messageId));
  assert.equal(warnings().length, 1);
});

const confirmTotal = async (flow, total) => {
  await flow.say("📦🔢 " + total);
  const code = confirmationLine();
  await flow.say(code);
  await idle();
  assert.equal((await readTracking(f.db, flow.id)).total, total);
};

test("a settled rejection shows the new total in the same message and keeps the button inactive", async () => {
  const flow = await openReviewInDiscussion({ slot: 2, total: 3 });
  await click(flow, "no");
  assert.match(await terminal(flow), /📦 2\/3 номер/);
  await idle();
  const reserved = await current(flow);
  assert.equal(reserved.delivery, null);
  await confirmTotal(flow, 2);
  assert.match(edits().at(-1).text, /📦 2\/2 номер/);
  assert.deepEqual(edits().at(-1).reply_markup.inline_keyboard, []);
  assert.equal(edits().at(-1).message_id, flow.prompt.message_id);
  await click(flow, "yes");
  await retryNow(flow);
  const latest = await current(flow);
  assert.equal(latest.total, 2);
  assert.equal(latest.token, null);
  assert.deepEqual(latest.decision, reserved.decision);
  assert.equal(warnings().length, 1);
  assert.equal(edits().length, 3);
});

test("a corrected rejection awaiting retry loses its replacement instruction when the slot is filled", async () => {
  const flow = await openReviewInDiscussion({ slot: 2, total: 3 });
  await click(flow, "no");
  await terminal(flow);
  await idle();
  client.intercept = (method, params) => {
    if (method === "editMessageText" && params.message_id === flow.prompt.message_id) {
      throw new TelegramError("Too many requests", 429, 60);
    }
  };
  await confirmTotal(flow, 2);
  assert.equal((await current(flow)).delivery, "rejected");
  assert.match(edits().at(-1).text, /📦 2\/2 номер/);
  client.intercept = undefined;
  const replacement = number();
  carrier = ([ttn]) => [row(ttn, { CityRecipient: "Київ", WarehouseRecipientNumber: "1", WarehouseRecipient: "Відділення №1" })];
  await flow.say("📦 2/2 " + replacement);
  await retryNow(flow);
  await click(flow, "yes");
  const last = edits().at(-1);
  assert.equal(last.message_id, flow.prompt.message_id);
  assert.match(last.text, /ТТН відхилено/);
  assert.doesNotMatch(last.text, /📦|Потрібна нова/);
  assert.equal(warnings().length, 1);
  const state = await readTracking(f.db, flow.id);
  assert.equal(state.total, 2);
  assert.equal(state.shipments[0].ttn, replacement);
  assert.equal(state.shipments[0].slot, 2);
  assert.equal((await current(flow)).decision, null);
});

for (const status of [DONE, CANCELLED]) {
  test("the first bare parcel reopening a " + (status === DONE ? "completed" : "cancelled") +
    " order warns once about its reserved slot", async () => {
    const product = await f.catalog.coal(5);
    const existing = await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }], {
      phoneNumber: phone, address: "Київ", department: "Відділення №1",
    });
    await f.orders().where({ id: existing.id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
    const flow = await openReviewInDiscussion({ existing });
    const stock = await f.stock(product);
    await click(flow, "no");
    await terminal(flow);
    await flow.say(status === DONE ? "✅" : "❌");
    const before = warnings().length;
    if (status === DONE) await flow.say("✅");
    await flow.say("📦 відправлено о 14:30");
    assert.equal(await f.statusOf(flow), status);
    assert.equal(await f.isReserved(flow), status !== CANCELLED);
    assert.equal(warnings().length, before);
    const reopened = await manualStatus(flow, "📦", SHIPPED, /Потрібна нова ТТН/);
    await post({ message: { message_id: reopened, message_thread_id: flow.thread, chat, date, from: user(101), text: "📦" } });
    assert.equal(warnings().length, before + 1);
    await manualStatus(flow, "📦", SHIPPED, /Потрібна нова ТТН/);
    await click(flow, "yes");
    assert.equal(await f.isReserved(flow), true);
    assert.deepEqual(await f.stock(product), stock);
    assert.equal((await current(flow)).decision.action, "no");
    assert.deepEqual((await readTracking(f.db, flow.id)).shipments, []);
    assert.equal(requests.length, 1);
  });
}

for (const slow of ["review", "header"]) {
  test("a slow " + slow + " recovery does not block or duplicate the other periodic sweep", async () => {
    const { recordOrderRefresh } = require("../src/order-telegram/refresh-queue");
    const worker = startOrderRefreshes(strapi);
    const order = await discussion();
    const queued = () => f.db("order_refreshes").where("order_id", order.id).first();
    const enqueue = (status) => f.db.transaction(async (trx) => {
      await trx("orders").where({ id: order.id }).update({ status });
      await recordOrderRefresh(strapi, trx, order.id);
    });
    const hold = Promise.withResolvers();
    let blocked = false;
    client.intercept = async (method, params) => {
      if (method !== "editMessageText") return;
      const keyboard = params.reply_markup?.inline_keyboard.length;
      if (keyboard && buttons().length === 1) throw new TelegramError("Rate limited", 429, 60);
      if (slow === "review" ? keyboard : params.message_id === order.channelMessageId) {
        blocked = true;
        await hold.promise;
      }
    };
    const flow = await register();
    await paused(flow);
    await idle();
    await enqueue(SHIPPED);
    if (slow === "review") await dueNow(flow);
    const first = worker.tick();
    let second;
    try {
      await waitFor(() => blocked && worker.active.size === 1, "only the slow recovery in progress");
      if (slow === "review") {
        await waitFor(async () => !await queued(), "first header completed");
        await enqueue(DONE);
      } else await dueNow(flow);
      second = worker.tick();
      if (slow === "review") await waitFor(async () => !await queued(), "independent header recovery");
      else await waitFor(async () => (await current(flow)).delivery === null, "independent keyboard recovery");
    } finally {
      hold.resolve();
      await Promise.all([first, second]);
    }
    assert.equal(worker.active.size, 0);
    assert.equal(buttons().length, 2);
    assert.equal(buttons()[0].message_id, buttons()[1].message_id);
    assert.equal(warnings().length, 1);
    const header = calls("editMessageText").filter(({ message_id }) => message_id === order.channelMessageId);
    assert.equal(header.length, slow === "review" ? 2 : 1);
  });
}
