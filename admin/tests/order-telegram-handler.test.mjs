import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import {
  CANCELLED,
  CONFIRMED,
  DONE,
  ORDER_UID,
  PROCESSING,
  SHIPPED,
  assertRejected,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { ORDER_COMMENT_UID, ORDER_POST_UID } = require("../src/order-telegram/content-types.js");
const { findPostByThread, registerOrderPosts } = require("../src/order-telegram/posts.js");
const { readOrderTelegramConfig } = require("../src/order-telegram/settings.js");
const { LOSS_REPLIES, PAYMENT_REPLIES, REPLIES } = require("../src/order-telegram/texts.js");
const { replies: trackingReplies } = require("../src/order-tracking/uk.js");
const { describeMessage, saveComment } = require("../src/order-telegram/comments.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");
const { syncOrderToSheet } = require("../src/order-report/sheet-sync");
const { COMMANDS, SHIPMENTS, recipientKey, readTracking } = require("../src/order-tracking/store");
const { REVIEW_UID } = require("../src/reviews/content-types.js");

const CHANNEL_ID = -1001000000001;
const GROUP_ID = -1001000000002;
const CONFIG = {
  botToken: "test-token",
  webhookSecret: "test-secret",
  channelId: String(CHANNEL_ID),
  groupId: String(GROUP_ID),
  publicUrl: "https://admin.example.test",
  timeoutMs: 1000,
};
const NOW = new Date("2026-12-14T13:30:00Z");
const BODY = "\n👤 Client\n📞 +380000000000";

let app;
let strapi;
let f;
let client;
let handler;
let nextId = 3000;
let failUpdate = null;
let beforeOrderUpdate;
const orderUpdates = [];

const newId = () => (nextId += 1);

const tickingClock = (start = NOW.getTime()) => {
  let time = start;
  return () => new Date((time += 1));
};

const makeHandler = (options = {}) =>
  createUpdateHandler(strapi, {
    client,
    config: readOrderTelegramConfig(strapi),
    now: tickingClock(),
    ...options,
  });

before(async () => {
  app = await startStrapi({ name: "order_telegram_handler", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  strapi.documents.use(async (context, next) => {
    if (context.uid === ORDER_UID && context.action === "update") {
      orderUpdates.push(context.params);
      if (failUpdate) throw failUpdate;
      await beforeOrderUpdate?.(context.params);
    }
    return next();
  });
});
after(() => app?.stop());

beforeEach(() => {
  strapi.config.set("order-telegram", { ...CONFIG });
  client = fakeClient();
  strapi.orderTelegramClient = client;
  handler = makeHandler();
  failUpdate = null;
  beforeOrderUpdate = null;
  orderUpdates.length = 0;
});
afterEach(() => {
  delete strapi.orderTelegramClient;
});

const settle = () => strapi.db.settleTransactionHooks();

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/order-telegram/${name}.json`, import.meta.url), "utf8"));

const messageOf = (update) => update.message ?? update.edited_message;

const withMessage = (name, patch) => {
  const update = fixture(name);
  Object.assign(messageOf(update), patch);
  return update;
};

const automaticCopy = (name, { thread, channelMessageId }) => {
  const update = fixture(name);
  const message = messageOf(update);
  message.message_id = thread;
  message.forward_origin.message_id = channelMessageId;
  return update;
};

const postedOrder = async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
  const channelMessageId = newId();
  await registerOrderPosts(strapi, order.id, [
    { messageId: channelMessageId, text: `🔄 ${PROCESSING}${BODY}` },
  ]);
  const thread = newId();
  assert.equal(await handler.handle(automaticCopy("automatic-copy", { thread, channelMessageId })), "thread");
  await settle();
  client.calls.length = 0;
  orderUpdates.length = 0;
  return { ...order, coal, thread, channelMessageId };
};

const commentOn = (order, name, patch = {}) =>
  withMessage(name, { message_id: newId(), message_thread_id: order.thread, ...patch });

const handle = async (update, target = handler) => {
  const outcome = await target.handle(update);
  await settle();
  return outcome;
};

const commentRows = (messageId) =>
  strapi.db.query(ORDER_COMMENT_UID).findMany({
    where: { messageId },
    populate: { order: { select: ["id"] } },
  });

const commentRow = async (messageId) => {
  const rows = await commentRows(messageId);
  assert.equal(rows.length, 1, `one comment row for message ${messageId}`);
  return rows[0];
};

const orderRow = (order) => strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });

const callsOf = (method) => client.calls.filter((call) => call.method === method);
const headerEdits = () => callsOf("editMessageText").map((call) => call.params.text.split("\n", 1)[0]);
const replies = () => callsOf("sendMessage").map((call) => call.params);

const assertReply = (messageId, text) => {
  assert.deepEqual(replies(), [
    { chat_id: GROUP_ID, text, reply_parameters: { message_id: messageId } },
  ]);
};

const assertThumbsUp = (messageId) => {
  assert.deepEqual(
    callsOf("setMessageReaction").map((call) => call.params),
    [{ chat_id: GROUP_ID, message_id: messageId, reaction: [{ type: "emoji", emoji: "👍" }] }]
  );
};

test("a reused message number in a different channel cannot redirect an order discussion", async () => {
  const order = await postedOrder();
  const channelId = -1008888888888;
  strapi.config.set("order-telegram", { ...CONFIG, channelId: String(channelId) });
  const next = makeHandler();
  const copy = automaticCopy("automatic-copy", { channelMessageId: order.channelMessageId, thread: newId() });
  copy.message.forward_origin.chat.id = channelId;
  await handle(copy, next);
  assert.equal(await findPostByThread(strapi, copy.message.message_id), null);
  assert.equal(await handle(say(order, "❌"), next), "ignored");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(client.calls, []);
  strapi.config.set("order-telegram", { ...CONFIG });
  assert.equal((await findPostByThread(strapi, order.thread)).orderId, order.id);
});

test("automatic copy links the thread; an edit of the copy changes nothing", async () => {
  const order = await postedOrder();
  const linked = await findPostByThread(strapi, order.thread);
  assert.deepEqual([linked.orderId, linked.part], [order.id, 1]);

  const otherThread = newId();
  const edit = automaticCopy("automatic-copy-edit", {
    thread: otherThread,
    channelMessageId: order.channelMessageId,
  });
  assert.equal(await handle(edit), "thread");
  assert.equal(await findPostByThread(strapi, otherThread), null);
  assert.equal((await findPostByThread(strapi, order.thread)).orderId, order.id);
  assert.deepEqual(await commentRows(otherThread), []);
  assert.deepEqual(client.calls, []);
});

test("an automatic copy of another channel's post links nothing", async () => {
  const update = automaticCopy("automatic-copy", { thread: newId(), channelMessageId: newId() });
  messageOf(update).forward_origin.chat.id = -1001000000009;
  assert.equal(await handle(update), "thread");
  assert.equal(await findPostByThread(strapi, messageOf(update).message_id), null);
});

test("a standalone completion command from an admin completes the order", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const { message_id: messageId, date } = messageOf(update);

  assert.equal(await handle(update), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, DONE);
  assert.equal(row.statusChangedBy, "Олег");
  const changedAt = new Date(row.statusChangedAt).getTime() - NOW.getTime();
  assert.ok(changedAt > 0 && changedAt < 1000, `statusChangedAt comes from the clock: ${changedAt}`);
  assert.equal(Number(row.statusCommentId), messageId);

  const comment = await commentRow(messageId);
  assert.equal(comment.order.id, order.id);
  assert.equal(comment.statusSet, DONE);
  assert.equal(comment.text, "✅");
  assert.equal(Number(comment.authorId), 501);
  assert.equal(comment.authorName, "Олег");
  assert.equal(comment.anonymous, false);
  assert.equal(comment.media, null);
  assert.equal(comment.link, `https://t.me/c/1000000002/${messageId}?thread=${order.thread}`);
  assert.equal(new Date(comment.sentAt).getTime(), date * 1000);
  assert.equal(comment.editedAt, null);
  assert.equal(comment.summary, "14.12 15:30 Олег: ✅");
  assert.ok(comment.publishedAt);

  assert.deepEqual(callsOf("getChatMember").map((call) => call.params), [
    { chat_id: GROUP_ID, user_id: 501 },
  ]);
  assertThumbsUp(messageId);
  assert.deepEqual(headerEdits(), [`✅ ${DONE} · Олег · 14.12 15:30`]);
  assert.equal(callsOf("editMessageText")[0].params.message_id, order.channelMessageId);
  assert.deepEqual(replies(), []);
});

test("a reply to a comment with 📦 changes the status by its thread", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-reply");
  messageOf(update).reply_to_message.message_id = newId();
  assert.equal(await handle(update), "changed");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal((await commentRow(messageOf(update).message_id)).statusSet, SHIPPED);
});

test("free notes with leading controls stay silent on captions, edits and redelivery", async () => {
  const order = await itemOrder([2, 2]);
  await handle(say(order, "💳"));
  await handle(say(order, "💸 10"));
  const before = await snapshotOf(order);
  client.calls.length = 0;
  orderUpdates.length = 0;
  for (const text of [
    "📦 відправлено о 14:30", "📦 не відправлено", "✅ ще не отримано", "🚫 2шт", "🚫 нема нічого",
    "🚫 2 банки нема", "➖ 1 не видаляй", "💳 не оплачено", "💳 ні, чекаю", "💸 200 грн за колбу", "💸↩️ пізніше",
    "➖ 1 клієнт відмовився", "🚫 1 нема",
    "❌ 3 дні не бере трубку", "👌 передзвоню", "🔄 чекаю", "✅ 💳", "📦 ✅", "➕ 1 завтра", "➖ 2\n✅",
  ]) {
    const note = commentOn(order, "photo-comment", { caption: text });
    const id = note.message.message_id;
    assert.equal(await handle(note), "note", text);
    const saved = await commentRow(id);
    assert.equal(saved.text, text);
    assert.equal(saved.statusSet, null);
    assert.equal(saved.commandState.outcome, undefined);
    const correction = { ...note.message, edit_date: note.message.date + 1, caption: "🚫" };
    assert.equal(await handle({ edited_message: correction }), "note");
    assert.equal(await handle(note, makeHandler()), "note");
    assert.equal((await commentRow(id)).statusSet, null);
  }
  await assertUntouched(order, before);
  assert.deepEqual(client.calls, []);
});

test("a 👌 comment confirms the order and keeps its stock reserved", async () => {
  const order = await postedOrder();
  const reserved = await f.stock(order.coal);
  const update = commentOn(order, "admin-comment", { text: "👌" });

  assert.equal(await handle(update), "changed");

  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal(await f.isReserved(order), true);
  assert.deepEqual(await f.stock(order.coal), reserved);
  assert.equal((await commentRow(messageOf(update).message_id)).statusSet, CONFIRMED);
  assertThumbsUp(messageOf(update).message_id);
  assert.deepEqual(headerEdits(), [`👌 ${CONFIRMED} · Олег · 14.12 15:30`]);
});

test("a plain comment is stored as a note without Telegram calls", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "plain-comment");
  assert.equal(await handle(update), "note");
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.order.id, order.id);
  assert.equal(comment.text, messageOf(update).text);
  assert.equal(comment.statusSet, null);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(client.calls, []);
  assert.deepEqual(orderUpdates, []);
});

test("a photo with a standalone cancellation caption cancels the order and returns its stock", async () => {
  const order = await postedOrder();
  const reserved = await f.stock(order.coal);
  const update = commentOn(order, "photo-comment");

  assert.equal(await handle(update), "changed");

  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.coal), reserved.map((count) => count + 1));
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.media, "photo");
  assert.equal(comment.text, "❌");
  assert.equal(comment.statusSet, CANCELLED);
});

test("an anonymous admin changes the status", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "anonymous-comment");

  assert.equal(await handle(update), "changed");

  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal((await orderRow(order)).statusChangedBy, "анонімний адмін");
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.anonymous, true);
  assert.equal(comment.authorId, null);
  assert.equal(comment.authorName, "анонімний адмін");
  assert.deepEqual(callsOf("getChatMember"), []);
  assert.deepEqual(headerEdits(), [`📦 ${SHIPPED} · анонімний адмін · 14.12 15:30`]);
});

test("a comment sent as the channel changes the status as the anonymous admin", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "channel-comment");

  assert.equal(await handle(update), "changed");

  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal((await orderRow(order)).statusChangedBy, "анонімний адмін");
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.anonymous, true);
  assert.equal(comment.authorId, null);
  assert.equal(comment.authorName, "анонімний адмін");
  assert.deepEqual(callsOf("getChatMember"), []);
  assertThumbsUp(messageOf(update).message_id);
  assert.deepEqual(headerEdits(), [`📦 ${SHIPPED} · анонімний адмін · 14.12 15:30`]);
});

test("a location without text is stored as a note", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "plain-comment", {
    text: undefined,
    location: { latitude: 50.45, longitude: 30.52 },
  });
  assert.equal(await handle(update), "note");
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.order.id, order.id);
  assert.equal(comment.media, "location");
  assert.equal(comment.text, "");
  assert.deepEqual(client.calls, []);
});

test("a non-admin with ✅ is told off and the status stays", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "member-comment");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "denied");

  assert.equal(await f.statusOf(order), PROCESSING);
  assertReply(messageId, REPLIES.notAdmin);
  const comment = await commentRow(messageId);
  assert.equal(comment.statusSet, null);
  assert.equal(comment.text, "✅");
  assert.deepEqual(orderUpdates, []);
  assert.deepEqual(callsOf("setMessageReaction"), []);
});

test("the same changing update twice is applied once", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "changed");
  const changedAt = (await orderRow(order)).statusChangedAt;
  assert.equal(await handle(update, makeHandler({ now: tickingClock(NOW.getTime() + 60000) })), "duplicate");

  await commentRow(messageId);
  assert.equal(orderUpdates.length, 1);
  assertThumbsUp(messageId);
  assert.deepEqual(replies(), []);
  assert.equal((await orderRow(order)).statusChangedAt, changedAt);
  assert.equal(headerEdits().length, 1);
});

test("the same denied update twice replies once", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "member-comment");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "denied");
  assert.equal(await handle(update), "denied");

  await commentRow(messageId);
  assert.deepEqual(orderUpdates, []);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assertReply(messageId, REPLIES.notAdmin);
});

test("the same failed update twice replies once", async () => {
  const order = await postedOrder();
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await f.setStock(order.coal, 0);
  await settle();
  client.calls.length = 0;
  orderUpdates.length = 0;
  const update = commentOn(order, "admin-comment", { text: "🔄" });
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "failed");
  assert.equal(await handle(update), "failed");

  await commentRow(messageId);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(orderUpdates.length, 1);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assertReply(messageId, REPLIES.outOfStock);
});

test("a late original after its edit keeps the edited text and follows it", async () => {
  const order = await postedOrder();
  const messageId = newId();
  const edit = withMessage("comment-edit", { message_id: messageId, message_thread_id: order.thread });
  const original = withMessage("admin-comment", { message_id: messageId, message_thread_id: order.thread });

  assert.equal(await handle(edit), "note");
  assert.equal(await handle(original), "changed");

  const comment = await commentRow(messageId);
  assert.equal(comment.text, messageOf(edit).text);
  assert.ok(comment.editedAt);
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("a redelivery after an attempt that broke off is processed again", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;
  client.fail("getChatMember", new Error("Telegram is unreachable"));

  await assert.rejects(handler.handle(update), /unreachable/);
  assert.equal((await commentRow(messageId)).statusSet, null);
  assert.equal(await f.statusOf(order), PROCESSING);

  client.fail("getChatMember", null);
  assert.equal(await handle(update), "changed");
  assert.equal(await f.statusOf(order), DONE);
  assert.equal((await commentRow(messageId)).statusSet, DONE);
  assertThumbsUp(messageId);
});

test("overlapping deliveries of one update apply it once", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const outcomes = await Promise.all([handler.handle(update), handler.handle(update)]);
  await settle();
  assert.deepEqual(outcomes.sort(), ["changed", "duplicate"]);
  assert.equal(orderUpdates.length, 1);
  assertThumbsUp(messageOf(update).message_id);
});

test("an edit of an older comment only updates its text; removing the emoji keeps the status", async () => {
  const order = await postedOrder();
  const older = commentOn(order, "admin-comment");
  const latest = commentOn(order, "admin-reply", { text: "📦️" });
  const olderId = messageOf(older).message_id;
  const latestId = messageOf(latest).message_id;
  assert.equal(await handle(older), "changed");
  assert.equal(await handle(latest), "changed");
  assert.equal(Number((await orderRow(order)).statusCommentId), latestId);
  client.calls.length = 0;
  orderUpdates.length = 0;

  const editOfOlder = withMessage("comment-edit", {
    message_id: olderId,
    message_thread_id: order.thread,
    text: "❌",
  });
  assert.equal(await handle(editOfOlder), "note");
  assert.equal(await f.statusOf(order), SHIPPED);
  const olderRow = await commentRow(olderId);
  assert.equal(olderRow.text, "❌");
  assert.equal(new Date(olderRow.editedAt).getTime(), messageOf(editOfOlder).edit_date * 1000);
  assert.equal(olderRow.statusSet, DONE);

  const withoutEmoji = withMessage("comment-edit", {
    message_id: latestId,
    message_thread_id: order.thread,
    date: messageOf(latest).date,
    text: "ТТН 456",
  });
  assert.equal(await handle(withoutEmoji), "note");
  assert.equal(await f.statusOf(order), SHIPPED);
  const latestRow = await commentRow(latestId);
  assert.equal(latestRow.text, "ТТН 456");
  assert.equal(latestRow.statusSet, SHIPPED);
  assert.equal(latestRow.summary, "14.12 15:31 Олег: ТТН 456");
  assert.deepEqual(client.calls, []);
  assert.deepEqual(orderUpdates, []);
});

test("a comment with the current status only gets 👍", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment", { text: "🔄" });
  const messageId = messageOf(update).message_id;
  assert.equal(await handle(update), "same");
  const row = await orderRow(order);
  assert.equal(row.orderStatus, PROCESSING);
  assert.equal(row.statusChangedBy, null);
  assert.equal(row.statusCommentId, null);
  assert.equal((await commentRow(messageId)).statusSet, PROCESSING);
  assertThumbsUp(messageId);
  assert.deepEqual(orderUpdates, []);
  assert.deepEqual(headerEdits(), []);
  assert.deepEqual(replies(), []);
});

test("only a bare parcel edit can reopen a completed order for shipping", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;
  assert.equal(await handle(update), "changed");
  client.calls.length = 0;

  const edit = withMessage("comment-edit", { message_id: messageId, message_thread_id: order.thread });
  edit.edited_message.text = "📦 ТТН 123, ще в дорозі";
  assert.equal(await handle(edit), "note");
  assert.equal(await f.statusOf(order), DONE);
  assert.deepEqual(headerEdits(), []);
  edit.edited_message.text = "📦";
  edit.edited_message.edit_date += 1;
  assert.equal(await handle(edit), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, SHIPPED);
  assert.equal(Number(row.statusCommentId), messageId);
  const comment = await commentRow(messageId);
  assert.equal(comment.text, "📦");
  assert.equal(comment.statusSet, SHIPPED);
  assert.ok(comment.editedAt);
  assertThumbsUp(messageId);
  assert.deepEqual(headerEdits(), [`📦 ${SHIPPED} · Олег · 14.12 15:30`]);
});

test("an edit of a comment never stored is kept as a note", async () => {
  const order = await postedOrder();
  const edit = withMessage("comment-edit", { message_id: newId(), message_thread_id: order.thread });
  assert.equal(await handle(edit), "note");
  const comment = await commentRow(messageOf(edit).message_id);
  assert.equal(comment.text, messageOf(edit).text);
  assert.ok(comment.editedAt);
  assert.equal(comment.statusSet, null);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(client.calls, []);
});

test("🔄 on a cancelled order whose stock is gone keeps it cancelled", async () => {
  const order = await postedOrder();
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await f.setStock(order.coal, 0);
  await settle();
  client.calls.length = 0;
  const update = commentOn(order, "admin-comment", { text: "🔄" });
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "failed");

  assert.equal(await f.statusOf(order), CANCELLED);
  assertReply(messageId, REPLIES.outOfStock);
  assert.equal((await commentRow(messageId)).statusSet, null);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.ok((await f.stock(order.coal)).every((count) => count === 0));
});

test("any other update error is logged and reported in the thread", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;
  failUpdate = new Error("database went away test-token");
  const logs = captureErrorLogs(strapi);
  try {
    await assert.rejects(handle(update), { retryable: true });
  } finally {
    logs.restore();
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assertReply(messageId, REPLIES.failed);
  assert.equal((await commentRow(messageId)).statusSet, null);
  assert.equal(logs.logged.length, 1);
  const logged = logs.logged[0].map(String).join(" ");
  assert.match(logged, /database went away/);
  assert.doesNotMatch(logged, /test-token/);
});

test("a header that is not edited is reported, a lost reaction only logged", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;
  client.fail("setMessageReaction", new Error("Bad Request: reactions are off"));
  client.fail("editMessageText", new Error("Bad Request: message to edit not found"));
  const logs = captureErrorLogs(strapi);
  const warnings = [];
  const warn = strapi.log.warn;
  strapi.log.warn = (...args) => warnings.push(args);
  let outcome;
  try {
    outcome = await handle(update);
  } finally {
    logs.restore();
    strapi.log.warn = warn;
  }
  assert.equal(outcome, "changed");
  assert.equal(await f.statusOf(order), DONE);
  assert.equal((await commentRow(messageId)).statusSet, DONE);
  assertReply(messageId, REPLIES.headerFailed);
  const logged = [...logs.logged, ...warnings].map((args) => args.map(String).join(" ")).join("\n");
  assert.match(logged, /reactions are off/);
  assert.match(logged, /message to edit not found/);
});

test("comments outside order threads, other chats, service messages and bots are ignored", async () => {
  const order = await postedOrder();
  const orphanThread = newId();
  assert.equal(
    await handle(automaticCopy("automatic-copy", { thread: orphanThread, channelMessageId: newId() })),
    "thread"
  );
  const updates = [
    withMessage("admin-comment", { message_id: newId(), message_thread_id: newId() }),
    withMessage("admin-comment", { message_id: newId() }),
    commentOn(order, "other-chat"),
    commentOn(order, "service-message"),
    commentOn(order, "bot-comment"),
    { update_id: 1, channel_post: { message_id: newId(), chat: { id: CHANNEL_ID }, text: "✅" } },
  ];
  const waiting = withMessage("admin-comment", { message_id: newId(), message_thread_id: orphanThread });
  assert.equal(await handle(waiting), "queued");
  assert.deepEqual(await commentRows(messageOf(waiting).message_id), []);
  delete messageOf(updates[1]).message_thread_id;
  for (const update of updates) {
    assert.equal(await handle(update), "ignored", JSON.stringify(update));
    const message = messageOf(update);
    if (message) assert.deepEqual(await commentRows(message.message_id), []);
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(client.calls, []);
  assert.deepEqual(orderUpdates, []);
});

test("a 🙈 reply in the orders group is not a review command", async () => {
  const order = await postedOrder();
  const groupMessageId = newId();
  const review = await strapi.db.query(REVIEW_UID).create({
    data: {
      productOdId: order.coal.odId,
      rating: 4,
      firstName: "Іван",
      lastName: "Петренко",
      phone: "380960001385",
      dedupeKey: `${order.coal.odId}:${groupMessageId}`,
      hidden: false,
      groupMessageId,
      messageText: "⭐ Новий відгук: 4 з 5",
    },
  });
  const outside = withMessage("admin-comment", { message_id: newId(), text: "🙈", reply_to_message: { message_id: groupMessageId } });
  delete messageOf(outside).message_thread_id;
  const inThread = commentOn(order, "admin-comment", { text: "🙈", reply_to_message: { message_id: groupMessageId } });

  assert.equal(await handle(outside), "ignored");
  assert.equal(await handle(inThread), "note");
  assert.equal((await commentRow(messageOf(inThread).message_id)).text, "🙈");
  assert.deepEqual(client.calls, []);
  assert.equal((await strapi.db.query(REVIEW_UID).findOne({ where: { id: review.id } })).hidden, false);
});

test("each new order action checks the same administrator's current role once", async () => {
  const first = await postedOrder();
  const second = await postedOrder();
  assert.equal(await handle(commentOn(first, "admin-comment")), "changed");
  assert.equal(await handle(commentOn(second, "admin-reply")), "changed");
  assert.equal(await f.statusOf(first), DONE);
  assert.equal(await f.statusOf(second), SHIPPED);
  assert.deepEqual(callsOf("getChatMember").map(({ params }) => params), [
    { chat_id: GROUP_ID, user_id: 501 },
    { chat_id: GROUP_ID, user_id: 501 },
  ]);
});

test("the admin check is asked again once the cache expires", async () => {
  let clock = NOW.getTime();
  const timed = makeHandler({ now: () => new Date(clock), adminCacheMs: 1000 });
  const order = await postedOrder();
  assert.equal(await handle(commentOn(order, "member-comment"), timed), "denied");
  assert.equal(await handle(commentOn(order, "member-comment"), timed), "denied");
  assert.equal(callsOf("getChatMember").length, 1);
  clock += 1001;
  assert.equal(await handle(commentOn(order, "member-comment"), timed), "denied");
  assert.equal(callsOf("getChatMember").length, 2);
});

test("describeMessage reads the author, media and link", () => {
  const anonymous = messageOf(fixture("anonymous-comment"));
  assert.deepEqual(describeMessage(anonymous, GROUP_ID), {
    messageId: 15,
    authorId: null,
    authorName: "анонімний адмін",
    anonymous: true,
    text: "📦",
    media: null,
    link: "https://t.me/c/1000000002/15?thread=10",
    sentAt: new Date(anonymous.date * 1000),
    editedAt: null,
  });

  const photo = messageOf(fixture("photo-comment"));
  const described = describeMessage({ ...photo, document: { file_id: "doc" } }, GROUP_ID);
  assert.equal(described.media, "photo");
  assert.equal(described.text, "❌");
  assert.equal(described.authorId, 501);
  assert.equal(describeMessage({ ...photo, photo: undefined, caption: undefined, voice: {} }, GROUP_ID).text, "");
  assert.equal(describeMessage({ ...photo, photo: undefined, voice: {} }, GROUP_ID).media, "voice");

  for (const kind of ["contact", "location", "poll"]) {
    const only = { ...photo, photo: undefined, caption: undefined, [kind]: {} };
    assert.equal(describeMessage(only, GROUP_ID, CHANNEL_ID).media, kind);
  }
  assert.equal(describeMessage(photo, GROUP_ID, CHANNEL_ID).anonymous, false);

  const edit = messageOf(fixture("comment-edit"));
  assert.deepEqual(describeMessage(edit, GROUP_ID).editedAt, new Date(edit.edit_date * 1000));
});

test("concurrent saves of one comment leave one row", async () => {
  const order = await postedOrder();
  const described = describeMessage(messageOf(commentOn(order, "plain-comment")), GROUP_ID);
  const results = await Promise.all([
    saveComment(strapi, order.id, described),
    saveComment(strapi, order.id, { ...described, text: "edited", editedAt: NOW }),
  ]);
  assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
  assert.equal(results[0].id, results[1].id);
  const repeat = results.find((result) => !result.created);
  assert.ok([described.text, "edited"].includes(repeat.previousText));
  const row = await commentRow(described.messageId);
  assert.equal(row.order.id, order.id);
});

test("the database enforces one row per comment message", async () => {
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_COMMENT_UID);
  const { rows } = await strapi.db.connection.raw(
    "select indexdef from pg_indexes where tablename = ?",
    [tableName]
  );
  assert.ok(
    rows.some(
      ({ indexdef }) =>
        /UNIQUE/i.test(indexdef) && indexdef.includes(`(${attributes.messageId.columnName})`)
    ),
    "messageId needs a unique index for the upsert"
  );
});

const { ORDER_CHANGE_UID } = require("../src/order-telegram/content-types.js");
const {
  REASON,
  describeChange,
  describeProblems,
  describeUnmatched,
  describeZeroed,
} = require("../src/order-telegram/texts.js");
const { changeOrderItems, loadOrderView } = require("../src/api/order/utils/order-item-changes.js");
const { patchPostTexts } = require("../src/order-telegram/post-body.js");
const { replaceHeader } = require("../src/order-telegram/status.js");

const HEAD = `🔄 ${PROCESSING}`;
const CLIENT = "    👤 <b>Ім'я:</b> Client\n    ----------------------\n    🛒 <b>Замовлення:</b>";
const ITEM_SEPARATOR = "\n                ---------------------- ----------------------\n";

const keycap = (number) =>
  String(number)
    .split("")
    .map((digit) => `${digit}️⃣`)
    .join("");

const itemBlock = (item, position) =>
  [
    `            ${keycap(position)} <b>Назва:</b> ${item.name}`,
    `                 <b>Кількість:</b> ${item.quantity}`,
    `                 <b>Ціна:</b>  ${item.price}грн`,
    `                 <b>Знижка:</b> ${Number(item.discount) || 0}%`,
  ].join("\n");

const postTextOf = (items) => {
  const amounts = () => items.reduce((sum, item) => sum + Math.floor(Number(item.price) * Number(item.quantity)), 0);
  return [
    HEAD,
    CLIENT,
    items.map((item, index) => itemBlock(item, index + 1)).join(ITEM_SEPARATOR),
    "      ----------------------",
    `      💵 <b>Загальна сума:</b> ${amounts()} грн`,
    `      💵 <b>Загальна сума зі знижкою:</b> ${amounts()} грн`,
  ].join("\n");
};

let itemSequence = 0;
const itemOrder = async (quantities = [1, 3, 2], text = null, data) => {
  const created = [];
  for (const _ of quantities) {
    itemSequence += 1;
    created.push(
      await f.createProduct({ name: `Handler item ${itemSequence} sample`, ruName: `Товар ${itemSequence}`, stock: 5 }),
    );
  }
  return postItemOrder(created, quantities, text, data);
};

const postItemOrder = async (created, quantities, text, data) => {
  // Orders store their items sorted by compositeId, so prices and quantities follow that order.
  created.sort((a, b) => (a.compositeId < b.compositeId ? -1 : 1));
  const products = [];
  for (const [index, product] of created.entries()) {
    await f.products().where("document_id", product.documentId).update({ price: 100 + index * 10 });
    products.push({ ...product, ordered: quantities[index] });
  }
  const order = await f.createOrder(
    products.map((product) => ({ compositeId: product.compositeId, quantity: product.ordered })),
    data,
  );
  const items = await f.storedItems(order);
  const byPosition = items.map((item) => products.find((product) => product.compositeId === item.compositeId));
  assert.deepEqual(
    items.map((item) => Number(item.price)),
    quantities.map((_, index) => 100 + index * 10),
  );
  const base = text ?? postTextOf(items);
  const channelMessageId = newId();
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text: base }]);
  const thread = newId();
  assert.equal(await handler.handle(automaticCopy("automatic-copy", { thread, channelMessageId })), "thread");
  await settle();
  client.calls.length = 0;
  orderUpdates.length = 0;
  return { ...order, items, base, thread, channelMessageId, at: (position) => byPosition[position - 1] };
};

const say = (order, text, name = "admin-comment") => commentOn(order, name, { text });

const changesOf = (order) =>
  strapi.db.query(ORDER_CHANGE_UID).findMany({ where: { order: { id: order.id } }, orderBy: { id: "asc" } });

const heldUntil = async (product) =>
  (await f.products().where("document_id", product.documentId).select("restock_held_until")).map((row) =>
    row.restock_held_until === null ? null : new Date(row.restock_held_until).getTime(),
  );

const expectedPost = async (order, header = HEAD) => {
  const patched = patchPostTexts([order.base], await loadOrderView(strapi, order.id));
  assert.ok(patched, "the test post must line up with the order");
  return replaceHeader(patched[0], header);
};

const postEdits = () => callsOf("editMessageText").map((call) => call.params);

const assertPostEdited = async (order, header) => {
  assert.deepEqual(postEdits(), [
    {
      chat_id: CHANNEL_ID,
      message_id: order.channelMessageId,
      text: await expectedPost(order, header),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    },
  ]);
};

const assertUntouched = async (order, snapshot) => {
  assert.deepEqual(await snapshotOf(order), snapshot);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.deepEqual(postEdits(), []);
  assert.deepEqual(orderUpdates, []);
};

const snapshotOf = async (order) => ({
  row: await f.orderRow(order),
  stock: await Promise.all([1, 2, 3].map((position) => (order.at(position) ? f.stock(order.at(position)) : null))),
  changes: (await changesOf(order)).length,
});

test("🚫 2 zeroes the product, answers with the change and patches the post", async () => {
  const order = await itemOrder();
  const update = say(order, "🚫 2");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "items");

  assert.ok((await f.stock(order.at(2))).every((count) => count === 0));
  assert.ok((await heldUntil(order.at(2))).every((until) => until > NOW.getTime()));
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.equal(await f.statusOf(order), PROCESSING);
  const name = order.items[1].name;
  const totals = { amount: 100 * 1 + 120 * 2, amountWithDiscount: 100 * 1 + 120 * 2 };
  const text = describeChange({
    kind: "remove",
    reason: REASON.supplierOut,
    applied: [{ position: 2, name, quantity: 3, left: 0, stockEffect: "consumed", stockBefore: 2 }],
    totals,
  });
  assert.equal(text, `Прибрано (🚫 немає у постачальника):\n2. ${name} × 3 (на сайті було 2)\nНова сума: 340 грн`);
  assertThumbsUp(messageId);
  assertReply(messageId, text);
  await assertPostEdited(order);
  assert.ok(postEdits()[0].text.includes(`<s><b>Назва:</b> ${name}</s>`));
  const changes = await changesOf(order);
  assert.deepEqual(
    changes.map((change) => [change.position, change.action, change.reason, change.quantity, change.stockEffect]),
    [[2, "removed", REASON.supplierOut, 3, "consumed"]],
  );
  assert.equal(changes[0].stockBefore, 2);
  assert.equal(Number(changes[0].commentMessageId), messageId);
  assert.equal(changes[0].authorName, "Олег");
  assert.equal((await commentRow(messageId)).statusSet, null);
});

test("➖ 3 х1 returns one unit and ➕ 3 takes it back", async () => {
  const order = await itemOrder();
  const name = order.items[2].name;
  const removal = say(order, "➖ 3 х1");
  const removalId = messageOf(removal).message_id;

  assert.equal(await handle(removal), "items");
  assert.deepEqual(await f.stock(order.at(3)), [4, 4, 4, 4]);
  assertThumbsUp(removalId);
  assertReply(removalId, `Прибрано (➖ клієнт відмовився):\n3. ${name} × 1, лишилось 1\nНова сума: 550 грн`);
  await assertPostEdited(order);

  client.calls.length = 0;
  const restore = say(order, "➕ 3");
  const restoreId = messageOf(restore).message_id;
  assert.equal(await handle(restore), "items");
  assert.deepEqual(await f.stock(order.at(3)), [3, 3, 3, 3]);
  assertThumbsUp(restoreId);
  assertReply(restoreId, `Повернено:\n3. ${name} × 1\nНова сума: 670 грн`);
  assert.equal(postEdits().length, 1);
  assert.equal(postEdits()[0].text, order.base);
  assert.deepEqual(
    (await changesOf(order)).map((change) => [change.position, change.action, change.quantity, change.stockEffect]),
    [
      [3, "removed", 1, "returned"],
      [3, "restored", 1, "reserved"],
    ],
  );
});

for (const [receipt, metadata, control = "➖ 1", historicalText] of [
  ["current", false], ["missing flag", false], ["current", true], ["missing flag", true], ["missing decision", true],
  ["missing flag", false, "➖ 1", "➖ 1 клієнт відмовився"],
  ["missing flag", true, "➖ 1", "➖ 1 клієнт відмовився"],
  ["missing decision", false, "➖ 1", "➖ 1 клієнт відмовився"],
  ["missing decision", true, "➖ 1", " ➖️ №1️⃣ клієнт відмовився"],
  ["missing flag", false, "🚫 1", "🚫 1 нема"],
  ["missing flag", true, "🚫 1", "🚫 1 нема"],
  ["missing decision", false, "🚫 1", "🚫 1 нема"],
  ["missing decision", true, "🚫 1", "🚫️, #１ нема"],
]) {
  const source = historicalText ? `${control} with a note, ` : "";
  test(`an edit of an item command that emptied the order cannot reopen it (${source}${receipt}, metadata: ${metadata})`, async () => {
    const order = await itemOrder([1]);
    const original = say(order, control);
    assert.equal(await handle(original), "changed");
    assert.equal(await f.statusOf(order), CANCELLED);
    const messageId = original.message.message_id;
    const { id, commandState } = await commentRow(messageId);
    const decision = { at: original.message.date * 1000, updateId: original.update_id, emptied: true };
    assert.deepEqual(commandState.decision, decision);
    if (receipt !== "current") {
      if (receipt === "missing flag") delete commandState.decision.emptied;
      else delete commandState.decision;
      original.message.text = historicalText ?? control;
      await strapi.db.query(ORDER_COMMENT_UID).update({ where: { id }, data: { commandState, text: original.message.text } });
    }
    if (control === "🚫 1" && metadata) await f.setStock(order.at(1), 5);
    const before = await snapshotOf(order);
    client.calls.length = 0;
    orderUpdates.length = 0;
    if (metadata) {
      const update = editOf(original, original.message.text, 100004, 1);
      update.edited_message.has_protected_content = true;
      await handle(update, makeHandler());
    }
    const saved = await commentRow(messageId);
    await handle(editOf(original, "🔄", 100005, 2), makeHandler());
    await handle(editOf(original, "📦", 100006, 3), makeHandler());
    await handle(original, makeHandler());
    await assertUntouched(order, before);
    if (metadata) assert.deepEqual(saved.commandState.decision, decision);
    assert.deepEqual((await commentRow(messageId)).commandState.decision, decision);
    assert.deepEqual(replies(), []);
  });
}

for (const control of ["❌", "🚫"]) {
  test(`a legacy manual cancellation by ${control} still allows an authorized status correction`, async () => {
    const order = await itemOrder([1]);
    const original = say(order, control);
    assert.equal(await handle(original), "changed");
    assert.equal(await f.statusOf(order), CANCELLED);
    if (control === "🚫") await f.setStock(order.at(1), 5);
    const { id, commandState } = await commentRow(original.message.message_id);
    delete commandState.decision;
    await strapi.db.query(ORDER_COMMENT_UID).update({ where: { id }, data: { commandState } });
    await handle(editOf(original, control, 100004, 1), makeHandler());
    assert.equal(await handle(editOf(original, "🔄", 100005, 2), makeHandler()), "changed");
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  });
}

test("a command with a wrong position lists the problems and changes nothing", async () => {
  const order = await itemOrder();
  const before = await snapshotOf(order);
  const update = say(order, "🚫 2 9");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "rejected");

  const text = describeProblems([{ position: 9, code: "unknown" }]);
  assert.equal(text, "Нічого не змінено: позиції 9 немає в замовленні.");
  assertReply(messageId, text);
  await assertUntouched(order, before);
});

test("every problem code has its own wording", () => {
  assert.equal(
    describeProblems([
      { position: 1, code: "gone" },
      { position: 2, code: "too-many" },
      { position: 3, code: "nothing-removed" },
      { position: 4, code: "duplicate" },
    ]),
    "Нічого не змінено: позицію 1 вже прибрано; у позиції 2 лишилось менше; з позиції 3 стільки не прибирали; позиція 4 вказана двічі.",
  );
  assert.equal(describeUnmatched(["1. A", "2. B"]), "Залишок не змінено, поправ вручну: 1. A, 2. B");
});

test("describeChange sums the entries of one position and lists positions in order", () => {
  const text = describeChange({
    kind: "restore",
    reason: null,
    applied: [
      { position: 3, name: "C", quantity: 1, left: 2, stockEffect: "reserved" },
      { position: 1, name: "A", quantity: 1, left: 2, stockEffect: "reserved" },
      { position: 1, name: "A", quantity: 1, left: 2, stockEffect: "none" },
    ],
    totals: { amount: 10, amountWithDiscount: 9 },
  });
  assert.equal(text, "Повернено:\n1. A × 2\n3. C × 1\nНова сума: 9 грн");
});

test("describeChange notes the stock a zeroed product had only when it had some", () => {
  const totals = { amount: 10, amountWithDiscount: 9 };
  const text = describeChange({
    kind: "remove",
    reason: REASON.supplierOut,
    applied: [
      { position: 1, name: "A", quantity: 1, left: 1, stockEffect: "consumed", stockBefore: 0 },
      { position: 2, name: "B", quantity: 2, left: 0, stockEffect: "consumed", stockBefore: 7 },
      { position: 3, name: "C", quantity: 1, left: 0, stockEffect: "unmatched", stockBefore: null },
    ],
    totals,
  });
  assert.equal(
    text,
    [
      "Прибрано (🚫 немає у постачальника):",
      "1. A × 1, лишилось 1",
      "2. B × 2 (на сайті було 7)",
      "3. C × 1",
      "Нова сума: 9 грн",
      "Залишок не змінено, поправ вручну: 3. C",
    ].join("\n"),
  );
});

test("describeZeroed lists only the products that had stock", () => {
  assert.equal(
    describeZeroed([
      { name: "A", stockBefore: 2 },
      { name: "B", stockBefore: 0 },
      { name: "C", stockBefore: 5 },
    ]),
    "Залишок на сайті обнулено: A (було 2), C (було 5)",
  );
  assert.equal(describeZeroed([{ name: "B", stockBefore: 0 }]), null);
  assert.equal(describeZeroed([]), null);
});

test("a command without a position asks for one", async () => {
  const order = await itemOrder();
  const before = await snapshotOf(order);
  for (const text of ["➖", "🚫 х5", "➕", "➖ 2 0 3", "🚫 10-12", "➕ 1 ✖️"]) {
    client.calls.length = 0;
    const update = say(order, text);
    assert.equal(await handle(update), "rejected", text);
    assertReply(messageOf(update).message_id, REPLIES.noPositions);
    assert.deepEqual(callsOf("setMessageReaction"), [], text);
    assert.deepEqual(postEdits(), [], text);
  }
  client.calls.length = 0;
  await assertUntouched(order, before);
});

test("a non-admin item command is denied and changes nothing", async () => {
  const order = await itemOrder();
  const before = await snapshotOf(order);
  const update = say(order, "🚫 1", "member-comment");
  assert.equal(await handle(update), "denied");
  assertReply(messageOf(update).message_id, REPLIES.notAdmin);
  await assertUntouched(order, before);
});

test("an edit that turns a comment into an item command changes nothing", async () => {
  const order = await itemOrder();
  const note = say(order, "дзвонили клієнту");
  const status = say(order, "📦");
  assert.equal(await handle(note), "note");
  assert.equal(await handle(status), "changed");
  client.calls.length = 0;
  orderUpdates.length = 0;
  const before = await snapshotOf(order);

  for (const original of [note, status]) {
    const edit = withMessage("comment-edit", {
      message_id: messageOf(original).message_id,
      message_thread_id: order.thread,
      text: "🚫 1",
    });
    assert.equal(await handle(edit), "note");
    assert.equal((await commentRow(messageOf(original).message_id)).text, "🚫 1");
  }
  assert.deepEqual(replies(), []);
  await assertUntouched(order, before);
});

test("a redelivered item command is applied once", async () => {
  const order = await itemOrder();
  const update = say(order, "➖ 2 х1");
  assert.equal(await handle(update), "items");
  assert.equal(await handle(update, makeHandler()), "duplicate");

  assert.deepEqual(await f.stock(order.at(2)), [3, 3, 3, 3]);
  assert.equal((await changesOf(order)).length, 1);
  assert.equal(replies().length, 1);
  assertThumbsUp(messageOf(update).message_id);
  assert.equal(postEdits().length, 1);
});

test("a redelivery after a crash before the answer refreshes the post silently", async () => {
  const order = await itemOrder();
  const update = say(order, "➖ 2 х1");
  const message = messageOf(update);
  const described = describeMessage(message, GROUP_ID, CHANNEL_ID);
  await saveComment(strapi, order.id, described);
  await changeOrderItems(
    strapi,
    order.id,
    { kind: "remove", reason: REASON.clientRefused, lines: [{ position: 2, quantity: 1 }] },
    { authorName: "Олег", authorId: 501, commentMessageId: message.message_id, at: NOW },
  );
  await settle();
  client.calls.length = 0;

  assert.equal(await handle(update), "duplicate");

  assert.deepEqual(await f.stock(order.at(2)), [3, 3, 3, 3]);
  assert.equal((await changesOf(order)).length, 1);
  await assertPostEdited(order);
  assert.deepEqual(replies(), []);
  assert.deepEqual(callsOf("setMessageReaction"), []);
});

test("a redelivered item command that was never applied is applied and answered", async () => {
  const order = await itemOrder();
  const update = say(order, "➖ 2 х1");
  const message = messageOf(update);
  await saveComment(strapi, order.id, describeMessage(message, GROUP_ID, CHANNEL_ID));

  assert.equal(await handle(update), "items");

  assert.deepEqual(await f.stock(order.at(2)), [3, 3, 3, 3]);
  assertThumbsUp(message.message_id);
  assert.equal(replies().length, 1);
  await assertPostEdited(order);
});

test("➖ of everything that is left cancels the order as a client refusal", async () => {
  const order = await itemOrder([1, 2]);
  const update = say(order, "➖ 1 2");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, CANCELLED);
  assert.equal(row.cancelReason, REASON.clientRefused);
  assert.equal(Number(row.statusCommentId), messageId);
  assert.equal(row.statusChangedBy, "Олег");
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(order.at(2)), [5, 5, 5, 5]);
  assert.deepEqual(await f.storedItems(order), order.items);
  assert.equal((await changesOf(order)).length, 0);
  assert.equal((await commentRow(messageId)).statusSet, CANCELLED);
  assertThumbsUp(messageId);
  assert.equal(REPLIES.emptied, "Прибрано все, що лишалось: замовлення скасовано.");
  assertReply(messageId, REPLIES.emptied);
  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · клієнт відмовився · Олег · 14.12 15:30`]);
  client.calls.length = 0;
  assert.equal(await handle(update, makeHandler()), "duplicate");
  assert.equal(replies().length, 0);
});

test("🚫 of everything that is left cancels the order as a supplier shortage", async () => {
  const order = await itemOrder([1, 2]);
  const update = say(order, "🚫 1 2");
  assert.equal(await handle(update), "changed");
  const row = await orderRow(order);
  assert.equal(row.orderStatus, CANCELLED);
  assert.equal(row.cancelReason, REASON.supplierOut);
  assert.ok((await f.stock(order.at(1))).every((count) => count === 0));
  assert.ok((await f.stock(order.at(2))).every((count) => count === 0));
  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · немає у постачальника · Олег · 14.12 15:30`]);
  assertReply(
    messageOf(update).message_id,
    `${REPLIES.emptied}\nЗалишок на сайті обнулено: ${order.items[0].name} (було 4), ${order.items[1].name} (було 3)`,
  );
});

test("🚫 2 on the last line left cancels the order and says so", async () => {
  const order = await itemOrder([1, 3]);
  assert.equal(await handle(say(order, "➖ 1")), "items");
  client.calls.length = 0;
  const update = say(order, "🚫 2");
  assert.equal(await handle(update), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.ok((await f.stock(order.at(2))).every((count) => count === 0));
  assertReply(
    messageOf(update).message_id,
    `${REPLIES.emptied}\nЗалишок на сайті обнулено: ${order.items[1].name} (було 2)`,
  );
});

test("🚫 without positions cancels the order and zeroes every product", async () => {
  const order = await itemOrder();
  const update = say(order, "🚫");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, CANCELLED);
  assert.equal(row.cancelReason, REASON.supplierOut);
  assert.equal(row.stockReserved, false);
  assert.equal(Number(row.statusCommentId), messageId);
  for (const position of [1, 2, 3]) {
    assert.ok((await f.stock(order.at(position))).every((count) => count === 0));
    assert.ok((await heldUntil(order.at(position))).every((until) => until > NOW.getTime()));
  }
  assert.equal(orderUpdates.length, 1);
  assert.equal((await commentRow(messageId)).statusSet, CANCELLED);
  assertThumbsUp(messageId);
  assertReply(
    messageId,
    describeZeroed(order.items.map((item, index) => ({ name: item.name, stockBefore: 5 - [1, 3, 2][index] }))),
  );
  assert.ok(replies()[0].text.startsWith(`Залишок на сайті обнулено: ${order.items[0].name} (було 4), `));
  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · немає у постачальника · Олег · 14.12 15:30`]);
});

test("🚫 without positions names the lines whose product is gone", async () => {
  const order = await itemOrder([1, 2]);
  await f.products().where("document_id", order.at(2).documentId).delete();
  const update = say(order, "🚫");
  assert.equal(await handle(update), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.ok((await f.stock(order.at(1))).every((count) => count === 0));
  assert.deepEqual(
    replies().map((sent) => sent.text),
    [describeZeroed([{ name: order.items[0].name, stockBefore: 4 }]), describeUnmatched([order.items[1].name])],
  );
});

test("a failed cancel update rolls back the zeroed stock", async () => {
  const order = await itemOrder();
  const update = say(order, "🚫");
  failUpdate = new Error("database went away");
  const logs = captureErrorLogs(strapi);
  try {
    await assert.rejects(handle(update), { retryable: true });
  } finally {
    logs.restore();
  }
  const row = await orderRow(order);
  assert.equal(row.orderStatus, PROCESSING);
  assert.equal(row.stockReserved, true);
  assert.equal(row.cancelReason, null);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.deepEqual(await f.stock(order.at(2)), [2, 2, 2, 2]);
  assert.ok((await heldUntil(order.at(1))).every((until) => until === null));
  assertReply(messageOf(update).message_id, REPLIES.failed);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.equal(logs.logged.length, 1);
});

test("❌ cancels as a client refusal and 🔄 clears the reason", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "❌")), "changed");
  let row = await orderRow(order);
  assert.equal(row.orderStatus, CANCELLED);
  assert.equal(row.cancelReason, REASON.clientRefused);
  assert.deepEqual(await f.stock(order.at(2)), [5, 5, 5, 5]);

  assert.equal(await handle(say(order, "🔄")), "changed");
  row = await orderRow(order);
  assert.equal(row.orderStatus, PROCESSING);
  assert.equal(row.cancelReason, null);
  assert.deepEqual(await f.stock(order.at(2)), [2, 2, 2, 2]);
});

test("🚫 on a cancelled order only changes the reason", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "❌")), "changed");
  const before = await f.orderRow(order);
  client.calls.length = 0;
  orderUpdates.length = 0;
  const update = say(order, "🚫");
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, CANCELLED);
  assert.equal(row.cancelReason, REASON.supplierOut);
  assert.equal(row.statusChangedBy, "Олег");
  assert.equal(String(new Date(row.statusChangedAt).getTime()), String(new Date(before.status_changed_at).getTime()));
  for (const position of [1, 2, 3]) {
    assert.deepEqual(await f.stock(order.at(position)), [5, 5, 5, 5]);
    assert.ok((await heldUntil(order.at(position))).every((until) => until === null));
  }
  assert.equal((await commentRow(messageId)).statusSet, CANCELLED);
  assertThumbsUp(messageId);
  assert.equal(REPLIES.reasonOnly, "Причину скасування змінено. Залишки не змінювались.");
  assertReply(messageId, REPLIES.reasonOnly);
  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · немає у постачальника · Олег · 14.12 15:30`]);

  client.calls.length = 0;
  assert.equal(await handle(say(order, "🚫")), "same");
  assert.deepEqual(headerEdits(), []);
  assert.deepEqual(replies(), []);

  const back = say(order, "❌");
  assert.equal(await handle(back), "changed");
  assert.equal((await orderRow(order)).cancelReason, REASON.clientRefused);
  assertReply(messageOf(back).message_id, REPLIES.reasonOnly);
  for (const position of [1, 2, 3]) {
    assert.deepEqual(await f.stock(order.at(position)), [5, 5, 5, 5]);
  }
});

test("an item command on a cancelled order is refused", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "❌")), "changed");
  client.calls.length = 0;
  const before = await snapshotOf(order);
  orderUpdates.length = 0;
  const update = say(order, "➖ 1");
  assert.equal(await handle(update), "rejected");
  assertReply(messageOf(update).message_id, REPLIES.orderCancelled);
  await assertUntouched(order, before);
});

test("an item command on an order edited in the admin panel is refused", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "➖ 2 х1")), "items");
  const edited = (await f.storedItems(order)).map((item) => ({ ...item, quantity: item.quantity + 1 }));
  await f
    .orders()
    .where("id", order.id)
    .update({ order: JSON.stringify(edited) });
  client.calls.length = 0;
  const before = await snapshotOf(order);
  const update = say(order, "➖ 1");
  assert.equal(await handle(update), "rejected");
  assertReply(messageOf(update).message_id, REPLIES.itemsEdited);
  await assertUntouched(order, before);
});

test("an item command is refused when the order lines no longer match the post", async () => {
  const other = await f.createProduct({ name: `Handler replacement ${newId()}`, ruName: "Заміна", stock: 5 });
  const edits = {
    "line removed": (items) => [items[0], items[2]],
    "lines swapped": (items) => [items[1], items[0], items[2]],
    "line replaced": (items) => [
      items[0],
      { ...items[1], compositeId: other.compositeId, odId: other.odId, name: other.name },
      items[2],
    ],
  };
  for (const [label, edit] of Object.entries(edits)) {
    const order = await itemOrder();
    await f
      .orders()
      .where("id", order.id)
      .update({ order: JSON.stringify(edit(order.items)) });
    const before = await snapshotOf(order);
    const otherStock = await f.stock(other);
    for (const text of ["➖ 2", "🚫 2", "📦 20450000000001: 1"]) {
      client.calls.length = 0;
      const update = say(order, text);
      assert.equal(await handle(update), "rejected", `${label}: ${text}`);
      assertReply(messageOf(update).message_id, REPLIES.itemsEdited);
      await assertUntouched(order, before);
      assert.deepEqual(await f.stock(other), otherStock, `${label}: ${text}`);
    }
  }
});

test("an item command on an order with untouched lines is applied", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "➖ 2 х1")), "items");
  assert.equal(await handle(say(order, "🚫 3")), "items");
  assert.deepEqual(await f.stock(order.at(2)), [3, 3, 3, 3]);
  assert.ok((await f.stock(order.at(3))).every((count) => count === 0));
});

test("a restore without stock is refused with a shortage reply", async () => {
  const order = await itemOrder();
  assert.equal(await handle(say(order, "➖ 2")), "items");
  await f.setStock(order.at(2), 0);
  client.calls.length = 0;
  const update = say(order, "➕ 2");
  assert.equal(await handle(update), "failed");
  assertReply(messageOf(update).message_id, REPLIES.restoreShortage);
  assert.equal((await changesOf(order)).length, 1);
  assert.deepEqual(callsOf("setMessageReaction"), []);
});

test("an unexpected item change error is logged and answered once", async () => {
  const order = await itemOrder();
  const meta = strapi.db.metadata.get(ORDER_CHANGE_UID);
  const tableName = meta.tableName;
  const update = say(order, "➖ 2");
  const logs = captureErrorLogs(strapi);
  meta.tableName = "missing_order_changes";
  try {
    await assert.rejects(handle(update), { retryable: true });
    await assert.rejects(handle(update), { retryable: true });
  } finally {
    meta.tableName = tableName;
    logs.restore();
  }
  assertReply(messageOf(update).message_id, REPLIES.itemsFailed);
  assert.deepEqual(await f.stock(order.at(2)), [2, 2, 2, 2]);
  assert.equal(logs.logged.length, 2);
  assert.match(logs.logged[0].map(String).join(" "), new RegExp(`Order ${order.id} items were not changed`));
});

test("a line whose product is gone is named for a manual stock fix", async () => {
  const order = await itemOrder();
  await f.products().where("document_id", order.at(2).documentId).delete();
  const update = say(order, "🚫 2 1");
  assert.equal(await handle(update), "items");
  const [first, second] = order.items.map((item) => item.name);
  assertReply(
    messageOf(update).message_id,
    `Прибрано (🚫 немає у постачальника):\n1. ${first} × 1 (на сайті було 4)\n2. ${second} × 3\nНова сума: 240 грн\n` +
      `Залишок не змінено, поправ вручну: 2. ${second}`,
  );
  assert.ok((await f.stock(order.at(1))).every((count) => count === 0));
});

test("a failed post refresh after an item change is reported and the change stays", async () => {
  const order = await itemOrder();
  client.fail("editMessageText", new Error("Bad Request: message to edit not found"));
  const update = say(order, "➖ 2");
  const messageId = messageOf(update).message_id;
  const logs = captureErrorLogs(strapi);
  let outcome;
  try {
    outcome = await handle(update);
  } finally {
    logs.restore();
  }
  assert.equal(outcome, "items");
  assert.deepEqual(await f.stock(order.at(2)), [5, 5, 5, 5]);
  assert.equal((await changesOf(order)).length, 1);
  assertThumbsUp(messageId);
  const texts = replies().map((params) => params.text);
  assert.equal(texts.length, 2);
  assert.match(texts[0], /^Прибрано/);
  assert.equal(texts[1], REPLIES.postFailed);
  assert.match(logs.logged.map((args) => args.map(String).join(" ")).join("\n"), /message to edit not found/);
});

test("a status change whose post bodies cannot be patched says so", async () => {
  const order = await itemOrder([1, 2], `${HEAD}${BODY}`);
  await changeOrderItems(
    strapi,
    order.id,
    { kind: "remove", reason: REASON.clientRefused, lines: [{ position: 2, quantity: 1 }] },
    { authorName: "Олег", authorId: 501, commentMessageId: newId(), at: NOW },
  );
  await settle();
  client.calls.length = 0;
  const update = commentOn(order, "admin-comment");
  const logs = captureErrorLogs(strapi);
  let outcome;
  try {
    outcome = await handle(update);
  } finally {
    logs.restore();
  }
  assert.equal(outcome, "changed");
  assert.equal(await f.statusOf(order), DONE);
  assert.deepEqual(headerEdits(), [`✅ ${DONE} · Олег · 14.12 15:30`]);
  assert.equal(REPLIES.bodyFailed, "Статус змінено, але склад у пості не оновлено.");
  assertReply(messageOf(update).message_id, REPLIES.bodyFailed);
  assert.match(logs.logged.map((args) => args.map(String).join(" ")).join("\n"), /post bodies were not refreshed/);
});

const commitCancelWithoutTelegram = async (order, messageId, cancelReason) => {
  const saved = strapi.orderTelegramClient;
  strapi.orderTelegramClient = {
    call: async () => {
      throw new Error("the process died");
    },
  };
  const logs = captureErrorLogs(strapi);
  try {
    const { updateOrderStatus } = require("../src/api/order/utils/order-status");
    await updateOrderStatus(strapi, order, {
      orderStatus: CANCELLED,
      cancelReason,
      statusChangedBy: "Олег",
      statusChangedAt: new Date(NOW.getTime() + 1),
      statusCommentId: messageId,
    });
    await settle();
  } finally {
    logs.restore();
    strapi.orderTelegramClient = saved;
  }
  client.calls.length = 0;
  orderUpdates.length = 0;
};

test("a redelivered emptying command after a crash refreshes the post silently", async () => {
  const order = await itemOrder([1, 2]);
  const update = say(order, "➖ 1 2");
  const message = messageOf(update);
  await saveComment(strapi, order.id, describeMessage(message, GROUP_ID, CHANNEL_ID));
  await commitCancelWithoutTelegram(order, message.message_id, REASON.clientRefused);
  assert.equal((await commentRow(message.message_id)).statusSet, null);

  assert.equal(await handle(update), "rejected");

  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · клієнт відмовився · Олег · 14.12 15:30`]);
  assert.deepEqual(replies(), []);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.deepEqual(orderUpdates, []);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.equal((await changesOf(order)).length, 0);
});

test("a redelivered cancel comment after a crash refreshes the header", async () => {
  const order = await itemOrder();
  const update = say(order, "🚫");
  const message = messageOf(update);
  await saveComment(strapi, order.id, describeMessage(message, GROUP_ID, CHANNEL_ID));
  await commitCancelWithoutTelegram(order, message.message_id, REASON.supplierOut);

  assert.equal(await handle(update), "same");

  assert.deepEqual(headerEdits(), [`❌ ${CANCELLED} · немає у постачальника · Олег · 14.12 15:30`]);
  assertThumbsUp(message.message_id);
  assert.deepEqual(replies(), []);
  assert.deepEqual(orderUpdates, []);
  assert.equal((await commentRow(message.message_id)).statusSet, CANCELLED);
});

const linkTo = (product) => `https://hookahstore.com.ua/uk/coal/coconut/brand/${product.compositeId}`;

const catalogKey = async (t, product, odId, compositeId) => {
  const rows = () => f.products().where("document_id", product.documentId);
  t.after(async () => {
    await rows().update({ od_id: product.odId, composite_id: product.compositeId });
  });
  await rows().update({ od_id: odId, composite_id: compositeId });
};

test("numeric article lists reserve canonical products once and keep prices on positional restore", async (t) => {
  const { tobacco } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [tobacco.documentId] });
  const order = await itemOrder([1], null, { promocode: promo.name });
  const first = await f.catalog.bamboo();
  const second = await f.catalog.coal(3);
  const third = await f.catalog.ukOnly();
  const draft = await f.createProduct({ name: "Unpublished variant", publish: false });
  await catalogKey(t, first, 67001, "67001-bamboo");
  await catalogKey(t, second, 67002, "67002-coal");
  await catalogKey(t, third, 67003, "67003");
  await catalogKey(t, draft, 67001, "67001-draft");
  const canonical = (await f.rowsOf(first.documentId)).find((row) => row.locale === "uk" && row.published_at);
  const update = say(order, "🛒 67001 ✖️ 2, 67002, 67003");
  assert.equal(await handle(update), "items");
  const added = (await f.storedItems(order)).slice(1);
  assert.deepEqual(added.map(({ position, compositeId, odId, name, quantity, price, discount }) =>
    [position, compositeId, odId, name, quantity, price, discount]), [
    [2, "67001-bamboo", 67001, "Bamboo", 2, 300, 20],
    [3, "67002-coal", 67002, "Coal", 1, 100, 0],
    [4, "67003", 67003, "Uk only", 1, 100, 0],
  ]);
  assert.equal(added[0].id, canonical.id);
  assert.deepEqual((await orderRow(order)).originalItems.slice(1), added.map((item) => ({ ...item, added: true })));
  assert.match(replies()[0].text, /780 грн/);
  assert.match(postEdits()[0].text, /2️⃣ .*Bamboo.*➕/);
  assert.equal(await handle(update), "duplicate");
  assert.deepEqual((await changesOf(order)).map((row) =>
    [row.position, row.action, row.compositeId, row.quantity, Number(row.price), row.discount, row.stockEffect]), [
    [2, "added", "67001-bamboo", 2, 300, 20, "reserved"],
    [3, "added", "67002-coal", 1, 100, 0, "reserved"],
    [4, "added", "67003", 1, 100, 0, "reserved"],
  ]);
  assert.deepEqual(await f.stock(first), [3, 3, 3, 3]);
  assert.deepEqual(await f.stock(second), [2, 2, 2, 2]);
  assert.deepEqual(await f.stock(third), [3, 3]);
  assert.deepEqual(await f.stock(draft), [2]);
  assert.equal(await handle(say(order, "➖ 2")), "items");
  assert.deepEqual(await f.stock(first), [5, 5, 5, 5]);
  await f.products().where("document_id", first.documentId).update({ price: 400 });
  assert.equal(await handle(say(order, "➕ 2")), "items");
  assert.deepEqual((await f.storedItems(order)).slice(1), added);
  assert.deepEqual(await f.stock(first), [3, 3, 3, 3]);
});

test("numeric article refusals preserve the complete order, journal and stock on replay", async () => {
  const order = await itemOrder([1, 1]);
  const draft = await f.createProduct({ name: "Draft article", publish: false });
  const first = order.at(1).odId;
  const second = order.at(2).odId;
  const refused = async (update, outcome, expected) => {
    const before = await snapshotOf(order);
    client.calls.length = 0;
    assert.equal(await handle(update), outcome);
    await handle(update);
    await assertUntouched(order, before);
    assert.equal(replies().length, 1);
    assert.match(replies()[0].text, expected);
  };
  await refused(say(order, `🛒 ${first}`, "member-comment"), "denied", /адміни/);
  await refused(say(order, `🛒 ${first}, ${second} ✖️`), "rejected", /🛒.*артикул/);
  await refused(say(order, `🛒 ${first}, 2147483647`), "rejected", /артикул.*2147483647/);
  await refused(say(order, `🛒 ${first}, ${draft.odId}`), "rejected", /не опубліковано/);
  assert.deepEqual(await f.stock(draft), [2]);
  await refused(say(order, `🛒 ${first}, ${second} ✖️ 5`), "failed", /бракує товару/);
  await f.setStock(order.at(2), 0);
  const empty = say(order, `🛒 ${first}, ${second}`);
  await refused(empty, "failed", /бракує товару/);
  await f.setStock(order.at(2), 4);
  const replenished = await snapshotOf(order);
  await handle(empty);
  await assertUntouched(order, replenished);
  await f.orders().where("id", order.id).update({ order: JSON.stringify(order.items.slice(1)) });
  await refused(say(order, `🛒 ${first}`), "rejected", /міняли в адмінці/);
});

const checkMaskedArticleRetry = async (t, articles, text, correction) => {
  const order = await itemOrder([1]);
  const products = [];
  for (const id of articles) products.push(await f.createProduct({ name: `Coal ${id}`, stock: 4 }));
  for (const [index, id] of articles.entries()) await catalogKey(t, products[index], id, `${id}-coal`);
  const before = await snapshotOf(order);
  const denied = say(order, text, "member-comment");
  assert.equal(await handle(denied), "denied");
  assertReply(messageOf(denied).message_id, REPLIES.notAdmin);
  client.calls.length = 0;
  const update = say(order, text);
  assert.equal(await handle(update), "rejected");
  assert.equal(await handle(update), "duplicate");
  await assertUntouched(order, before);
  for (const product of products) assert.deepEqual(await f.stock(product), [4, 4]);
  const saved = await commentRow(messageOf(update).message_id);
  assert.equal(saved.text, "[tracking]");
  assert.equal(saved.commandState.outcome, "rejected");
  assert.equal(replies().length, 1);
  const hint = replies()[0].text;
  assert.match(hint, /не додано/i);
  assert.match(hint.split("🛒")[0], /✖️/u);
  const example = hint.split("\n").at(-1);
  assert.match(example, /^Наприклад, 🛒 67001 ✖️ 1, 67002 ✖️ 1$/u);
  assert.doesNotMatch(hint, /313|650|2055|2303|1072|1180|2260|🚫|➕|➖|📦|❌/u);
  assert.equal(await handle(say(order, example)), "note");
  await assertUntouched(order, before);

  const corrected = say(order, correction);
  assert.equal(await handle(corrected), "items");
  assert.equal(await handle(corrected), "duplicate");
  const added = (await f.storedItems(order)).slice(1);
  assert.deepEqual(added.map(({ odId, quantity }) => [odId, quantity]), articles.map((id) => [id, 1]));
  assert.equal((await changesOf(order)).length, articles.length);
  for (const product of products) assert.deepEqual(await f.stock(product), [3, 3]);
};

test("masked numeric article lists get one quantity example and can be resubmitted explicitly", async (t) => {
  await checkMaskedArticleRetry(t, [313, 650, 2055, 2303], "🛒 313, 650, 2055, 2303",
    "🛒 313 ✖️ 1, 650 ✖️ 1, 2055 ✖️ 1, 2303 ✖️ 1");
});

test("masked numeric article lists with asterisks explain which multiplier to use", async (t) => {
  await checkMaskedArticleRetry(t, [1072, 1180, 2260], "🛒 1072*1, 1180*1, 2260*1",
    "🛒 1072 ✖️ 1, 1180 ✖️ 1, 2260 ✖️ 1");
});

test("numeric article ambiguity includes bare numeric keys and identical keys on different documents", async (t) => {
  const order = await itemOrder([1, 1]);
  const first = order.at(1);
  const other = await f.catalog.ukOnly();
  for (const [odId, key] of [
    [first.odId, String(first.odId)], [first.odId, first.compositeId], [other.odId, first.compositeId],
  ]) {
    await catalogKey(t, other, odId, key);
    const before = await snapshotOf(order);
    const commands = [`🛒 ${order.at(2).odId}, ${first.odId}`];
    if (key === first.compositeId) commands.push(`➕ ${linkTo(first)}`);
    for (const text of commands) {
      client.calls.length = 0;
      const update = say(order, text);
      assert.equal(await handle(update), "rejected");
      assert.equal(await handle(update), "duplicate");
      assert.equal(replies().length, 1);
      const hint = replies()[0].text;
      if (key === first.compositeId) {
        assert.match(hint, /адмінці|дубл/i);
        assert.doesNotMatch(hint, /➕|повне посилання/iu);
      } else {
        assert.match(hint, /артикул.*➕.*посилання/i);
      }
      await assertUntouched(order, before);
      assert.deepEqual(await f.stock(other), [4, 4]);
    }
  }
  await catalogKey(t, other, first.odId, String(first.odId));
  assert.equal(await handle(say(order, `➕ ${linkTo(first)}`)), "items");
  assert.deepEqual(await f.stock(first), [3, 3, 3, 3]);
  assert.deepEqual(await f.stock(other), [4, 4]);
});

test("only an exact published product link can add a legacy product without an article", async (t) => {
  const order = await itemOrder([1]);
  const legacy = await f.createProduct({ name: "Legacy", ruName: "Alternate", price: 62, stock: 4 });
  const draft = await f.createProduct({ name: "Draft", publish: false });
  const link = `➕ ${linkTo(legacy)}`;
  const before = await snapshotOf(order);
  const refuse = async (text) => {
    const update = say(order, text);
    assert.equal(await handle(update), "rejected", text);
    assert.equal(await handle(update), "duplicate");
    await assertUntouched(order, before);
    assert.deepEqual(await f.stock(legacy), [4, 4, 4, 4]);
    assert.deepEqual(await f.stock(draft), [2]);
  };
  await catalogKey(t, legacy, 2147483640, legacy.compositeId);
  await refuse(link);
  await f.products().where({ document_id: legacy.documentId, locale: "uk" }).update({ od_id: null });
  await refuse(link);
  await catalogKey(t, legacy, null, legacy.compositeId);
  await catalogKey(t, draft, null, draft.compositeId);
  await refuse(`🛒 ${legacy.odId}`);
  await refuse(link + "-other");
  await refuse(`➕ ${linkTo(draft)}`);
  await catalogKey(t, draft, null, legacy.compositeId);
  await refuse(link);
  await catalogKey(t, draft, null, draft.compositeId);

  const update = say(order, link + " ✖️ 2");
  assert.equal(await handle(update), "items");
  assert.equal(await handle(update), "duplicate");
  const [, added] = await f.storedItems(order);
  assert.deepEqual([added.compositeId, added.odId, added.name, added.price, added.quantity],
    [legacy.compositeId, null, "Legacy", 62, 2]);
  assert.deepEqual(await f.stock(legacy), [2, 2, 2, 2]);
  assert.deepEqual((await changesOf(order)).map(({ compositeId, odId, stockEffect }) =>
    [compositeId, odId, stockEffect]), [[legacy.compositeId, null, "reserved"]]);
});

test("an admin can add a product by URL and a later position command can remove it", async () => {
  const order = await itemOrder([1, 2]);
  const product = order.at(1);
  const update = say(order, `➕ ${linkTo(product)} ✖️ 2`);
  assert.equal(await handle(update), "items");
  assertReply(messageOf(update).message_id, `Додано:\n3. ${product.name} × 2 — 200 грн\nНова сума: 520 грн`);
  assert.equal(callsOf("setMessageReaction").length, 1);
  assert.match(postEdits()[0].text, /3️⃣ .*➕ додано/);
  assert.match(postEdits()[0].text, /520 грн \(було 320\)/);

  client.calls.length = 0;
  assert.equal(await handle(update), "duplicate");
  assert.equal((await changesOf(order)).length, 1);
  assert.deepEqual(postEdits(), []);
  assert.equal(await handle(say(order, "➖ 3")), "items");
  assert.match(postEdits()[0].text, /3️⃣ <s>.*<\/s>.*➕ додано/);
  assert.match(postEdits()[0].text, /320 грн\n/);
  assert.equal(await handle(say(order, "➕ 3")), "items");
  assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
});

test("adding products uses the admin guard and replies to missing products and shortages", async () => {
  const order = await itemOrder([1, 1]);
  const before = await snapshotOf(order);
  const denied = say(order, `➕ ${linkTo(order.at(1))}`, "member-comment");
  assert.equal(await handle(denied), "denied");
  assertReply(messageOf(denied).message_id, REPLIES.notAdmin);
  client.calls.length = 0;

  const missing = say(order, `➕ ${linkTo(order.at(1))} ${linkTo({ compositeId: "999999-unknown" })}`);
  assert.equal(await handle(missing), "rejected");
  assertReply(messageOf(missing).message_id, "Нічого не змінено: не знайдено товар за посиланням (999999-unknown).");
  client.calls.length = 0;

  const short = say(order, `➕ ${linkTo(order.at(1))} x5`);
  assert.equal(await handle(short), "failed");
  assertReply(messageOf(short).message_id, REPLIES.addShortage);
  await assertUntouched(order, before);
});

test("an addition is refused when the original order no longer matches the post", async () => {
  const order = await itemOrder([1, 1]);
  await f.orders().where("id", order.id).update({ order: JSON.stringify(order.items.slice(1)) });
  const before = await snapshotOf(order);
  const update = say(order, `➕ ${linkTo(order.at(1))}`);
  assert.equal(await handle(update), "rejected");
  assertReply(messageOf(update).message_id, REPLIES.itemsEdited);
  await assertUntouched(order, before);
});

test("product URLs with a wrong route, foreign host, or glued quantity move no stock", async () => {
  const order = await itemOrder([1, 1]);
  const product = order.at(1);
  const before = await snapshotOf(order);
  for (const url of [
    `https://hookahstore.com.ua/uk/blog/${product.odId}-guide`,
    `${linkTo(product)},https://example.org/uk/coal/coconut/brand/${product.compositeId}`,
    `${linkTo(product)}×2`, `${linkTo(product)}✖️2`, `${linkTo(product)}✖2`, `${linkTo(product)} ✖️ 2?`,
  ]) {
    const update = say(order, `➕ ${url}`);
    assert.equal(await handle(update), "rejected");
    assertReply(messageOf(update).message_id, REPLIES.noPositions);
    await assertUntouched(order, before);
    client.calls.length = 0;
  }
});

test("an attached quantity in a link fragment cannot silently add one unit", async () => {
  const order = await itemOrder([1, 1]);
  const before = await snapshotOf(order);
  const links = linkTo(order.at(1)) + "?utm_content=300x250, " + linkTo(order.at(2)) + "#detailsx2";
  assert.equal(await handle(say(order, "➕ " + links)), "rejected");
  await assertUntouched(order, before);
  assert.equal(await handle(say(order, "➕ " + links + " x2")), "items");
  assert.deepEqual((await f.storedItems(order)).slice(2).map((item) => item.quantity), [1, 2]);
});

test("an addition accepts exact product slugs that end in a Latin x and digits", async () => {
  const order = await itemOrder([1]);
  const hookah = await f.createProduct({ name: "Yahya hookah", category: null });
  const seal = await f.createProduct({ name: "Yahya seal", category: null });
  const hookahId = "595-kalyan-yahya-x225";
  const sealId = "1024-silikonove-kilcze-ushhilnyuvach-yahya-0-2x5";
  await f.products().where("document_id", hookah.documentId).update({ composite_id: hookahId, od_id: 595 });
  await f.products().where("document_id", seal.documentId).update({ composite_id: sealId, od_id: 1024 });
  const update = say(order,
    `➕ https://hookahstore.com.ua/uk/hookah/yahya/${hookahId} ` +
    `https://hookahstore.com.ua/uk/accessory/seals/yahya/${sealId}`);

  assert.equal(await handle(update), "items");
  const added = (await f.storedItems(order)).slice(1);
  assert.deepEqual(added.map(({ compositeId, quantity }) => [compositeId, quantity]), [[hookahId, 1], [sealId, 1]]);
  assert.deepEqual(await f.stock(hookah), [1, 1]);
  assert.deepEqual(await f.stock(seal), [1, 1]);
});

test("an unmatched product slug with a glued quantity or dangling multiplier cannot fall back to odId", async () => {
  const order = await itemOrder([1]);
  const lotus = await f.createProduct({ name: "Lotus", category: null });
  await f.products().where("document_id", lotus.documentId).update({ composite_id: "313-lotus", od_id: 313 });
  const before = await snapshotOf(order);
  for (const suffix of ["x2", "x", "Х"]) {
    const id = `313-lotus${suffix}`;
    const update = say(order, `➕ https://hookahstore.com.ua/uk/accessory/kalaudi/kaloud/${id}`);
    assert.equal(await handle(update), "rejected", id);
    assertReply(messageOf(update).message_id, `Нічого не змінено: не знайдено товар за посиланням (${id}).`);
    await assertUntouched(order, before);
    client.calls.length = 0;
  }
  assert.deepEqual(await f.stock(lotus), [2, 2]);
});

const quantitiesWithUnits = ["x2-шт", "x2_шт", "x2-pcs", "X2-шт"];

test("a malformed attached quantity rejects every link unless the complete slug is published", async (t) => {
  const order = await itemOrder([1]);
  const product = await f.catalog.coal(5);
  const before = await snapshotOf(order);
  for (const suffix of ["x2.5", "X-2", "x2шт", "x_2", "x2-5", ...quantitiesWithUnits, "X2.5-PCS"]) {
    const url = linkTo(product) + suffix;
    const update = say(order, `➕ ${linkTo(order.at(1))} ${url}`);
    assert.equal(await handle(update), "rejected", suffix);
    assert.equal(await handle(update), "duplicate");
    await assertUntouched(order, before);
    assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
    client.calls.length = 0;
  }
  const exact = product.compositeId + "x2.5";
  await catalogKey(t, product, product.odId, exact);
  assert.equal(await handle(say(order, `➕ ${linkTo({ compositeId: exact })} ✖️ 2`)), "items");
  const [, added] = await f.storedItems(order);
  assert.deepEqual([added.compositeId, added.quantity], [exact, 2]);
  assert.deepEqual(await f.stock(product), [3, 3, 3, 3]);
});

test("stale links cannot lose a quantity with a unit but a weight after a word can still match", async () => {
  const order = await itemOrder([1]);
  const product = await f.catalog.coal(5);
  const stale = linkTo({ compositeId: product.odId + "-old" });
  const before = await snapshotOf(order);
  for (const suffix of quantitiesWithUnits) {
    const update = say(order, `➕ ${stale}${suffix}`);
    assert.equal(await handle(update), "rejected", suffix);
    assert.equal(await handle(update), "duplicate");
    await assertUntouched(order, before);
    client.calls.length = 0;
  }
  assert.equal(await handle(say(order, `➕ ${linkTo(order.at(1))}\n${stale}x2-pcs`)), "note");
  await assertUntouched(order, before);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  const weight = linkTo({ compositeId: product.odId + "-mix-50-g" });
  assert.equal(await handle(say(order, `➕ ${weight}`)), "items");
  const [, added] = await f.storedItems(order);
  assert.deepEqual([added.compositeId, added.quantity], [product.compositeId, 1]);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
});

test("exact published slugs with quantity units use only the separately specified quantity", async (t) => {
  const order = await itemOrder([1]);
  const ids = [];
  for (const suffix of quantitiesWithUnits) {
    const product = await f.catalog.coal(5);
    const compositeId = product.odId + "-coal-" + suffix;
    await catalogKey(t, product, product.odId, compositeId);
    ids.push(compositeId);
  }
  const update = say(order, "➕ " + ids.map((compositeId) => linkTo({ compositeId })).join(", ") + " ✖️ 3");
  assert.equal(await handle(update), "items");
  assert.equal(await handle(update), "duplicate");
  const added = (await f.storedItems(order)).slice(1);
  assert.deepEqual(added.map((item) => item.compositeId), ids);
  assert.deepEqual(added.map((item) => item.quantity), [1, 1, 1, 3]);
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(await f.stock(id), index === 3 ? [2, 2, 2, 2] : [4, 4, 4, 4]);
  }
});

test("ambiguous and unpublished product URLs produce distinct replies without moving stock", async () => {
  const order = await itemOrder([1, 1]);
  const product = order.at(1);
  const duplicate = await f.createProduct({ name: "Duplicate coal" });
  const draft = await f.createProduct({ name: "Draft coal", publish: false });
  await f.products().whereIn("document_id", [duplicate.documentId, draft.documentId]).update({ od_id: product.odId });
  const before = await snapshotOf(order);
  const ambiguous = `${product.odId}-old-slug`;
  for (const [compositeId, reply] of [
    [ambiguous, `посилання вказує на кілька товарів (${ambiguous}), дай повне посилання на товар`],
    [draft.compositeId, `товар не опубліковано (${draft.compositeId})`],
  ]) {
    const update = say(order, `➕ ${linkTo(order.at(2))} ${linkTo({ compositeId })}`);
    assert.equal(await handle(update), "rejected");
    assertReply(messageOf(update).message_id, `Нічого не змінено: ${reply}.`);
    await assertUntouched(order, before);
    client.calls.length = 0;
  }
});

test("an addition after the promo was deleted uses the product price and explains the missing promo", async () => {
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [coal.documentId] });
  const order = await itemOrder([1, 1], null, { promocode: promo.name });
  await strapi.documents("api::promocode.promocode").delete({ documentId: promo.documentId });
  const product = order.at(1);
  const update = say(order, `➕ ${linkTo(product)}`);
  assert.equal(await handle(update), "items");
  assertReply(messageOf(update).message_id,
    `Додано:\n3. ${product.name} × 1 — 100 грн\nНова сума: 268 грн\n` +
    `Промокод ${promo.name} не знайдено, знижку промокоду не застосовано.`);
  assert.equal((await f.storedItems(order))[2].discount, 0);
});

test("an addition detects a price changed in admin before the first item command", async () => {
  const order = await itemOrder([1, 1]);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const items = await f.storedItems(order);
  items[1].price += 50;
  await f.updateOrder(order, { order: items });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  await settle();
  client.calls.length = 0;
  orderUpdates.length = 0;
  const before = await snapshotOf(order);
  const update = say(order, `➕ ${linkTo(order.at(1))}`);
  assert.equal(await handle(update), "rejected");
  assertReply(messageOf(update).message_id, REPLIES.itemsEdited);
  await assertUntouched(order, before);
});

test("a long product rejection is sent as bounded replies to the same comment", async () => {
  const order = await itemOrder([1]);
  const { odId } = order.at(1);
  const duplicate = await f.createProduct({ name: "Second coal" });
  await f.products().where("document_id", duplicate.documentId).update({ od_id: odId });
  const before = await snapshotOf(order);
  const absent = Array.from({ length: 19 }, (_, index) => `${900000 + index}-${"x".repeat(193)}`);
  const ambiguous = (odId + "-").padEnd(200, "z");
  const update = say(order, `➕ ${[...absent, ambiguous].map((compositeId) => linkTo({ compositeId })).join(" ")}`);
  assert.equal(await handle(update), "rejected");
  assert.equal(replies().length, 2);
  assert.ok(replies().every(({ text, reply_parameters }) =>
    text.length <= 4096 && reply_parameters.message_id === messageOf(update).message_id));
  assert.equal(replies().map(({ text }) => text).join(""),
    `Нічого не змінено: не знайдено товар за посиланням (${absent.join(", ")}); ` +
    `посилання вказує на кілька товарів (${ambiguous}), дай повне посилання на товар.`);
  await assertUntouched(order, before);
});

for (const { name, edit, viaDone, lookupFails } of [
  { name: "reopening preserves unchanged parcel positions and cash" },
  { name: "reopening clears swapped parcel positions and cash", edit: "swap" },
  { name: "reopening clears positions and cash after a bot removal and a manual replacement", edit: "replace" },
  { name: "leaving cancellation for completion clears swapped positions before reopening", edit: "swap", viaDone: true },
  { name: "reopening clears positions without blocking the order when the post query fails in SQL", lookupFails: true },
]) {
  test(name, async (t) => {
    const previous = strapi.config.get("order-tracking");
    t.after(() => strapi.config.set("order-tracking", previous));
    strapi.config.set("order-tracking", { mode: "live", verified: true, apiKey: "test" });
    const order = await itemOrder([1, 1]);
    if (edit === "replace") assert.equal(await handle(say(order, "➖ 2")), "items");
    const ttn = String(20450000000000 + order.id);
    assert.equal(await handle(say(order, `📦 1/2 ${ttn}: 1`)), "tracking");
    const recipient = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
    const key = recipientKey(recipient);
    await f.db(SHIPMENTS).where({ order_id: order.id }).update({ collected_for: key });
    await f.products().where("od_id", order.items[0].odId).update({ purchase_price: 50 });
    const fake = createFakeSheet();
    const cash = async () => {
      await syncOrderToSheet(strapi, fake.client, order.id);
      return fake.cell("Доходи", "W2") ?? "";
    };
    assert.equal(await cash(), 50);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    if (edit === "swap") await f.updateOrder(order, { order: [...order.items].reverse() });
    if (edit === "replace") {
      await f.updateOrder(order, { order: [{ ...order.items[1], position: 1, quantity: 3 }] });
    }
    if (viaDone) {
      await f.updateOrder(order, { orderStatus: DONE });
      assert.equal((await readTracking(f.db, order.id)).shipments[0].positions, null);
    }
    const warnings = [];
    if (lookupFails) {
      await settle();
      t.mock.method(strapi.log, "warn", (...args) => warnings.push(args));
      const unsubscribe = strapi.db.lifecycles.subscribe({
        models: [ORDER_POST_UID],
        beforeFindMany({ params }) {
          unsubscribe();
          params.select = ["missing_post_column"];
        },
      });
    }
    await f.updateOrder(order, { orderStatus: PROCESSING });
    await settle();
    assert.equal(await f.statusOf(order), PROCESSING);
    if (lookupFails) {
      const code = app.dialect === "postgres" ? "42703" : "SQLITE_ERROR";
      const postWarnings = warnings.filter(([message]) => String(message).startsWith("Post lookup failed"));
      assert.deepEqual(postWarnings, [[`Post lookup failed, clearing parcel positions (${code})`]]);
    }
    const [shipment] = (await readTracking(f.db, order.id)).shipments;
    assert.equal(shipment.ttn, ttn);
    assert.equal(shipment.collectedFor, key);
    assert.deepEqual(shipment.positions, edit || lookupFails ? null : [1]);
    assert.equal(await cash(), edit || lookupFails ? "" : 50);
  });
}

const paymentOf = async (order) => {
  const { paid, refund, refundAmount } = await orderRow(order);
  return { paid: Boolean(paid), refund, refundAmount };
};
const UNMARKED = { paid: false, refund: null, refundAmount: null };
const PAID = { ...UNMARKED, paid: true };

test("💳 marks the order paid and leaves its status, stock and items alone", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({ updated_at: new Date("2026-01-01T00:00:00Z") });
  const before = await f.orderRow(order);
  const stock = await f.stock(order.coal);
  const comment = say(order, "💳");

  assert.equal(await handle(comment), "payment");

  assert.deepEqual(await paymentOf(order), PAID);
  const row = await f.orderRow(order);
  for (const column of ["status", "status_changed_at", "status_comment_id", "stock_reserved"]) {
    assert.deepEqual(row[column], before[column], column);
  }
  assert.ok(new Date(row.updated_at) > new Date(before.updated_at));
  assert.deepEqual(await f.stock(order.coal), stock);
  assert.equal((await commentRow(messageOf(comment).message_id)).statusSet, "Оплачено");
  assertThumbsUp(messageOf(comment).message_id);
  assert.deepEqual(headerEdits(), [`🔄 ${PROCESSING} · 💳 оплачено`]);
  assert.deepEqual(replies(), []);
});

test("💸 refunds a completed order in full or in part, the last amount wins", async () => {
  const order = await postedOrder();
  const { amountWithDiscount: total } = (await loadOrderView(strapi, order.id)).totals;
  await handle(say(order, "✅"));
  client.calls.length = 0;

  assert.equal(await handle(say(order, "💸 10")), "payment");
  assert.deepEqual(await paymentOf(order), { paid: false, refund: "partial", refundAmount: 10 });
  assert.equal(replies()[0].text, PAYMENT_REPLIES.partial(10, total));

  assert.equal(await handle(say(order, "💸 5 грн")), "payment");
  assert.equal((await paymentOf(order)).refundAmount, 5);

  assert.equal(await handle(say(order, `💸 ${total}`)), "payment");
  assert.deepEqual(await paymentOf(order), { paid: false, refund: "full", refundAmount: null });
  assert.equal(replies().at(-1).text, PAYMENT_REPLIES.full(total));

  assert.equal(await handle(say(order, "💸 ні")), "payment");
  assert.deepEqual(await paymentOf(order), UNMARKED);
  assert.equal(await f.statusOf(order), DONE);
});

test("standalone controls undo a refund or clear both payment marks", async () => {
  const order = await postedOrder();
  await handle(say(order, "💳"));
  await handle(say(order, "💸"));
  assert.deepEqual(await paymentOf(order), { ...PAID, refund: "full" });
  await handle(say(order, "💸↩️"));
  assert.deepEqual(await paymentOf(order), PAID);
  await handle(say(order, "💸 10"));
  await handle(say(order, "💳"));
  assert.deepEqual(await paymentOf(order), PAID);
  await handle(say(order, "💸 10"));
  await handle(say(order, "💳↩️"));
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("a payment command that makes no sense is explained and changes nothing", async () => {
  const order = await postedOrder();
  const { amountWithDiscount: total } = (await loadOrderView(strapi, order.id)).totals;
  const refused = async (text, answer) => {
    client.calls.length = 0;
    const before = await paymentOf(order);
    assert.equal(await handle(say(order, text)), "rejected", text);
    assert.deepEqual(replies().map((call) => call.text), [answer], text);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    assert.deepEqual(await paymentOf(order), before);
  };
  await refused("💸 10", PAYMENT_REPLIES.notPaid);
  await refused("💳 10", PAYMENT_REPLIES.invalidPaid);
  await refused("💸 2.50 грн", PAYMENT_REPLIES.invalidRefund);
  await refused("💸 0", PAYMENT_REPLIES.invalidRefund);
  await handle(say(order, "💳"));
  await refused(`💸 ${total + 1}`, PAYMENT_REPLIES.tooMuch(total));
  await handle(say(order, "❌"));
  await refused("💸 10", PAYMENT_REPLIES.cancelled);
});

test("cancelling a paid order reminds to return the money", async () => {
  const order = await postedOrder();
  await handle(say(order, "💳"));
  client.calls.length = 0;
  assert.equal(await handle(say(order, "❌")), "changed");
  assert.deepEqual(replies().map((call) => call.text), [PAYMENT_REPLIES.returnMoney]);
  assert.equal(await handle(say(order, "💸")), "payment");
  assert.equal(await f.statusOf(order), CANCELLED);

  await handle(say(order, "🔄"));
  client.calls.length = 0;
  await handle(say(order, "❌"));
  assert.deepEqual(replies(), []);
});

test("a payment command needs an admin, ignores edits and is applied once", async () => {
  const order = await postedOrder();
  const denied = say(order, "💳", "member-comment");
  assert.equal(await handle(denied), "denied");
  assertReply(messageOf(denied).message_id, PAYMENT_REPLIES.notAdmin);
  const note = say(order, "дзвонив");
  await handle(note);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(note).message_id, message_thread_id: order.thread, text: "💳",
  });
  assert.equal(await handle(edit), "note");
  assert.deepEqual(await paymentOf(order), UNMARKED);

  const paid = say(order, "💳");
  assert.equal(await handle(paid), "payment");
  await handle(say(order, "💳 ні"));
  assert.equal(await handle(paid), "duplicate");
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("a full refund can be corrected to a part, and a rejected command stays rejected", async () => {
  const order = await postedOrder();
  const early = say(order, "💸 10");
  assert.equal(await handle(early), "rejected");
  await handle(say(order, "💸"));
  assert.equal(await handle(early), "duplicate");
  await handle(say(order, "💸 5"));
  assert.deepEqual(await paymentOf(order), { paid: false, refund: "partial", refundAmount: 5 });
  await handle(say(order, "💸 ні"));
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("an order form saved after a payment command cannot undo it", async () => {
  const order = await postedOrder();
  await handle(say(order, "💳"));
  await f.updateOrder(order, { name: "Saved form", paid: false, refund: "full", refundAmount: 7 });
  assert.deepEqual(await paymentOf(order), PAID);
});

test("a partial refund after removed items warns that the total is already lower", async () => {
  const order = await itemOrder();
  await handle(say(order, "✅"));
  await handle(say(order, "➖ 1 х1"));
  client.calls.length = 0;
  assert.equal(await handle(say(order, "💸 1")), "payment");
  assert.ok(replies()[0].text.endsWith(PAYMENT_REPLIES.itemsChanged));
});

test("a note edited into a payment command is not run by a redelivery of the original", async () => {
  const order = await postedOrder();
  for (const text of ["💳", "💸"]) {
    const note = say(order, "дзвонив");
    await handle(note);
    const edit = withMessage("comment-edit", {
      message_id: messageOf(note).message_id, message_thread_id: order.thread, text,
    });
    await handle(edit);
    assert.equal(await handle(note), "note");
    assert.deepEqual(await paymentOf(order), UNMARKED);
  }
});

const withRole = async (role, work) => {
  const call = client.call;
  client.call = async (method, ...rest) => {
    const answer = await call.call(client, method, ...rest);
    return method === "getChatMember" ? { ...answer, status: role } : answer;
  };
  try {
    return await work();
  } finally {
    client.call = call;
  }
};

test("a payment command is judged once by the rights its author has at that moment", async () => {
  const order = await postedOrder();
  const update = say(order, "💳");
  assert.equal(await withRole("member", () => handle(update)), "denied");
  assert.equal(await handle(update), "duplicate");
  assert.deepEqual(await paymentOf(order), UNMARKED);

  const paid = say(order, "💳");
  assert.equal(await handle(paid), "payment");
  assert.equal(await withRole("member", () => handle(paid)), "duplicate");
  const demoted = say(order, "💳 ні");
  assert.equal(await withRole("member", () => handle(demoted)), "denied");
  assert.deepEqual(await paymentOf(order), PAID);
});

test("a successful payment check clears an old denial without authorizing the next order action", async () => {
  const order = await postedOrder();
  const cancel = say(order, "❌");
  assert.equal(await withRole("member", () => handle(cancel)), "denied");
  assert.equal(await handle(say(order, "👌")), "denied");
  assert.equal(callsOf("getChatMember").length, 1);

  assert.equal(await handle(say(order, "💳")), "payment");
  assert.equal(await handle(say(order, "👌")), "changed");
  assert.equal(callsOf("getChatMember").length, 3);
  assert.equal(await handle(cancel, makeHandler()), "denied");
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await paymentOf(order), PAID);
  assert.equal(callsOf("getChatMember").length, 3);
});

test("a payment comment edited into another command changes nothing on a redelivery", async () => {
  const order = await itemOrder();
  const update = say(order, "💳");
  client.fail("getChatMember", new Error("Telegram is unreachable"));
  await assert.rejects(handler.handle(update), /unreachable/);
  client.fail("getChatMember", null);
  const before = await snapshotOf(order);
  const correction = withMessage("comment-edit", {
    message_id: messageOf(update).message_id, message_thread_id: order.thread, text: "➖ 1",
  });
  await handle(correction);
  assert.equal(await handle(update), "note");
  await handle(correction, makeHandler());
  assert.equal(await handle(update, makeHandler()), "note");
  await assertUntouched(order, before);
  assert.deepEqual(await paymentOf(order), UNMARKED);
  assert.equal(replies().length, 1);
  assertReply(messageOf(update).message_id, PAYMENT_REPLIES.edited);
});

const failingReads = async (uid, fails, work) => {
  const query = strapi.db.query;
  strapi.db.query = (target) => {
    const real = query.call(strapi.db, target);
    if (target !== uid) return real;
    return new Proxy(real, {
      get: (object, key) => key === "findOne"
        ? async (params) => {
            if (fails(params)) throw new Error("the database is unreachable");
            return object.findOne(params);
          }
        : typeof object[key] === "function" ? object[key].bind(object) : object[key],
    });
  };
  try {
    return await work();
  } finally {
    strapi.db.query = query;
  }
};

const pauseAdminEdit = async (t, order, chat) => {
  const child = fork(new URL("./support/delayed-order-edit.mjs", import.meta.url), [order.documentId], { execArgv: [] });
  const exit = once(child, "exit");
  t.after(() => { if (child.connected) child.kill(); });
  child.on("message", ({ text }) => { if (text) chat.push(text); });
  const [message] = await Promise.race([once(child, "message"), exit]);
  assert.equal(message?.paused, true);
  assert.equal(await f.statusOf(order), CONFIRMED);
  return { child, exit };
};

test("a killed editor leaves a committed projection for another process", {
  skip: !process.env.STRAPI_TEST_PG_URL, timeout: 30000,
}, async (t) => {
  const order = await postedOrder();
  const { child, exit } = await pauseAdminEdit(t, order, []);
  child.kill("SIGKILL");
  assert.equal((await exit)[1], "SIGKILL");
  const pending = () => f.db("order_refreshes").where({ order_id: order.id });
  assert.ok((await pending().first()).owner);
  const { recoverOrderRefreshes } = require("../src/order-telegram/refresh-worker");
  await recoverOrderRefreshes(strapi, order.id);
  assert.deepEqual(headerEdits(), []);
  await pending().update({ lease_until: 0 });
  await recoverOrderRefreshes(strapi, order.id);
  assert.equal(headerEdits().length, 1);
  assert.ok(headerEdits()[0].includes(CONFIRMED));
  const post = await strapi.db.query(ORDER_POST_UID).findOne({ where: { channelMessageId: order.channelMessageId } });
  assert.equal(post.header, headerEdits()[0]);
  assert.equal(await pending().first(), undefined);
});

test("a delayed admin edit cannot overwrite a shipment from another process", {
  skip: !process.env.STRAPI_TEST_PG_URL, timeout: 30000,
}, async (t) => {
  const order = await postedOrder();
  const chat = [];
  const send = client.call;
  client.call = async (method, params) => {
    assert.equal(strapi.db.inTransaction(), false);
    const result = await send(method, params);
    if (method === "editMessageText") chat.push(params.text);
    return result;
  };
  const { child, exit } = await pauseAdminEdit(t, order, chat);
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": CONFIG.webhookSecret },
    body: JSON.stringify(say(order, "📦")),
  });
  assert.equal(response.status, 200);
  assert.equal(await f.statusOf(order), SHIPPED);
  child.send("release");
  assert.equal((await exit)[0], 0);
  await settle();
  const post = await strapi.db.query(ORDER_POST_UID).findOne({ where: { channelMessageId: order.channelMessageId } });
  assert.ok(chat.at(-1)?.includes(SHIPPED), JSON.stringify(chat));
  assert.equal(post.text, chat.at(-1));
  assert.equal(post.header, chat.at(-1).split("\n")[0]);
});

test("a failed receipt read preserves one confirmed cancellation and its paid stock warning", async () => {
  const order = await itemOrder([1]);
  await handle(say(order, "💳"));
  client.calls.length = 0;
  const update = say(order, "🚫");
  const verifyReceipt = ({ select }) => select?.includes("commandState") && !strapi.db.inTransaction();
  const result = await failingReads(ORDER_COMMENT_UID, verifyReceipt, () => handle(update));
  assert.equal(result, "changed");
  assert.equal(await handle(update, makeHandler()), "duplicate");
  assertThumbsUp(update.message.message_id);
  assert.equal(replies().length, 2);
  assert.match(replies()[0].text, /^Залишок на сайті обнулено/);
  assert.equal(replies()[1].text, PAYMENT_REPLIES.returnMoney);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.at(1)), [0, 0, 0, 0]);
  assert.equal(headerEdits().length, 1);
});

test("a saved payment whose check cannot be read is acknowledged once before redelivery", async () => {
  const order = await postedOrder();
  const update = say(order, "💳");
  const verifyReceipt = ({ select }) => select?.includes("commandState") && !strapi.db.inTransaction();
  assert.equal(await failingReads(ORDER_COMMENT_UID, verifyReceipt, () => handle(update)), "payment");
  assert.deepEqual(replies(), []);
  assert.deepEqual(await paymentOf(order), PAID);
  assert.equal(await handle(update), "duplicate");
  assertThumbsUp(update.message.message_id);
  assert.deepEqual(headerEdits(), [`🔄 ${PROCESSING} · 💳 оплачено`]);
});

test("a saved payment edited before the next delivery still reaches the post", async (t) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  for (const text of ["💳 на рахунок", "на рахунок"]) {
    client.calls.length = 0;
    const order = await postedOrder();
    const update = say(order, "💳");
    const verifyReceipt = ({ select }) => select?.includes("commandState") && !strapi.db.inTransaction();
    client.fail("editMessageText", new Error("post update failed"));
    assert.equal(await failingReads(ORDER_COMMENT_UID, verifyReceipt, () => handle(update)), "payment");
    assertThumbsUp(update.message.message_id);
    assertReply(update.message.message_id, PAYMENT_REPLIES.postFailed);
    client.fail("editMessageText", null);
    await handle(withMessage("comment-edit", {
      message_id: messageOf(update).message_id, message_thread_id: order.thread, text,
    }));
    client.calls.length = 0;
    assert.equal(await handle(update), "note");
    assert.deepEqual(await paymentOf(order), PAID);
    assert.deepEqual(headerEdits(), [`🔄 ${PROCESSING} · 💳 оплачено`]);
  }
});

test("a cancellation is still reported when the payment cannot be read", async () => {
  const order = await postedOrder();
  const paymentRead = ({ select }) => select?.includes("paid") && select.includes("refund") && !select.includes("orderStatus");
  const outcome = await failingReads(ORDER_UID, paymentRead, () => handle(say(order, "🚫")));
  assert.equal(outcome, "changed");
  assert.ok(replies().some(({ text }) => text.startsWith("Залишок на сайті обнулено")));
  assert.ok(replies().some(({ text }) => text === PAYMENT_REPLIES.unknown));
  assert.equal(headerEdits().length, 1);
});

test("a payment whose comment is gone or whose commit fails is reported as failed", async () => {
  const order = await postedOrder();
  const knex = strapi.db.connection;
  if (strapi.db.dialect.client === "postgres") {
    await knex.raw(`create function reject_payment() returns trigger language plpgsql as
      $$ begin raise exception 'rejected at commit'; end $$`);
    await knex.raw(`create constraint trigger reject_payment after update on orders
      deferrable initially deferred for each row execute function reject_payment()`);
    try {
      const update = say(order, "💳");
      await assert.rejects(handle(update), { retryable: true });
      assertReply(messageOf(update).message_id, PAYMENT_REPLIES.failed);
      assert.deepEqual(callsOf("setMessageReaction"), []);
    } finally {
      await knex.raw("drop trigger reject_payment on orders");
      await knex.raw("drop function reject_payment()");
    }
    assert.deepEqual(await paymentOf(order), UNMARKED);
  }
  const call = client.call;
  client.call = async (method, ...rest) => {
    if (method === "getChatMember") await strapi.db.query(ORDER_COMMENT_UID).deleteMany({ where: { order: { id: order.id } } });
    return call.call(client, method, ...rest);
  };
  try {
    await assert.rejects(handle(say(order, "💳")), { retryable: true });
  } finally {
    client.call = call;
  }
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("removing items after a partial refund warns about subtracting it twice", async () => {
  const order = await itemOrder();
  await handle(say(order, "💳"));
  await handle(say(order, "💸 1"));
  client.calls.length = 0;
  assert.equal(await handle(say(order, "➖ 1 х1")), "items");
  assert.ok(replies()[0].text.endsWith(PAYMENT_REPLIES.itemsChanged));
});

test("a payment marked on a cancelled order also reminds to return the money", async () => {
  const order = await postedOrder();
  await handle(say(order, "❌"));
  client.calls.length = 0;
  assert.equal(await handle(say(order, "💳")), "payment");
  assert.deepEqual(replies().map((call) => call.text), [PAYMENT_REPLIES.returnMoney]);
});

test("a payment of an old order without a status says the post cannot show it", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({ status: null });
  assert.equal(await handle(say(order, "💳")), "payment");
  assert.deepEqual(await paymentOf(order), PAID);
  assert.deepEqual(replies().map((call) => call.text), [PAYMENT_REPLIES.noStatus]);
});

const lossOf = async (order) => (await orderRow(order)).deliveryLoss;
const LOSS_180 = "\u21A9\uFE0F доставка назад 180 грн";

test("↩️ records the delivery of an uncollected parcel and leaves the order alone", async () => {
  const order = await postedOrder();
  await handle(say(order, "💳"));
  await f.orders().where("id", order.id).update({ updated_at: new Date("2026-01-01T00:00:00Z") });
  const before = await f.orderRow(order);
  const stock = await f.stock(order.coal);
  client.calls.length = 0;
  const comment = say(order, "↩️ 180 грн");

  assert.equal(await handle(comment), "payment");

  const row = await f.orderRow(order);
  assert.equal(row.delivery_loss, 180);
  for (const column of [
    "status", "status_changed_at", "status_comment_id", "stock_reserved", "paid", "refund", "refund_amount", "order",
    "updated_at",
  ]) {
    assert.deepEqual(row[column], before[column], column);
  }
  assert.deepEqual(await f.stock(order.coal), stock);
  assert.equal((await commentRow(messageOf(comment).message_id)).statusSet, "Доставка назад");
  assertThumbsUp(messageOf(comment).message_id);
  assert.deepEqual(headerEdits(), [`🔄 ${PROCESSING} · 💳 оплачено · ${LOSS_180}`]);
  assertReply(messageOf(comment).message_id, LOSS_REPLIES.recorded(180));
});

test("the last ↩️ amount wins and ↩️ ні clears it", async () => {
  const order = await postedOrder();
  assert.equal(await handle(say(order, "↩️ 180")), "payment");
  assert.equal(await handle(say(order, "\u21A9 250 грн")), "payment");
  assert.equal(await lossOf(order), 250);
  client.calls.length = 0;
  const undo = say(order, "↩️ ні");
  assert.equal(await handle(undo), "payment");
  assert.equal(await lossOf(order), null);
  assert.equal((await commentRow(messageOf(undo).message_id)).statusSet, "Без доставки назад");
  assertThumbsUp(messageOf(undo).message_id);
  assert.deepEqual(headerEdits(), [`🔄 ${PROCESSING}`]);
  assert.deepEqual(replies(), []);
});

test("↩️ works on a cancelled order and stays through a reopening and another cancellation", async () => {
  const order = await postedOrder();
  await handle(say(order, "❌"));
  client.calls.length = 0;
  assert.equal(await handle(say(order, "↩️ 180")), "payment");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.ok(headerEdits()[0].startsWith(`❌ ${CANCELLED} · клієнт відмовився · ${LOSS_180} · `), headerEdits()[0]);
  await handle(say(order, "🔄"));
  assert.equal(await lossOf(order), 180);
  await handle(say(order, "🚫"));
  assert.equal(await lossOf(order), 180);
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("cancelling a shipped order reminds to record the delivery back unless it is recorded", async () => {
  const order = await postedOrder();
  const answers = async (update, outcome = "changed") => {
    client.calls.length = 0;
    assert.equal(await handle(update), outcome);
    return replies().map((call) => call.text);
  };
  await handle(say(order, "📦"));
  const cancel = say(order, "❌");
  assert.deepEqual(await answers(cancel), [LOSS_REPLIES.remind]);
  assert.deepEqual(await answers(cancel, "duplicate"), []);
  assert.deepEqual(await answers(say(order, "🚫")), [REPLIES.reasonOnly]);

  await handle(say(order, "🔄"));
  await handle(say(order, "💳"));
  await handle(say(order, "📦"));
  assert.deepEqual(await answers(say(order, "❌")), [`${PAYMENT_REPLIES.returnMoney}\n${LOSS_REPLIES.remind}`]);

  await handle(say(order, "🔄"));
  await handle(say(order, "📦"));
  await handle(say(order, "↩️ 180"));
  assert.deepEqual(await answers(say(order, "❌")), [PAYMENT_REPLIES.returnMoney]);
  assert.equal(await lossOf(order), 180);

  const unshipped = await postedOrder();
  await handle(say(unshipped, "👌"));
  assert.deepEqual(await answers(say(unshipped, "❌")), []);
});

test("a ↩️ command that makes no sense is explained and changes nothing", async () => {
  const order = await postedOrder();
  await handle(say(order, "↩️ 180"));
  const refused = async (text, answer) => {
    client.calls.length = 0;
    const update = say(order, text);
    assert.equal(await handle(update), "rejected", text);
    assert.deepEqual(replies().map((call) => call.text), [answer], text);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    assert.deepEqual(headerEdits(), []);
    assert.equal(await lossOf(order), 180);
    assert.equal((await commentRow(messageOf(update).message_id)).statusSet, "rejected");
  };
  await refused("↩️", LOSS_REPLIES.invalid);
  await refused("↩️ 0", LOSS_REPLIES.invalid);
  await refused("↩️ -180", LOSS_REPLIES.invalid);
  for (const note of ["↩️ не забрав", "↩️ 180 не забрав", "↩️ 260 грн ще не витратили", "↩️ Ні, забрав"]) {
    client.calls.length = 0;
    assert.equal(await handle(say(order, note)), "note");
    assert.equal(await lossOf(order), 180);
    assert.deepEqual(client.calls, []);
  }
  await refused("↩️ 20451623784535", LOSS_REPLIES.tooMuch(10000));
  await refused("↩️ 10001", LOSS_REPLIES.tooMuch(10000));
  assert.equal(await handle(say(order, "↩️ 10000")), "payment");
  assert.equal(await lossOf(order), 10000);
});

test("a ↩️ command needs an admin, ignores edits and is applied once", async () => {
  const order = await postedOrder();
  const denied = say(order, "↩️ 180", "member-comment");
  assert.equal(await handle(denied), "denied");
  assertReply(messageOf(denied).message_id, LOSS_REPLIES.notAdmin);
  const note = say(order, "дзвонив");
  await handle(note);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(note).message_id, message_thread_id: order.thread, text: "↩️ 180",
  });
  assert.equal(await handle(edit), "note");
  assert.equal(await handle(note), "note");
  assert.equal(await lossOf(order), null);

  const recorded = say(order, "↩️ 180");
  assert.equal(await handle(recorded), "payment");
  await handle(say(order, "↩️ ні"));
  assert.equal(await handle(recorded), "duplicate");
  assert.equal(await lossOf(order), null);
});

test("a ↩️ comment edited before it ran is refused and neither amount is saved", async () => {
  const order = await postedOrder();
  const update = say(order, "↩️ 180");
  client.fail("getChatMember", new Error("Telegram is unreachable"));
  await assert.rejects(handler.handle(update), /unreachable/);
  client.fail("getChatMember", null);
  const correction = withMessage("comment-edit", {
    message_id: messageOf(update).message_id, message_thread_id: order.thread, text: "↩️ 250",
  });
  await handle(correction);
  assert.equal(await handle(update), "note");
  await handle(correction, makeHandler());
  assert.equal(await handle(update, makeHandler()), "note");
  assert.equal(await lossOf(order), null);
  assertReply(messageOf(update).message_id, LOSS_REPLIES.edited);
  assert.deepEqual(headerEdits(), []);
});

test("an older ↩️ delivered after a newer one cannot move the amount back", async () => {
  const order = await postedOrder();
  const early = { ...say(order, "↩️ 180"), update_id: 100004 };
  assert.equal(await handle({ ...say(order, "↩️ 250"), update_id: 100005 }), "payment");
  await assertStaleOnce(early);
  assert.equal(await lossOf(order), 250);

  const late = { ...say(order, "↩️ 300"), update_id: 100006 };
  assert.equal(await handle({ ...say(order, "↩️ ні"), update_id: 100007 }), "payment");
  await assertStaleOnce(late);
  assert.equal(await lossOf(order), null);
});

test("an older ↩️ cannot move the amount back after the newer comment is deleted or unlinked", async () => {
  const order = await postedOrder();
  const early = { ...say(order, "↩️ 90"), update_id: 100004 };
  const newer = { ...say(order, "↩️ 180"), update_id: 100005 };
  assert.equal(await handle(newer), "payment");
  await strapi.db.query(ORDER_COMMENT_UID).delete({ where: { messageId: messageOf(newer).message_id } });
  await assertStaleOnce(early);
  assert.equal(await lossOf(order), 180);

  const late = { ...say(order, "↩️ 300"), update_id: 100006 };
  const clear = { ...say(order, "↩️ ні"), update_id: 100007 };
  assert.equal(await handle(clear), "payment");
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: messageOf(clear).message_id }, data: { order: null },
  });
  await assertStaleOnce(late);
  assert.equal(await lossOf(order), null);
});

test("a ↩️ delivered again after its comment was deleted is not applied twice", async () => {
  const order = await postedOrder();
  for (const [text, amount] of [["↩️ 180", 180], ["↩️ ні", null]]) {
    const update = say(order, text);
    assert.equal(await handle(update), "payment");
    const applied = await f.orderRow(order);
    await strapi.db.query(ORDER_COMMENT_UID).delete({ where: { messageId: messageOf(update).message_id } });
    client.calls.length = 0;
    assert.equal(await handle(update, makeHandler()), "duplicate", text);
    const row = await f.orderRow(order);
    assert.equal(row.delivery_loss, amount);
    assert.deepEqual(row.delivery_loss_changed_at, applied.delivery_loss_changed_at, text);
    assert.deepEqual(replies(), [], text);
    assert.deepEqual(callsOf("setMessageReaction"), [], text);
  }
});

test("↩️ and ↩️ ні stamp the order with their message and the time they ran, however old the message is", async () => {
  const order = await postedOrder();
  const sentLongAgo = Math.floor(Date.now() / 1000) - 60 * 24 * 60 * 60;
  for (const [text, amount] of [["↩️ 180", 180], ["↩️ ні", null]]) {
    const comment = commentOn(order, "admin-comment", { text, date: sentLongAgo });
    const started = Date.now();
    assert.equal(await handle(comment), "payment");
    const row = await f.orderRow(order);
    assert.equal(row.delivery_loss, amount);
    assert.equal(Number(row.delivery_loss_message_id), messageOf(comment).message_id);
    const changedAt = new Date(row.delivery_loss_changed_at).getTime();
    assert.ok(changedAt >= started && changedAt <= Date.now(), `${text} ran at ${row.delivery_loss_changed_at}`);
  }
});

test("a newer ↩️ does not block a delayed cancellation", async () => {
  const order = await itemOrder([1]);
  const cancel = { ...say(order, "❌"), update_id: 100004 };
  assert.equal(await handle({ ...say(order, "↩️ 180"), update_id: 100005 }), "payment");
  client.calls.length = 0;
  assert.equal(await handle(cancel), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(await lossOf(order), 180);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.deepEqual(replies(), []);
});

const waitingAfterRightsFailure = async (...updates) => {
  const waiting = makeHandler();
  client.fail("getChatMember", new Error("unavailable"));
  for (const update of updates) await assert.rejects(waiting.handle(update), { retryable: true });
  client.fail("getChatMember", null);
  return waiting;
};

test("a ↩️ after a reason change leaves a newer waiting ❌ in force", async () => {
  const order = await postedOrder();
  await handle(say(order, "❌"));
  const reason = { ...say(order, "🚫"), update_id: 100004 };
  const refusal = { ...say(order, "❌"), update_id: 100005 };
  const waiting = await waitingAfterRightsFailure(reason, refusal);
  assert.equal(await handle(reason, waiting), "changed");
  const before = await f.orderRow(order);
  assert.equal(before.cancel_reason, REASON.supplierOut);

  assert.equal(await handle({ ...say(order, "↩️ 180"), update_id: 100006 }), "payment");
  assert.deepEqual((await f.orderRow(order)).updated_at, before.updated_at);

  assert.equal(await handle(refusal, waiting), "changed");
  const row = await f.orderRow(order);
  assert.equal(row.cancel_reason, REASON.clientRefused);
  assert.equal(row.delivery_loss, 180);
});

test("a ↩️ does not vouch for a manual reason change that a waiting ❌ has not seen", async () => {
  const order = await postedOrder();
  await handle(say(order, "❌"));
  const refusal = { ...say(order, "❌"), update_id: 100004 };
  await waitingAfterRightsFailure(refusal);
  await f.updateOrder(order, { cancelReason: REASON.supplierOut });
  assert.equal(await handle({ ...say(order, "↩️ 180"), update_id: 100005 }), "payment");

  await assertStaleOnce(refusal);
  const row = await f.orderRow(order);
  assert.equal(row.cancel_reason, REASON.supplierOut);
  assert.equal(row.delivery_loss, 180);
});

test("↩️ and the payment marks are judged apart, in either order of delivery", async () => {
  const order = await postedOrder();
  const paid = { ...say(order, "💳"), update_id: 100004 };
  assert.equal(await handle({ ...say(order, "↩️ 90"), update_id: 100005 }), "payment");
  assert.equal(await handle(paid), "payment");
  assert.deepEqual(await paymentOf(order), PAID);
  assert.equal(await lossOf(order), 90);

  const loss = { ...say(order, "↩️ 180"), update_id: 100006 };
  assert.equal(await handle({ ...say(order, "💸"), update_id: 100007 }), "payment");
  assert.equal(await handle(loss), "payment");
  assert.equal(await lossOf(order), 180);
  assert.deepEqual(await paymentOf(order), { ...PAID, refund: "full" });

  await handle(say(order, "💳 ні"));
  assert.equal(await lossOf(order), 180);
  await handle(say(order, "↩️ ні"));
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("an order form saved after ↩️ cannot change the amount", async () => {
  const order = await postedOrder();
  await handle(say(order, "↩️ 180"));
  await f.updateOrder(order, { name: "Saved form", deliveryLoss: 7 });
  assert.equal(await lossOf(order), 180);
  await f.updateOrder(order, { name: "Saved again", deliveryLoss: null });
  assert.equal(await lossOf(order), 180);
});

test("↩️ on an old order without a status says the post cannot show it", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({ status: null });
  assert.equal(await handle(say(order, "↩️ 180")), "payment");
  assert.equal(await lossOf(order), 180);
  assert.deepEqual(replies().map((call) => call.text), [`${LOSS_REPLIES.recorded(180)}\n${PAYMENT_REPLIES.noStatus}`]);
});

test("a ↩️ whose post update or commit fails is reported with its own text", async (t) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const order = await postedOrder();
  client.fail("editMessageText", new Error("post update failed"));
  assert.equal(await handle(say(order, "↩️ 180")), "payment");
  assert.deepEqual(replies().map((call) => call.text), [LOSS_REPLIES.recorded(180), LOSS_REPLIES.postFailed]);
  client.calls.length = 0;
  assert.equal(await handle(say(order, "↩️ ні")), "payment");
  assert.equal(await lossOf(order), null);
  assert.deepEqual(replies().map((call) => call.text), [LOSS_REPLIES.clearFailed]);
  client.fail("editMessageText", null);
  await handle(say(order, "↩️ 180"));

  client.calls.length = 0;
  failNextMark(t, (data) => data.commandState?.outcome === "payment");
  const failed = say(order, "↩️ 250");
  await assert.rejects(handler.handle(failed), { retryable: true });
  assertReply(messageOf(failed).message_id, LOSS_REPLIES.failed);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.equal(await lossOf(order), 180);
});

const failNextMark = (t, predicate) => {
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_COMMENT_UID],
    beforeUpdate({ params }) {
      if (!predicate(params.data)) return;
      unsubscribe();
      throw new Error("cannot write the command result");
    },
  });
  t.after(unsubscribe);
};

const pauseAdminCheck = async (update, during) => {
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.call;
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const slow = makeHandler().handle(update);
  await checking.promise;
  try {
    await during();
  } finally {
    resume.resolve();
  }
  return slow;
};

const editOf = (original, text, updateId, seconds = 0) => ({
  update_id: updateId,
  edited_message: { ...original.message, text, edit_date: original.message.date + seconds },
});

test("a late status edited away rechecks cached rights and cannot revive after promotion", async () => {
  const order = await itemOrder([1, 1]);
  await handle(say(order, "👌"));
  const original = say(order, "🚫");
  const correction = editOf(original, "call back", 100004, 1);
  await handle(correction);
  client.calls.length = 0;
  orderUpdates.length = 0;
  const before = await snapshotOf(order);
  await withRole("member", () => handle(original));
  await handle(editOf(original, "🚫", 100005, 2));
  await handle(original, makeHandler());
  await handle(correction);
  await assertUntouched(order, before);
  assert.equal((await commentRow(original.message.message_id)).commandState.outcome, "denied");
  assert.equal(callsOf("getChatMember").length, 1);
  assertReply(original.message.message_id, REPLIES.notAdmin);
});

test("replaying applied status comments edited to notes never reports an unexecuted command", async () => {
  const order = await itemOrder([1]);
  const older = say(order, "👌");
  const current = say(order, "📦");
  await handle(older);
  await handle(current);
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: current.message.message_id }, data: { commandState: null, statusSet: null },
  });
  const before = await snapshotOf(order);
  client.calls.length = 0;
  orderUpdates.length = 0;
  for (const original of [older, current]) {
    await handle(editOf(original, "note", 100005, 2));
    await handle(original, makeHandler());
  }
  await assertUntouched(order, before);
  assert.deepEqual(client.calls, []);
});

for (const [kind, initial, revised, refusal] of [
  ["item", "➖ 1 x1", "➖ 1 x2", REPLIES.notAdmin],
  ["payment", "💳", "💸", PAYMENT_REPLIES.notAdmin],
  ["tracking", "📦 20450000008901", "revised", trackingReplies.denied],
  ["status", "🚫", "📦", REPLIES.notAdmin],
]) {
  test(`a late edited ${kind} command rechecks cached rights and cannot revive a denial`, async () => {
    const order = await itemOrder([2, 2]);
    await handle(say(order, "👌"));
    const original = say(order, initial);
    const correction = editOf(original, revised, 100004, 1);
    await handle(correction);
    client.calls.length = 0;
    orderUpdates.length = 0;
    const before = await snapshotOf(order);
    await withRole("member", () => handle(original));
    await handle(original, makeHandler());
    await handle(correction);
    await assertUntouched(order, before);
    assert.deepEqual(await f.db(SHIPMENTS).where({ order_id: order.id }), []);
    const comment = await commentRow(original.message.message_id);
    assert.equal(comment.commandState.outcome, "denied");
    assert.equal(comment.text, revised);
    assert.equal(callsOf("getChatMember").length, 1);
    assert.equal(replies().length, 1);
    assertReply(original.message.message_id, refusal);
  });
}

test("an edited original with a legacy item change gets no false refusal", async () => {
  const order = await itemOrder([2, 2]);
  const original = say(order, "➖ 1 x1");
  assert.equal(await handle(original), "items");
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: original.message.message_id }, data: { commandState: null },
  });
  await handle(editOf(original, "➖ 1 x2", 100004, 1));
  const before = await snapshotOf(order);
  client.calls.length = 0;
  orderUpdates.length = 0;
  await handle(original, makeHandler());
  await assertUntouched(order, before);
  assert.deepEqual(replies(), []);
});

test("a parcel on a live line can supersede a delayed last-item cancellation", async (t) => {
  const order = await itemOrder([2]);
  const remove = say(order, "➖ 1");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handle(remove), { retryable: true });
  const parcel = { ...say(order, "📦 20450000003764: 1"), update_id: 100004 };
  assert.equal(await handle(parcel, makeHandler()), "tracking");
  await assertStaleOnce(remove);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [3, 3, 3, 3]);
  assert.equal((await readTracking(f.db, order.id)).shipments.length, 1);
});

for (const delayed of [false, true]) {
  test(`a parcel can use the position of a ${delayed ? "retried" : "completed"} restoration`, async (t) => {
    const order = await itemOrder([2, 2]);
    assert.equal(await handle(say(order, "➖ 1")), "items");
    const restore = say(order, "➕ 1 x1");
    const number = delayed ? "20450000003754" : "20450000003755";
    const parcel = say(order, `📦 ${number}: 1`);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    if (delayed) {
      client.fail("getChatMember", new Error("interrupted"));
      await assert.rejects(handle(restore, makeHandler()), { retryable: true });
      client.fail("getChatMember", null);
      await handle(parcel, makeHandler());
      const queued = await f.db("order_incoming").where("message_id", parcel.message.message_id).first();
      assert.ok(queued?.payload);
      assert.equal(queued.positions, null);
      assert.doesNotMatch(JSON.stringify(queued), new RegExp(number));
      await f.db("order_incoming").where("message_id", restore.message.message_id).update({ ready_at: 0 });
      await makeHandler().recover(order.id);
    } else {
      assert.equal(await handle(restore), "items");
      assert.equal(await handle(parcel), "tracking");
    }
    await handle(parcel, makeHandler());
    await handle(restore, makeHandler());
    assert.deepEqual((await f.storedItems(order)).map((line) => line.quantity), [1, 2]);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    const { shipments } = await readTracking(f.db, order.id);
    assert.deepEqual(shipments.map(({ ttn, positions }) => [ttn, positions]), [[number, [1]]]);
    const comment = await commentRow(parcel.message.message_id);
    assert.doesNotMatch(JSON.stringify([comment, replies(), logs.logged]), new RegExp(number));
  });
}

test("an edit during a payment retry prevents both commands and survives replay", async () => {
  const order = await itemOrder();
  const original = say(order, "💳");
  const correction = editOf(original, "💸", 100004, 1);
  const before = await snapshotOf(order);
  client.fail("getChatMember", new Error("temporary"));
  await assert.rejects(handler.handle(original), { retryable: true });
  client.fail("getChatMember", null);
  await pauseAdminCheck(original, () => handle(correction));
  await handle(original, makeHandler());
  await handle(correction, makeHandler());
  assert.deepEqual(await paymentOf(order), UNMARKED);
  await assertUntouched(order, before);
  assertReply(messageOf(original).message_id, PAYMENT_REPLIES.edited);
});

const assertStaleOnce = async (update) => {
  client.calls.length = 0;
  assert.equal(await handle(update, makeHandler()), "stale");
  assert.equal(await handle(update, makeHandler()), "duplicate");
  assertReply(messageOf(update).message_id, REPLIES.stale);
  assert.deepEqual(callsOf("setMessageReaction"), []);
};

test("a transient edit failure replies only once per revision across handlers", async (t) => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failUpdate = new Error("write unavailable");
  for (const edit of [editOf(original, "🚫", 100004), editOf(original, "❌", 100005)]) {
    client.calls.length = 0;
    for (let i = 0; i < 3; i++) await assert.rejects(makeHandler().handle(edit), { retryable: true });
    assertReply(original.message.message_id, REPLIES.failed);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    assert.equal(await f.statusOf(order), CONFIRMED);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  }
  failUpdate = null;
  assert.equal(await handle(editOf(original, "❌", 100005), makeHandler()), "changed");
  assertThumbsUp(original.message.message_id);
});

for (const [first, second, outcome, edit, status] of [
  ["👌", "👌", "same", "❌", CANCELLED],
  ["❌", "🚫", "changed", "🔄", PROCESSING],
]) {
  test(`a fresh edit of the active status after ${first} then ${second} is still allowed`, async () => {
    const order = await itemOrder([1]);
    const original = say(order, first);
    assert.equal(await handle(original), "changed");
    assert.equal(await handle({ ...say(order, second), update_id: 100004 }), outcome);
    assert.equal(Number((await orderRow(order)).statusCommentId), original.message.message_id);
    client.calls.length = 0;
    assert.equal(await handle(editOf(original, edit, 100005)), "changed");
    assert.equal(await f.statusOf(order), status);
    assert.equal(await f.isReserved(order), status !== CANCELLED);
    assertThumbsUp(original.message.message_id);
  });
}

test("a fresh edit after an update id reset outranks an older confirmation", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  await handle({ ...say(order, "👌"), update_id: 100004 });
  assert.equal(await handle(editOf(original, "❌", 2, 8 * 86400)), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
});

test("a later note on the active comment does not turn into a status decision", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const cancel = { ...say(order, "❌"), update_id: 100004 };
  assert.equal(await handle(editOf(original, "call back", 100005)), "note");
  assert.equal(await handle(cancel), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("a later note cannot hide the last applied status edit from a late cancellation", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const cancel = { ...say(order, "🚫"), update_id: 100004 };
  assert.equal(await handle(editOf(original, "📦", 100005)), "changed");
  assert.equal(await handle(editOf(original, "call back", 100006)), "note");
  await assertStaleOnce(cancel);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a later denied tracking command cannot block an earlier cancellation", async () => {
  const order = await itemOrder([1]);
  const cancel = say(order, "❌");
  const number = String(20450000000000 + order.id);
  assert.equal(await handle(say(order, `📦 ${number}`, "member-comment")), "denied");
  assert.equal(await handle(cancel), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("a shipment and its command receipt commit together without leaking the number", async (t) => {
  const order = await itemOrder([1]);
  const number = String(20450000000000 + order.id);
  const parcel = say(order, `📦 ${number}`);
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.commandState?.outcome === "tracking");
  await assert.rejects(handler.handle(parcel), { message: "Could not process a tracking command", retryable: true });
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(replies(), []);
  assert.equal(await handle(parcel, makeHandler()), "tracking");
  assert.equal(await handle(parcel, makeHandler()), "duplicate");
  assert.equal((await readTracking(f.db, order.id)).version, 1);
  const comment = await commentRow(parcel.message.message_id);
  assert.doesNotMatch(JSON.stringify([comment, logs.logged, replies()]), new RegExp(number));
});

for (const [outcome, failures] of [["tracking", 1], ["tracking", 2], ["pending", 2]]) {
  const failedReads = failures === 1 ? "one failed tracking read" : "two failed tracking reads";
  test(`a committed ${outcome} response is sent once after ${failedReads}`, async (t) => {
    const order = await postedOrder();
    const number = String(20450000000000 + order.id);
    const parcel = say(order, `📦 ${number}`);
    if (outcome === "pending") {
      assert.equal(await handle(parcel), "tracking");
      client.calls.length = 0;
    }
    const update = outcome === "pending" ? say(order, "📦➖ 1") : parcel;
    const messageId = update.message.message_id;
    const warnings = [];
    t.mock.method(strapi.log, "warn", (...args) => warnings.push(args));
    let reads = 0;
    const interrupt = (row, query) => {
      if (!query.sql.includes(COMMANDS) || query.method !== "first" || Number(row?.message_id) !== messageId) return;
      if (++reads <= failures) throw new Error(`Lost receipt for ${number}`);
    };
    f.db.on("query-response", interrupt);
    try {
      assert.equal(await handle(update), outcome);
    } finally {
      f.db.off("query-response", interrupt);
    }
    assert.equal(reads, 2);
    assert.equal(await handle(update, makeHandler()), "duplicate");
    const receipt = await f.db(COMMANDS).where({ message_id: messageId }).first();
    const state = await readTracking(f.db, order.id);
    assert.equal(state.version, 1);
    assert.deepEqual(state.shipments.map(({ ttn }) => ttn), [number]);
    assert.doesNotMatch(JSON.stringify([warnings, replies()]), new RegExp(number));
    if (outcome === "pending") {
      assert.match(receipt.token, /^[a-f0-9]{12}$/);
      assertReply(messageId, trackingReplies.confirm(trackingReplies.remove(1, number.slice(-4)), receipt.token));
      assert.ok(!JSON.stringify(warnings).includes(receipt.token));
      const approval = replies()[0].text.split("\n").at(-1);
      assert.match(approval, /^📦👍 \d{15}$/u);
      assert.ok(!JSON.stringify(warnings).includes(approval.slice(-15)));
      assert.equal(await handle(say(order, approval)), "tracking");
      assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
    } else {
      assertReply(messageId, trackingReplies.progress(1, 1));
    }
  });
}

for (const failure of ["missing receipt", "failed commit"]) {
  test(`a tracking command gives no success on a ${failure}`, { skip: !process.env.STRAPI_TEST_PG_URL }, async () => {
    const order = await postedOrder();
    const parcel = say(order, `📦 ${20450000000000 + order.id}`);
    const reject = failure === "failed commit";
    const action = reject ? "raise exception 'rejected at commit'"
      : "delete from order_tracking_commands where message_id = NEW.message_id";
    await f.db.raw(`create function invalidate_tracking_receipt() returns trigger language plpgsql as
      $$ begin ${action}; return null; end $$`);
    await f.db.raw(`create constraint trigger invalidate_tracking_receipt after insert on order_tracking_commands
      deferrable initially deferred for each row execute function invalidate_tracking_receipt()`);
    try {
      await assert.rejects(handler.handle(parcel), { message: "Could not process a tracking command", retryable: true });
      assert.deepEqual(replies(), []);
      assert.equal((await readTracking(f.db, order.id)).version, reject ? 0 : 1);
    } finally {
      await f.db.raw("drop trigger invalidate_tracking_receipt on order_tracking_commands");
      await f.db.raw("drop function invalidate_tracking_receipt()");
    }
  });
}

test("a delayed edit cannot cancel a shipment, but a fresh correction still can", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const number = String(20450000000000 + order.id);
  assert.equal(await handle({ ...say(order, `📦 ${number}`), update_id: 100005 }), "tracking");
  await assertStaleOnce(editOf(original, "🚫", 100004));
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.equal(await handle(editOf(original, "❌", 100006)), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("an edit saved after a concurrent tracking commit cannot erase the shipment decision", async () => {
  const order = await itemOrder([1]);
  const cancel = say(order, "🚫");
  const parcel = { ...say(order, `📦 ${20450000000000 + order.id}`), update_id: 100004 };
  const edit = editOf(parcel, "updated note", 100005, 1);
  const described = describeMessage(edit.edited_message, GROUP_ID, CHANNEL_ID);
  assert.equal(await handle(parcel), "tracking");
  await saveComment(strapi, order.id, described, { updateId: edit.update_id });
  await assertStaleOnce(cancel);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a legacy decision without a command receipt still blocks a late cancellation", async () => {
  const order = await itemOrder([1]);
  const cancel = say(order, "🚫");
  const confirmation = say(order, "👌");
  await handle(confirmation);
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: confirmation.message.message_id }, data: { commandState: null },
  });
  await assertStaleOnce(cancel);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a same-second status edit without update ids still protects a pending order", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const cancel = { message: say(order, "🚫").message };
  const outcome = await pauseAdminCheck(cancel, async () => {
    assert.equal(await handle(editOf(original, "📦")), "changed");
  });
  assert.equal(outcome, "stale");
  assertReply(cancel.message.message_id, REPLIES.stale);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a newer active edit survives a reason change that overtakes its rights check", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "❌");
  await handle(original);
  const reason = { ...say(order, "🚫"), update_id: 100004 };
  const outcome = await pauseAdminCheck(editOf(original, "🔄", 100005), async () => {
    assert.equal(await handle(reason), "changed");
  });
  assert.equal(outcome, "changed");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a pending status edit preserves an intervening admin reason change", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "❌");
  await handle(original);
  const outcome = await pauseAdminCheck(editOf(original, "🔄", 100004), () =>
    f.updateOrder(order, { cancelReason: REASON.supplierOut }));
  assert.equal(outcome, "stale");
  const current = await orderRow(order);
  assert.equal(current.orderStatus, CANCELLED);
  assert.equal(current.cancelReason, REASON.supplierOut);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
});

for (const manual of [false, true]) {
  test(`an unprovable reason after a rename${manual ? " and manual correction" : ""} is protected and explained once`, async () => {
    const order = await itemOrder([1]);
    const original = say(order, "❌");
    await handle(original);
    const edit = editOf(original, "🔄", 100005);
    const outcome = await pauseAdminCheck(edit, async () => {
      assert.equal(await handle({ ...say(order, "🚫"), update_id: 100004 }), "changed");
      if (manual) {
        await f.updateOrder(order, { cancelReason: REASON.clientRefused });
        await f.updateOrder(order, { cancelReason: REASON.supplierOut });
      }
      await f.updateOrder(order, { name: "New name" });
      await settle();
      client.calls.length = 0;
    });
    assert.equal(outcome, "stale");
    assert.equal(await handle(edit), "duplicate");
    assertReply(original.message.message_id, REPLIES.stale);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    const current = await orderRow(order);
    assert.equal(current.name, "New name");
    assert.equal(current.cancelReason, REASON.supplierOut);
    assert.equal(current.orderStatus, CANCELLED);
    assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
    assert.equal(await handle(editOf(original, "👌", 100006)), "changed");
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  });
}

test("an unapplied cancellation during an admin status change is explained once", async () => {
  const order = await itemOrder([1]);
  const cancel = say(order, "❌");
  const outcome = await pauseAdminCheck(cancel, () => f.updateOrder(order, { orderStatus: SHIPPED }));
  assert.equal(outcome, "stale");
  assert.equal(await handle(cancel, makeHandler()), "duplicate");
  assertReply(cancel.message.message_id, REPLIES.stale);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("an independent removal survives an admin status change during the rights check", async () => {
  const order = await itemOrder([1, 1]);
  const remove = say(order, "➖ 1");
  const result = await pauseAdminCheck(remove, () => f.updateOrder(order, { orderStatus: CONFIRMED }));
  assert.equal(result, "items");
  assert.equal(await handle(remove, makeHandler()), "duplicate");
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.equal((await changesOf(order)).length, 1);
  assertThumbsUp(remove.message.message_id);
});

for (const later of ["👌", "➖ 1"]) {
  test(`an independent earlier removal applies once after ${later}`, async () => {
    const order = await itemOrder([1, 1, 1]);
    const remove = say(order, "➖ 2");
    await handle({ ...say(order, later), update_id: 100004 });
    client.calls.length = 0;
    assert.equal(await handle(remove, makeHandler()), "items");
    assert.equal(await handle(remove, makeHandler()), "duplicate");
    assert.equal(await f.statusOf(order), later === "👌" ? CONFIRMED : PROCESSING);
    assert.deepEqual(await f.stock(order.at(2)), [5, 5, 5, 5]);
    assert.equal((await changesOf(order)).filter((row) => row.position === 2).length, 1);
    assertThumbsUp(remove.message.message_id);
    assert.equal(replies().length, 1);
  });
}

test("a delayed item command cannot undo a newer change to the same position", async () => {
  const order = await itemOrder([2, 1]);
  const remove = say(order, "🚫 1");
  await handle(say(order, "➖ 1 x1"));
  await assertStaleOnce(remove);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.equal((await changesOf(order)).length, 1);
});

test("an earlier partial removal cannot become a cancellation after a newer removal", async () => {
  const order = await itemOrder([1, 1]);
  const remove = say(order, "🚫 1");
  await handle(say(order, "➖ 2"));
  await assertStaleOnce(remove);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.equal((await changesOf(order)).length, 1);
});

test("an unapplied removal on a cancelled order gets the cancellation reply once", async () => {
  const order = await itemOrder([1, 1]);
  const remove = say(order, "➖ 1");
  await handle(say(order, "❌"));
  client.calls.length = 0;
  assert.equal(await handle(remove), "rejected");
  assert.equal(await handle(remove, makeHandler()), "duplicate");
  assertReply(remove.message.message_id, REPLIES.orderCancelled);
  assert.equal((await changesOf(order)).length, 0);
});

test("a temporary rights failure does not silence a stale command or an item refusal", async () => {
  const order = await itemOrder([1, 1]);
  const cancel = say(order, "❌");
  const remove = say(order, "➖ 9");
  client.fail("getChatMember", new Error("unavailable"));
  await assert.rejects(handler.handle(cancel), { retryable: true });
  await assert.rejects(handler.handle(remove), { retryable: true });
  client.fail("getChatMember", null);
  await handle(say(order, "👌"));
  await assertStaleOnce(cancel);
  client.calls.length = 0;
  assert.equal(await handle(remove, makeHandler()), "rejected");
  assert.equal(await handle(remove, makeHandler()), "duplicate");
  assert.equal(replies().length, 1);
  assert.match(replies()[0].text, /9/);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await changesOf(order)).length, 0);
});

for (const text of ["❌", "🚫", "➖ 1", "🚫 1"]) {
  test(`a failed cancellation ${text} cannot override a newer payment`, async (t) => {
    const order = await itemOrder([1]);
    const cancel = say(order, text);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    failNextMark(t, (data) => data.statusSet === CANCELLED);
    await assert.rejects(handler.handle(cancel), { retryable: true });
    assert.equal(await handle({ ...say(order, "💳"), update_id: 100004 }), "payment");
    const paid = await snapshotOf(order);
    assert.deepEqual(await paymentOf(order), PAID);
    await assertStaleOnce(cancel);
    assert.deepEqual(await snapshotOf(order), paid);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
  });

  test(`a failed cancellation ${text} cannot override a newer edit of an older status`, async (t) => {
    const order = await itemOrder([1]);
    const original = say(order, "👌");
    await handle(original);
    const cancel = { ...say(order, text), update_id: 100004 };
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    failNextMark(t, (data) => data.statusSet === CANCELLED);
    await assert.rejects(handler.handle(cancel), { retryable: true });
    assert.equal(await handle(editOf(original, "📦", 100005)), "changed");
    await assertStaleOnce(cancel);
    assert.equal(await f.statusOf(order), SHIPPED);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
    assert.equal((await changesOf(order)).length, 0);
  });

  test(`a failed cancellation ${text} cannot override a newer shipment`, async (t) => {
    const order = await itemOrder([1]);
    const cancel = say(order, text);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    failNextMark(t, (data) => data.statusSet === CANCELLED);
    await assert.rejects(handler.handle(cancel), { retryable: true });
    const number = String(20450000000000 + order.id);
    const parcel = { ...say(order, `📦 ${number}`), update_id: 100004 };
    assert.equal(await handle(parcel), "tracking");
    await assertStaleOnce(cancel);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.equal((await readTracking(f.db, order.id)).shipments[0].ttn, number);
    const saved = await commentRow(parcel.message.message_id);
    assert.doesNotMatch(JSON.stringify([saved, logs.logged, replies()]), new RegExp(number));
  });

  test(`atomic cancellation ${text} rolls back a lost mark and never overrides a newer reopen`, async (t) => {
    const order = await itemOrder([1]);
    await handle(say(order, "👌"));
    const before = await snapshotOf(order);
    const update = say(order, text);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    client.calls.length = 0;
    failNextMark(t, (data) => data.statusSet === CANCELLED);
    const [attempt] = await Promise.allSettled([handler.handle(update)]);
    await settle();
    assert.deepEqual(await snapshotOf(order), before);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    assert.deepEqual(postEdits(), []);
    assert.equal(attempt.status, "rejected");
    assert.equal((await commentRow(messageOf(update).message_id)).statusSet, null);
    assert.equal(await handle(say(order, "🔄")), "changed");
    await assertStaleOnce(update);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal(await f.isReserved(order), true);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
    assert.deepEqual(callsOf("setMessageReaction"), []);
  });
}

test("atomic cancellation survives a failed attempt followed by a newer same-status decision", async (t) => {
  const order = await itemOrder([1]);
  const update = say(order, "❌");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handler.handle(update));
  await handle(say(order, "🔄"));
  await assertStaleOnce(update);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("independent handlers cannot repeat a supplier cancellation after a client cancellation", async () => {
  const order = await itemOrder([1]);
  const first = say(order, "🚫");
  const second = say(order, "❌");
  const outcome = await pauseAdminCheck(first, async () => {
    assert.equal(await handle(second), "changed");
  });
  assert.equal(outcome, "stale");
  assertReply(first.message.message_id, REPLIES.stale);
  assert.equal((await orderRow(order)).cancelReason, REASON.clientRefused);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
  assertThumbsUp(messageOf(second).message_id);
});

test("independent handlers serialize the same original and the same permitted edit", async () => {
  const order = await itemOrder([1]);
  const update = say(order, "👌");
  const messageId = messageOf(update).message_id;
  const edit = withMessage("comment-edit", { message_id: messageId, message_thread_id: order.thread, text: "❌" });
  for (const event of [update, edit]) {
    client.calls.length = 0;
    const slow = await pauseAdminCheck(event, async () => assert.equal(await handle(event, makeHandler()), "changed"));
    assert.equal(slow, "duplicate");
    assertThumbsUp(messageId);
  }
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.equal(orderUpdates.length, 2);
});

test("independent handlers reject a same-second edit superseded while checking rights", async () => {
  const order = await itemOrder([1]);
  const update = say(order, "👌");
  await handle(update);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(update).message_id, message_thread_id: order.thread, text: "🚫",
  });
  const newer = { update_id: edit.update_id + 1, edited_message: { ...edit.edited_message, text: "📦" } };
  client.calls.length = 0;
  await pauseAdminCheck(edit, async () => assert.equal(await handle(newer, makeHandler()), "changed"));
  assert.equal(await handle(edit, makeHandler()), "note");
  assert.equal((await commentRow(messageOf(update).message_id)).text, "📦");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assertThumbsUp(messageOf(update).message_id);
});

test("remove-all holds the order lock through cancellation and cannot cancel an added item", {
  skip: !process.env.STRAPI_TEST_PG_URL,
}, async () => {
  const order = await itemOrder([1]);
  const extra = await f.catalog.bamboo();
  const remove = say(order, "➖ 1");
  const add = say(order, "➕ " + linkTo(extra));
  const cancelling = Promise.withResolvers();
  const resume = Promise.withResolvers();
  beforeOrderUpdate = async () => {
    beforeOrderUpdate = null;
    cancelling.resolve();
    await resume.promise;
  };
  const removing = handler.handle(remove);
  await cancelling.promise;
  const locked = await f.orders().where({ id: order.id }).forUpdate().noWait().first("id")
    .then(() => false, (error) => error.code === "55P03");
  const adding = makeHandler().handle(add);
  resume.resolve();
  assert.deepEqual(await Promise.all([removing, adding]), ["changed", "rejected"]);
  assert.equal(locked, true);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(extra), [5, 5, 5, 5]);
  assert.deepEqual(await f.storedItems(order), order.items);
});

for (const [text, refund, refundAmount] of [["💸", "full", null], ["💸 10", "partial", 10]]) {
  test(`a newer ${refund} refund blocks delayed cancellation but allows a fresh one`, async () => {
    const order = await itemOrder([1]);
    await handle(say(order, "💳"));
    const cancel = { ...say(order, "🚫 1"), update_id: 100004 };
    assert.equal(await handle({ ...say(order, text), update_id: 100005 }), "payment");
    await assertStaleOnce(cancel);
    assert.deepEqual(await paymentOf(order), { paid: true, refund, refundAmount });
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    client.calls.length = 0;
    assert.equal(await handle({ ...say(order, "❌"), update_id: 100006 }), "changed");
    assert.deepEqual(replies().map(({ text }) => text), refundAmount ? [PAYMENT_REPLIES.returnMoney] : []);
    assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  });
}

test("a payment protects against a delayed status edit without making its own later note a decision", async () => {
  const order = await itemOrder([1]);
  const active = say(order, "👌");
  assert.equal(await handle(active), "changed");
  const paid = { ...say(order, "💳"), update_id: 100005 };
  assert.equal(await handle(paid), "payment");
  assert.equal(await handle(editOf(paid, "received", 100007)), "note");
  await assertStaleOnce(editOf(active, "🚫", 100004));
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  client.calls.length = 0;
  assert.equal(await handle(editOf(active, "❌", 100006)), "changed");
  assertReply(active.message.message_id, PAYMENT_REPLIES.returnMoney);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
});

test("a legacy payment keeps its original time after an inactive edit and an update id reset", async () => {
  const order = await itemOrder([1]);
  const delayed = say(order, "❌");
  const paid = { ...say(order, "💳"), update_id: 2 };
  paid.message.date += 8 * 86400;
  assert.equal(await handle(paid), "payment");
  assert.equal(await handle(editOf(paid, "🚫", 4, 2)), "note");
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: paid.message.message_id }, data: { commandState: null },
  });
  await assertStaleOnce(delayed);
  const later = { ...say(order, "❌"), update_id: 3 };
  later.message.date = paid.message.date + 1;
  client.calls.length = 0;
  assert.equal(await handle(later), "changed");
  assertReply(later.message.message_id, PAYMENT_REPLIES.returnMoney);
});

test("denied, invalid, refused and rolled-back payments do not block an earlier cancellation", async (t) => {
  const order = await itemOrder([1]);
  const cancel = say(order, "❌");
  assert.equal(await handle(say(order, "💳", "member-comment")), "denied");
  assert.equal(await handle(say(order, "💳 25")), "rejected");
  assert.equal(await handle(say(order, "💸 10")), "rejected");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.commandState?.outcome === "payment");
  await assert.rejects(handler.handle(say(order, "💳")), { retryable: true });
  assert.equal(await handle(cancel), "changed");
  assert.deepEqual(await paymentOf(order), UNMARKED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
});

test("a newer payment still allows an independent partial removal", async () => {
  const order = await itemOrder([1, 1]);
  const remove = say(order, "➖ 1");
  assert.equal(await handle({ ...say(order, "💳"), update_id: 100004 }), "payment");
  assert.equal(await handle(remove), "items");
  assert.deepEqual(await paymentOf(order), PAID);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(order.at(2)), [4, 4, 4, 4]);
});

test("a retry of an aborted payment cannot undo a newer payment decision", async (t) => {
  const order = await itemOrder([1]);
  const update = say(order, "💳");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => Boolean(data.statusSet));
  await assert.rejects(handler.handle(update));
  assert.deepEqual(await paymentOf(order), UNMARKED);
  assert.equal(await handle(say(order, "💳 ні")), "payment");
  await assertStaleOnce(update);
  assert.deepEqual(await paymentOf(order), UNMARKED);
});

test("a deferred commit failure cannot earn a status reaction or move stock", { skip: !process.env.STRAPI_TEST_PG_URL }, async (t) => {
  const order = await itemOrder([1]);
  const update = say(order, "🚫");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await f.db.raw(`create function reject_status() returns trigger language plpgsql as
    $$ begin raise exception 'deferred rejection'; end $$`);
  await f.db.raw(`create constraint trigger reject_status after update on orders
    deferrable initially deferred for each row execute function reject_status()`);
  try {
    await assert.rejects(handler.handle(update));
    await settle();
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.deepEqual(callsOf("setMessageReaction"), []);
    assert.equal((await commentRow(messageOf(update).message_id)).statusSet, null);
  } finally {
    await f.db.raw("drop trigger reject_status on orders");
    await f.db.raw("drop function reject_status()");
  }
  assert.equal(await handle(update, makeHandler()), "changed");
  assert.deepEqual(await f.stock(order.at(1)), [0, 0, 0, 0]);
});

test("a pending cancellation rechecks rights before retry and cannot replay a denial", async (t) => {
  const order = await itemOrder([1]);
  const update = say(order, "❌");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handler.handle(update), { retryable: true });
  assert.equal(await withRole("member", () => handle(update)), "denied");
  assert.equal(await handle(update, makeHandler()), "denied");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.deepEqual(callsOf("setMessageReaction"), []);
});

test("a failed supplier removal cannot zero the same stock added at a second position", async (t) => {
  const order = await itemOrder([1]);
  const product = order.at(1);
  const remove = say(order, "🚫 1");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handler.handle(remove), { retryable: true });
  assert.equal(await handle(say(order, `➕ ${linkTo(product)}`)), "items");
  const before = await snapshotOf(order);
  await assertStaleOnce(remove);
  assert.deepEqual(await snapshotOf(order), before);
  assert.deepEqual(await f.stock(product), [3, 3, 3, 3]);
  assert.deepEqual(await heldUntil(product), [null, null, null, null]);
  assert.equal((await commentRow(remove.message.message_id)).statusSet, null);
  assert.equal(await handle(say(order, "🚫 1")), "items");
  assert.deepEqual(await f.stock(product), [0, 0, 0, 0]);
});

test("a supplier removal protects every requested product when another position was restored", async () => {
  const order = await itemOrder([1, 1]);
  const product = order.at(2);
  assert.equal(await handle(say(order, `➕ ${linkTo(product)}`)), "items");
  assert.equal(await handle(say(order, "➖ 3")), "items");
  const remove = say(order, "🚫 1, 2");
  assert.equal(await handle(say(order, "➕ 3")), "items");
  const before = await snapshotOf(order);
  await assertStaleOnce(remove);
  assert.deepEqual(await snapshotOf(order), before);
  for (const position of [1, 2]) assert.deepEqual(await heldUntil(order.at(position)), [null, null, null, null]);
});

test("a delayed supplier removal cannot erase returned stock from another position", async () => {
  const order = await itemOrder([1, 1]);
  const product = order.at(1);
  assert.equal(await handle(say(order, `➕ ${linkTo(product)}`)), "items");
  const remove = say(order, "🚫 1");
  assert.equal(await handle(say(order, "➖ 3")), "items");
  const before = await snapshotOf(order);
  await assertStaleOnce(remove);
  assert.deepEqual(await snapshotOf(order), before);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(await heldUntil(product), [null, null, null, null]);
});

test("a later addition does not block a client removal or a supplier removal of different stock", async () => {
  const order = await itemOrder([1, 1]);
  const clientRemove = say(order, "➖ 1");
  const supplierRemove = say(order, "🚫 2");
  assert.equal(await handle(say(order, `➕ ${linkTo(order.at(1))}`)), "items");
  assert.equal(await handle(clientRemove), "items");
  assert.equal(await handle(supplierRemove), "items");
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
  assert.deepEqual(await f.stock(order.at(2)), [0, 0, 0, 0]);
  assert.deepEqual((await f.storedItems(order)).map((item) => item.position), [3]);
});

test("a pending supplier cancellation cannot zero a product added by a newer command", async (t) => {
  const order = await itemOrder([1]);
  const extra = await f.catalog.bamboo();
  const update = say(order, "🚫");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handler.handle(update), { retryable: true });
  assert.equal(await handle(say(order, "➕ " + linkTo(extra))), "items");
  await assertStaleOnce(update);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(extra), [4, 4, 4, 4]);
  assert.deepEqual(await heldUntil(extra), [null, null, null, null]);
});

test("a pending status cannot be applied by redelivering a plain note after an edit", async () => {
  const order = await itemOrder([1]);
  const note = say(order, "call back");
  await handle(note);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(note).message_id, message_thread_id: order.thread, text: "🚫",
  });
  assert.equal(await handle(edit), "note");
  assert.equal(await handle(note), "note");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

const supersedeResult = async (t, failFirstRead, note = false) => {
  const order = await itemOrder([1]);
  const update = say(order, "👌");
  const edit = withMessage("comment-edit", {
    message_id: messageOf(update).message_id, message_thread_id: order.thread, text: note ? "call back" : "❌",
  });
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_COMMENT_UID],
    async beforeFindOne({ params }) {
      if (strapi.db.inTransaction() || !params.select?.includes("commandState")) return;
      unsubscribe();
      assert.equal(await makeHandler().handle(edit), note ? "note" : "changed");
      if (failFirstRead) throw new Error("connection lost");
    },
  });
  t.after(unsubscribe);
  assert.equal(await handle(update), "note");
  assert.equal(await f.statusOf(order), note ? CONFIRMED : CANCELLED);
  assert.deepEqual(replies(), []);
  if (note) {
    assert.equal(headerEdits().length, 1);
    assert.ok(headerEdits()[0].includes(CONFIRMED));
    assert.deepEqual(callsOf("setMessageReaction"), []);
  } else assertThumbsUp(messageOf(update).message_id);
};

test("a status superseded by a note refreshes the post immediately without another reply", (t) => supersedeResult(t, false, true));
test("a pending result superseded before verification does not answer the newer edit", (t) => supersedeResult(t, false));
test("a transient check failure still respects a superseding edit", (t) => supersedeResult(t, true));

const postToWebhook = async (update) => {
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": CONFIG.webhookSecret },
    body: JSON.stringify(update),
  });
  await response.json();
  return response.status;
};

const orderWebhook = (order) => {
  const { resetOrderTelegramHandler, recoverIncomingOrders } = require("../src/order-telegram/webhook");
  client = fakeClient({ 501: "administrator", 502: "member", 503: "administrator" });
  strapi.orderTelegramClient = client;
  resetOrderTelegramHandler(strapi);
  const send = async (update, status = 200) => {
    assert.equal(await postToWebhook(update), status);
    await settle();
  };
  const queued = (update) => f.db("order_incoming").where({ order_id: order.id, message_id: update.message.message_id });
  const interrupt = async (update) => {
    const logs = captureErrorLogs(strapi);
    client.fail("getChatMember", new Error("interrupted"));
    try {
      await send(update, 500);
    } finally {
      client.fail("getChatMember", null);
      logs.restore();
    }
    assert.equal(await queued(update).update({ ready_at: Date.now() + 60000 }), 1);
  };
  const recover = async (...updates) => {
    for (const update of updates) assert.equal(await queued(update).update({ ready_at: 0 }), 1);
    resetOrderTelegramHandler(strapi);
    await recoverIncomingOrders(strapi, order.id);
    await settle();
    assert.equal(await f.db("order_incoming").where({ order_id: order.id }).first("id"), undefined);
  };
  const answers = (update) => replies().filter((reply) => reply.reply_parameters.message_id === update.message.message_id)
    .map(({ text }) => text);
  return { send, interrupt, recover, answers };
};

for (const timing of ["in order", "interrupted", "late", "independent", "fresh"]) {
  test(`client release and supplier zero across positions (${timing})`, async () => {
    const order = await itemOrder([2, 2]);
    const product = order.at(1);
    const { send, interrupt, recover, answers } = orderWebhook(order);
    await send(say(order, `➕ ${linkTo(timing === "independent" ? order.at(2) : product)}`));
    let release = say(order, "➖ 1 x1");
    release.message.from.id = 503;
    const zero = say(order, "🚫 3");
    if (timing === "in order") await send(release);
    if (timing === "interrupted") await interrupt(release);
    await send(zero);
    const hold = await heldUntil(product);
    if (timing !== "independent") assert.ok(hold.every((until) => until > Date.now()));
    if (timing === "fresh") release = say(order, "➖ 1 x1");
    if (timing === "interrupted") await recover(release);
    else if (timing !== "in order") await send(release);
    const committed = await snapshotOf(order);
    await send(release);
    await send(zero);
    assert.deepEqual(await snapshotOf(order), committed);
    assert.deepEqual(await heldUntil(product), hold);
    const stale = timing === "late" || timing === "interrupted";
    if (stale) assert.deepEqual(answers(release), [REPLIES.stale]);
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), stale ? [2, 2] : [1, 2]);
    assert.equal((await changesOf(order)).length, stale ? 2 : 3);
    const available = timing === "independent" ? 4 : timing === "fresh" ? 1 : 0;
    assert.deepEqual(await f.stock(product), Array(4).fill(available));
    if (!available) {
      await assertRejected(f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]), "OUT_OF_STOCK");
    }
    if (timing === "fresh") {
      await send(say(order, "➕ 1"));
      assert.deepEqual(await f.stock(product), [0, 0, 0, 0]);
      assert.equal((await changesOf(order)).at(-1).stockEffect, "reserved");
    }
  });
}

for (const [slot, removals] of [
  ["occupied", ["➖ 2"]],
  ["occupied", ["🚫 2"]],
  ["positioned", ["➖ 2"]],
  ["replace", ["➖ 2"]],
  ["new number", ["🚫 2"]],
  ["free", ["➖ 2"]],
  ["free", ["🚫 2"]],
  ["free", ["➖ 2 x1", "🚫 2 x1"]],
  ["occupied", ["🚫 2 x1", "➖ 2 x1"]],
  ["confirm", ["➖ 2"]],
]) {
  test(`parcel positions after ${removals.join(" then ")} agree on recovery (${slot})`, async () => {
    const run = async (delayed) => {
      const order = await itemOrder([2, 2]);
      const { send, interrupt, recover, answers } = orderWebhook(order);
      const number = String(20460000000000 + newId());
      const positioned = slot === "positioned" || slot === "confirm";
      if (slot !== "free") await send(say(order, `📦 ${number}${positioned ? ": 1" : ""}`));
      let text = `📦 ${number}: 2`;
      if (slot === "replace") text = `📦 replace 1/1 ${number}: 2`;
      if (slot === "new number") text = `📦 replace 1/1 ${20460000000000 + newId()}: 2`;
      if (slot === "confirm") {
        const proposal = say(order, text);
        await send(proposal);
        const { token } = await f.db(COMMANDS).where({ message_id: proposal.message.message_id }).first();
        assert.ok(token);
        text = answers(proposal)[0].split("\n").at(-1);
        assert.match(text, /^📦👍 \d{15}$/u);
      }
      const before = removals.map((removal) => say(order, removal));
      before[0].message.from.id = 503;
      const parcel = say(order, text);
      if (delayed) await interrupt(before[0]);
      else await send(before[0]);
      for (const update of before.slice(1)) await send(update);
      await send(parcel);
      if (delayed) {
        assert.deepEqual(answers(parcel), []);
        await recover(before[0]);
      }
      for (const update of [...before, parcel]) await send(update);
      assert.deepEqual(answers(parcel), [trackingReplies.badPositions([2])]);
      const { shipments, version } = await readTracking(f.db, order.id);
      assert.deepEqual(shipments.map((shipment) => shipment.positions), slot === "free" ? [] : [positioned ? [1] : null]);
      assert.ok(shipments.every((shipment) => shipment.ttn === number));
      assert.equal(await f.db(COMMANDS).where({ order_id: order.id }).whereNotNull("token").first("message_id"), undefined);
      assert.deepEqual((await f.storedItems(order)).map((line) => line.position), [1]);
      return { version, stock: await f.stock(order.at(2)), status: await f.statusOf(order) };
    };
    const immediate = await run(false);
    assert.deepEqual(await run(true), immediate);
  });
}

for (const [slot, prior] of [
  ["free", "❌"], ["free", "➖ 1, 2"], ["free", "➖ 1"], ["free", "🚫 2 x1"],
  ["occupied", "➖ 1"], ["occupied", "➖ 2 x1"],
]) {
  test(`parcel assignment stays independent of ${prior} (${slot} slot)`, async () => {
    const order = await itemOrder([2, 2]);
    const { send, interrupt, recover, answers } = orderWebhook(order);
    const number = String(20460000000000 + newId());
    if (slot === "occupied") await send(say(order, `📦 ${number}`));
    const before = say(order, prior);
    const parcel = say(order, `📦 ${number}: 2`);
    await interrupt(before);
    await send(parcel);
    assert.deepEqual(answers(parcel), [trackingReplies.progress(1, 1) + trackingReplies.withPositions([2])]);
    await recover(before);
    await send(parcel);
    assert.equal(answers(parcel).length, 1);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual((await readTracking(f.db, order.id)).shipments[0].positions, [2]);
    if (prior === "❌" || prior === "➖ 1, 2") assert.deepEqual(answers(before), [REPLIES.stale]);
    else assert.equal((await commentRow(before.message.message_id)).commandState.outcome, "items");
  });
}

for (const prior of ["addition", "restore"]) {
  test(`a pending ${prior} can turn a last-line cancellation into removal of a parcel position`, async () => {
    const order = await itemOrder(prior === "addition" ? [2] : [2, 2]);
    const { send, interrupt, recover, answers } = orderWebhook(order);
    if (prior === "restore") await send(say(order, "➖ 2"));
    const add = say(order, prior === "addition" ? `➕ ${linkTo(order.at(1))}` : "➕ 2");
    const remove = say(order, "➖ 1");
    const parcel = say(order, `📦 ${20460000000000 + newId()}: 1`);
    for (const update of [add, remove]) {
      update.message.from.id = 503;
      await interrupt(update);
    }
    await send(parcel);
    await recover(add, remove);
    assert.deepEqual((await f.storedItems(order)).map(({ position }) => position), [2]);
    assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
    assert.deepEqual(answers(parcel), [trackingReplies.badPositions([1])]);
  });
}

test("a free registration can supersede cumulative removals of the only position", async () => {
  const order = await itemOrder([2]);
  const { send, interrupt, recover, answers } = orderWebhook(order);
  const first = say(order, "➖ 1 x1");
  const last = say(order, "🚫 1 x1");
  await interrupt(first);
  await send(last);
  await send(say(order, `📦 ${20460000000000 + newId()}: 1`));
  assert.deepEqual((await readTracking(f.db, order.id)).shipments.map(({ positions }) => positions), [[1]]);
  await recover(first);
  assert.deepEqual(answers(last), [REPLIES.stale]);
  assert.deepEqual((await f.storedItems(order)).map(({ quantity }) => quantity), [1]);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("a denied removal leaves the position available for a parcel and a numeric refund", async () => {
  const order = await itemOrder([2, 2]);
  const { send, interrupt, recover, answers } = orderWebhook(order);
  await send(say(order, "💳"));
  const remove = say(order, "➖ 2");
  remove.message.from.id = 502;
  await interrupt(remove);
  const parcel = say(order, `📦 ${20460000000000 + newId()}: 2`);
  const refund = say(order, "💸 300");
  await send(parcel);
  await send(refund);
  assert.deepEqual([answers(parcel), answers(refund)], [[], []]);
  await recover(remove);
  assert.deepEqual(answers(remove), [REPLIES.notAdmin]);
  assert.deepEqual(answers(refund), [PAYMENT_REPLIES.partial(300, 420)]);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments[0].positions, [2]);
  assert.deepEqual(await paymentOf(order), { ...PAID, refund: "partial", refundAmount: 300 });
});

for (const [setup, prior, amount, expected, total, status] of [
  [["✅"], "🔄", 10, "notPaid", 420, PROCESSING],
  [["✅"], "👌", 10, "notPaid", 420, CONFIRMED],
  [["✅"], "📦", 10, "notPaid", 420, SHIPPED],
  [["✅"], "❌", 10, "cancelled", 420, CANCELLED],
  [["✅"], "🚫", 10, "cancelled", 420, CANCELLED],
  [["💳"], "❌", 10, "cancelled", 420, CANCELLED],
  [["💳"], "➖ 1, 2", 10, "cancelled", 420, CANCELLED],
  [["💳"], "🚫 1, 2", 10, "cancelled", 420, CANCELLED],
  [["💳"], "➖ 1", 300, "tooMuch", 220, PROCESSING],
  [["💳"], "🚫 1", 220, "full", 220, PROCESSING],
  [["💳"], "➖ 1", 10, "partial", 220, PROCESSING],
  [["✅"], "➖ 1 x1", 375, "tooMuch", 320, DONE],
  [["✅"], "🚫 1 x1", 320, "full", 320, DONE],
  [["💳", "➖ 1"], "➕ 1 x1", 320, "full", 320, PROCESSING],
  [["💳", "➖ 1"], "➕ 1 x1", 220, "partial", 320, PROCESSING],
  [["💳"], "link", 420, "partial", 520, PROCESSING],
  [["💳"], "link", 520, "full", 520, PROCESSING],
]) {
  test(`numeric refund of ${amount} after ${setup.join(" ")} and ${prior} agrees on recovery`, async () => {
    const run = async (delayed) => {
      const order = await itemOrder([2, 2]);
      const { send, interrupt, recover, answers } = orderWebhook(order);
      for (const text of setup) await send(say(order, text));
      const before = say(order, prior === "link" ? `➕ ${linkTo(order.at(1))}` : prior);
      before.message.from.id = 503;
      const refund = say(order, `💸 ${amount}`);
      if (delayed) await interrupt(before);
      else await send(before);
      await send(refund);
      if (delayed) {
        assert.equal((await commentRows(refund.message.message_id)).length, 0);
        await recover(before);
      }
      await send(before);
      await send(refund);
      const row = await orderRow(order);
      const { incomeCells, paidDecision } = require("../src/order-report/model");
      const cells = incomeCells(row);
      const payment = await paymentOf(order);
      const applied = expected === "full" || expected === "partial";
      assert.equal(row.orderStatus, status);
      assert.equal(cells.total, total);
      assert.equal(cells.refunded, expected === "partial" ? amount : "");
      assert.deepEqual(payment, {
        paid: setup.includes("💳"), refund: applied ? expected : null, refundAmount: expected === "partial" ? amount : null,
      });
      const response = expected === "partial" ? [PAYMENT_REPLIES.partial(amount, total), PAYMENT_REPLIES.itemsChanged].join("\n")
        : ["full", "tooMuch"].includes(expected) ? PAYMENT_REPLIES[expected](total) : PAYMENT_REPLIES[expected];
      assert.deepEqual(answers(refund), [response]);
      const decision = paidDecision({ status, ...payment });
      if (expected === "notPaid") assert.equal(decision.value, "Перевірити");
      return { decision, units: cells.units, stock: await f.stock(order.at(1)), changes: (await changesOf(order)).length };
    };
    const immediate = await run(false);
    assert.deepEqual(await run(true), immediate);
  });
}

for (const [setup, prior, next, result] of [
  [["✅"], "🔄", "💸", { ...UNMARKED, refund: "full" }],
  [["💳"], "➖ 1", "💸", { ...PAID, refund: "full" }],
  [["✅"], "🔄", "💳", PAID],
  [["💳", "✅"], "🔄", "💸 10", { ...PAID, refund: "partial", refundAmount: 10 }],
  [["✅", "💸 25"], "👌", "💸 10", { ...UNMARKED, refund: "partial", refundAmount: 10 }],
  [["💳", "💸 25"], "➖ 1", "💸 ні", PAID],
  [["💳"], "➖ 1", "💳 ні", UNMARKED],
]) {
  test(`independent payment decision ${next} proceeds during ${prior} after ${setup.join(" ")}`, async () => {
    const order = await itemOrder([2, 2]);
    const { send, interrupt, recover } = orderWebhook(order);
    for (const text of setup) await send(say(order, text));
    const before = say(order, prior);
    await interrupt(before);
    await send(say(order, next));
    assert.deepEqual(await paymentOf(order), result);
    await recover(before);
    assert.deepEqual(await paymentOf(order), result);
  });
}

for (const denied of [false, true]) {
  test(`a numeric refund skips an already ${denied ? "denied" : "applied"} item command awaiting redelivery`, async () => {
    const order = await itemOrder([2, 2]);
    const { send, recover } = orderWebhook(order);
    await send(say(order, "💳"));
    const remove = say(order, "➖ 1");
    if (denied) remove.message.from.id = 502;
    await send(remove);
    const logs = captureErrorLogs(strapi);
    try {
      await failingReads(ORDER_UID, ({ select }) => select?.includes("statusCommentId"), () => send(remove, 500));
    } finally {
      logs.restore();
    }
    await send(say(order, "💸 220"));
    const payment = denied ? { ...PAID, refund: "partial", refundAmount: 220 } : { ...PAID, refund: "full" };
    assert.deepEqual(await paymentOf(order), payment);
    await recover(remove);
    assert.deepEqual(await paymentOf(order), payment);
  });
}

test("the local webhook rejects a lost status receipt and preserves a later admin decision", async (t) => {
  const order = await itemOrder([1]);
  const update = say(order, "❌");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  assert.equal(await postToWebhook(update), 500);
  assert.equal(await f.statusOf(order), PROCESSING);
  await f.updateOrder(order, { orderStatus: SHIPPED, statusChangedAt: null });
  assert.equal(await postToWebhook(update), 200);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
  assert.deepEqual(callsOf("setMessageReaction"), []);
});

test("the item change log, stock and command receipt roll back together before retry", async (t) => {
  const order = await itemOrder([1, 1]);
  const before = await snapshotOf(order);
  const update = say(order, "🚫 1");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.commandState?.outcome === "items");
  await assert.rejects(handler.handle(update), { retryable: true });
  assert.deepEqual(await snapshotOf(order), before);
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.equal(await handle(update, makeHandler()), "items");
  assert.equal((await changesOf(order)).length, 1);
  assert.deepEqual(await f.stock(order.at(1)), [0, 0, 0, 0]);
  assertThumbsUp(messageOf(update).message_id);
});

test("a fresh edit of the active status can cancel after an unrelated item change", async () => {
  const order = await itemOrder([1, 1]);
  const original = say(order, "👌");
  await handle(original);
  await handle(say(order, "➖ 2"));
  const edit = withMessage("comment-edit", {
    message_id: messageOf(original).message_id, message_thread_id: order.thread, text: "❌",
  });
  assert.equal(await handle(edit), "changed");
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(order.at(2)), [5, 5, 5, 5]);
});

test("an intervening same-second edit cannot undo the latest unchanged caption", async () => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(original).message_id, message_thread_id: order.thread, text: "📦",
  });
  await handle(edit);
  await handle({ ...edit, update_id: edit.update_id + 2 });
  const delayed = { update_id: edit.update_id + 1, edited_message: { ...edit.edited_message, text: "🚫" } };
  assert.equal(await handle(delayed), "note");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a failed status edit cannot override a later confirmation of the current status", async (t) => {
  const order = await itemOrder([1]);
  const original = say(order, "👌");
  await handle(original);
  const edit = withMessage("comment-edit", {
    message_id: messageOf(original).message_id, message_thread_id: order.thread, text: "🚫",
  });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextMark(t, (data) => data.statusSet === CANCELLED);
  await assert.rejects(handler.handle(edit), { retryable: true });
  const confirmation = say(order, "👌");
  confirmation.message.date = edit.edited_message.edit_date;
  confirmation.update_id = edit.update_id + 1;
  assert.equal(await handle(confirmation), "same");
  await assertStaleOnce(edit);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
});

test("a rejected refresh write rolls back the command, stock and receipt together", {
  skip: !process.env.STRAPI_TEST_PG_URL,
}, async (t) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  for (const [text, expected] of [["💳", "payment"], ["➖ 2 x1", "items"], ["👌", "changed"]]) {
    const order = await itemOrder();
    const update = say(order, text);
    const before = await snapshotOf(order);
    await f.db.raw(`create function reject_projection() returns trigger language plpgsql as
      $$ begin raise exception 'rejected at commit'; end $$`);
    await f.db.raw(`create constraint trigger reject_projection after insert or update on order_refreshes
      deferrable initially deferred for each row execute function reject_projection()`);
    try {
      await assert.rejects(handler.handle(update), { retryable: true });
      await settle();
      assert.deepEqual(await snapshotOf(order), before);
      assert.deepEqual(await paymentOf(order), UNMARKED);
      assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
      assert.equal((await commentRow(update.message.message_id)).statusSet, null);
      assert.deepEqual(callsOf("setMessageReaction"), []);
      assert.deepEqual(postEdits(), []);
    } finally {
      await f.db.raw("drop trigger reject_projection on order_refreshes");
      await f.db.raw("drop function reject_projection()");
    }
    client.calls.length = 0;
    assert.equal(await handle(update, makeHandler()), expected);
    assert.equal(await handle(update), "duplicate");
    assertThumbsUp(update.message.message_id);
    assert.equal(postEdits().length, 1);
  }
});

test("shutdown waits for the editor even after the webhook has returned", { timeout: 15000 }, async (t) => {
  const { startOrderRefreshes, stopOrderRefreshes } = require("../src/order-telegram/refresh-worker");
  const order = await postedOrder();
  const resume = Promise.withResolvers();
  const editing = Promise.withResolvers();
  const call = client.call;
  const worker = startOrderRefreshes(strapi);
  t.after(async () => { resume.resolve(); await stopOrderRefreshes(strapi); });
  await worker.tick();
  client.call = async (method, params) => {
    if (method === "editMessageText" && params.message_id === order.channelMessageId) {
      editing.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const http = fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": CONFIG.webhookSecret },
    body: JSON.stringify(say(order, "💳")),
  });
  await editing.promise;
  assert.equal((await http).status, 200);
  assert.deepEqual(await paymentOf(order), PAID);
  let stopped = false;
  const stop = stopOrderRefreshes(strapi).then(() => { stopped = true; });
  await new Promise((resolve) => setImmediate(resolve));
  const waited = !stopped;
  resume.resolve();
  await stop;
  assert.ok(waited);
  assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
  const post = await strapi.db.query(ORDER_POST_UID).findOne({ where: { channelMessageId: order.channelMessageId } });
  assert.ok(post.header.includes("💳"));
});

for (const refund of [false, true]) {
  test(`a ${refund ? "refund" : "payment"} reset protects the order until a fresh cancellation`, async () => {
    const order = await itemOrder([1]);
    await handle(say(order, "💳"));
    if (refund) await handle(say(order, "💸"));
    const cancel = { ...say(order, "❌"), update_id: 100006 };
    client.fail("getChatMember", new Error("offline"));
    await assert.rejects(makeHandler().handle(cancel), { retryable: true });
    client.fail("getChatMember", null);
    assert.equal(await handle({ ...say(order, refund ? "💸 ні" : "💳 ні"), update_id: 100007 }), "payment");
    await assertStaleOnce(cancel);
    assert.deepEqual(await paymentOf(order), refund ? PAID : UNMARKED);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(order.at(1)), [4, 4, 4, 4]);
    assert.equal(await handle({ ...say(order, "❌"), update_id: 100008 }), "changed");
    assert.deepEqual(await f.stock(order.at(1)), [5, 5, 5, 5]);
  });
}

for (const condition of ["held", "multiple", "replenished", "new base", "expired", "last line"]) {
  test(`a delayed supplier removal across positions respects shared inventory (${condition})`, async () => {
    const multiple = ["multiple", "replenished", "new base"].includes(condition);
    const order = await itemOrder(condition === "last line" ? [1] : multiple ? [1, 1, 1] : [1, 1]);
    const product = order.at(1);
    assert.equal(await handle(say(order, `➕ ${linkTo(product)}`)), "items");
    const earlier = say(order, multiple ? "🚫 1, 2" : "🚫 1");
    const later = say(order, `🚫 ${order.items.length + 1}`);
    const fresh = makeHandler({ now: () => new Date() });
    assert.equal(await handle(later, fresh), "items");
    const rows = () => f.products().where("document_id", product.documentId).orderBy("id");
    const state = () => rows().select("number_of", "stock_base", "restock_held_until");
    const variant = (await rows().first("id")).id;
    if (condition === "replenished") await rows().where("id", variant).update({ number_of: 9 });
    if (condition === "new base") await rows().where("id", variant).update({ stock_base: 9 });
    if (condition === "expired") await rows().where("id", variant).update({ restock_held_until: new Date(0) });
    const inventory = await state();
    const before = await snapshotOf(order);
    if (["multiple", "held"].includes(condition)) {
      assert.equal(await handle(earlier, makeHandler()), "items");
      assert.equal(await handle(earlier, makeHandler()), "duplicate");
      assert.deepEqual((await f.storedItems(order)).map((line) => line.position), [multiple ? 3 : 2]);
      const changes = (await changesOf(order)).filter(({ position }) => position === 1);
      assert.deepEqual(changes.map(({ stockEffect, stockBefore }) => [stockEffect, stockBefore]), [["consumed", 0]]);
      if (multiple) assert.deepEqual(await f.stock(order.at(2)), [0, 0, 0, 0]);
    } else {
      await assertStaleOnce(earlier);
      assert.deepEqual(await snapshotOf(order), before);
    }
    assert.deepEqual(await state(), inventory);
    assert.equal(await f.statusOf(order), PROCESSING);
  });
}

const waitForProductWaiter = async (pid) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await f.db.raw(
      "select pid from pg_stat_activity where datname = current_database() and ? = any(pg_blocking_pids(pid))", [pid]);
    if (rows.length) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
};

const whileLowerStockLocked = async (order, remove, update) => {
  const locked = Promise.withResolvers();
  const writer = f.db.transaction(async (trx) => {
    const lock = (product) => f.products().transacting(trx).where("composite_id", product.compositeId)
      .orderBy("id").forNoKeyUpdate().noWait().select("id");
    assert.equal((await lock(order.at(1))).length, 4);
    locked.resolve();
    const [{ pid }] = (await trx.raw("select pg_backend_pid() as pid")).rows;
    assert.ok(await waitForProductWaiter(pid));
    await update(trx, lock);
  });
  writer.catch(locked.reject);
  await locked.promise;
  try {
    return await remove();
  } finally {
    await writer;
  }
};

const removeBehindStockWriter = (order, earlier, update) =>
  whileLowerStockLocked(order, () => handle(earlier, makeHandler()), async (trx, lock) => {
    const higher = await lock(order.at(2));
    assert.equal(higher.length, 4);
    await update?.(trx, higher);
  });

for (const [scenario, sharedPosition, replenish] of [
  ["no shared product", null],
  ["lower key consumed", 1],
  ["higher key consumed", 2],
  ["higher key replenished", 2, true],
]) {
  test(`a delayed supplier removal follows a sorted stock writer (${scenario})`, {
    skip: !process.env.STRAPI_TEST_PG_URL,
  }, async () => {
    const order = await itemOrder([2, 2]);
    const shared = sharedPosition && order.at(sharedPosition);
    if (shared) assert.equal(await handle(say(order, `➕ ${linkTo(shared)}`)), "items");
    const earlier = say(order, "🚫 1 х1, 2 х1");
    if (shared) assert.equal(await handle(say(order, "🚫 3"), makeHandler({ now: () => new Date() })), "items");
    const hold = shared && await heldUntil(shared);

    const outcome = await removeBehindStockWriter(order, earlier, async (trx, higher) => {
      if (replenish) await trx("products").where("id", higher[0].id).update({ number_of: 9 });
    });
    if (replenish) {
      assert.equal(outcome, "stale");
      assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), [2, 2]);
      assert.deepEqual(await f.stock(order.at(1)), [3, 3, 3, 3]);
      assert.deepEqual(await heldUntil(order.at(1)), [null, null, null, null]);
      assert.deepEqual(await f.stock(shared), [9, 0, 0, 0]);
      assert.deepEqual(await heldUntil(shared), hold);
      assert.equal((await changesOf(order)).length, 2);
      return;
    }
    assert.equal(outcome, "items");
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), [1, 1]);
    for (const position of [1, 2]) assert.deepEqual(await f.stock(order.at(position)), [0, 0, 0, 0]);
    if (shared) assert.deepEqual(await heldUntil(shared), hold);
  });
}

test("a delayed supplier removal rechecks the legacy name after waiting for stock", {
  skip: !process.env.STRAPI_TEST_PG_URL,
}, async () => {
  const order = await itemOrder([2, 2]);
  const [lower, higher] = order.items;
  await f.orders().where("id", order.id).update({
    order: JSON.stringify([lower, { ...higher, compositeId: undefined }]),
  });
  assert.equal(await handle(say(order, `➕ ${linkTo(order.at(1))}`)), "items");
  const earlier = say(order, "🚫 1 х1, 2 х1");
  assert.equal(await handle(say(order, "🚫 3"), makeHandler({ now: () => new Date() })), "items");
  const outcome = await removeBehindStockWriter(order, earlier, (trx) =>
    trx("products").where("composite_id", higher.compositeId).update({ name: "Different product" }));
  assert.equal(outcome, "items");
  assert.deepEqual(await f.stock(order.at(2)), [3, 3, 3, 3]);
  assert.deepEqual(await heldUntil(order.at(2)), [null, null, null, null]);
  assert.equal((await changesOf(order)).find(({ position }) => position === 2).stockEffect, "unmatched");
});

const numericKeyRemoval = async (legacy) => {
  const products = [await f.catalog.coal(6), await f.catalog.coal(6)];
  const higher = String(products[0].odId) > String(products[1].odId) ? products[0] : products[1];
  higher.compositeId = String(higher.odId);
  await f.products().where("document_id", higher.documentId).update({ composite_id: higher.compositeId });
  const order = await postItemOrder(products, [2, 2]);
  assert.equal(order.items[1].compositeId, higher.compositeId);
  if (legacy) {
    await f.orders().where("id", order.id).update({
      order: JSON.stringify([order.items[0], { ...order.items[1], compositeId: undefined }]),
    });
  }
  const lower = order.at(1);
  assert.equal(await handle(say(order, `➕ ${linkTo(lower)}`)), "items");
  const earlier = say(order, "🚫 1 х1, 2 х1");
  assert.equal(await handle(say(order, "🚫 3"), makeHandler({ now: () => new Date() })), "items");
  await strapi.documents("api::product.product").unpublish({ documentId: higher.documentId, locale: "*" });
  assert.deepEqual(await f.stock(lower), [0, 0, 0, 0]);
  assert.deepEqual(await f.stock(higher), [4, 4]);
  return { order, lower, higher, earlier };
};

for (const scenario of ["stable", "before locking", "while waiting", "different name", "legacy odId with old key reused"]) {
  test(`a delayed supplier removal handles a numeric product key (${scenario})`, {
    skip: !process.env.STRAPI_TEST_PG_URL,
  }, async (t) => {
    const { resetOrderTelegramHandler, recoverIncomingOrders } = require("../src/order-telegram/webhook");
    resetOrderTelegramHandler(strapi);
    const legacy = scenario === "legacy odId with old key reused";
    const { order, lower, higher, earlier } = await numericKeyRemoval(legacy);
    const replacement = legacy && await f.catalog.coal(6);
    const { documentId, odId } = higher;
    const messageId = earlier.message.message_id;
    const inventory = (product) => f.products().where("document_id", product.documentId).orderBy("id")
      .select("number_of", "stock_base", "restock_held_until");
    const held = await inventory(lower);
    const untouched = await inventory(higher);
    const renamed = scenario === "different name";
    const assignSlug = async () => {
      const slug = `legacy-${odId}`;
      await strapi.documents("api::product.product").update({
        documentId, locale: "uk", data: { slug, ...(renamed && { name: "Other product" }) },
      });
      const key = `${odId}-${slug}`;
      assert.deepEqual((await f.rowsOf(documentId)).map((row) => row.composite_id), [key, key]);
      if (replacement) {
        await f.products().where("document_id", replacement.documentId).update({ composite_id: higher.compositeId });
      }
    };
    if (scenario === "before locking") await assignSlug();
    const during = scenario !== "stable" && scenario !== "before locking";
    const before = await snapshotOf(order);
    client.calls.length = 0;
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    const attempt = () => postToWebhook(earlier);
    const status = during ? await whileLowerStockLocked(order, attempt, assignSlug) : await attempt();
    await settle();
    assert.equal(status, during ? 500 : 200);
    assert.equal(callsOf("getChatMember").length, 1);
    const queued = () => f.db("order_incoming").where("message_id", messageId);
    if (during) {
      await assertUntouched(order, before);
      assert.deepEqual(await inventory(lower), held);
      assert.deepEqual(await inventory(higher), untouched);
      assert.equal((await commentRow(messageId)).commandState?.outcome, undefined);
      assert.equal(await queued().where({ deferred: true }).whereNotNull("payload").update({ ready_at: 0 }), 1);
      resetOrderTelegramHandler(strapi);
      await recoverIncomingOrders(strapi, order.id);
      await settle();
      assert.equal(callsOf("getChatMember").length, 2);
    }
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), [1, 1]);
    assert.deepEqual(await f.stock(higher), renamed ? [4, 4] : [0, 0]);
    assert.equal((await commentRow(messageId)).commandState.outcome, "items");
    assert.equal(await queued().first(), undefined);
    const applied = await inventory(higher);
    if (renamed) assert.deepEqual(applied, untouched);
    else assert.ok(applied.every((row) => row.stock_base === 0 && new Date(row.restock_held_until) > new Date()));
    const committed = await snapshotOf(order);
    assert.equal(await attempt(), 200);
    await settle();
    assert.deepEqual(await snapshotOf(order), committed);
    assertThumbsUp(messageId);
    assert.deepEqual(await inventory(lower), held);
    assert.deepEqual(await inventory(higher), applied);
    if (replacement) assert.deepEqual(await f.stock(replacement), [6, 6, 6, 6]);
    assert.deepEqual((await changesOf(order)).map(({ position, stockEffect, stockBefore }) =>
      [position, stockEffect, stockBefore]), [
      [3, "reserved", null], [3, "consumed", 3], [1, "consumed", 0],
      renamed ? [2, "unmatched", null] : [2, "consumed", 4],
    ]);
  });
}

test("a replacement published while a shared removal waits can replenish stock", {
  skip: !process.env.STRAPI_TEST_PG_URL,
}, async () => {
  const order = await itemOrder([1, 1]);
  const product = order.at(1);
  assert.equal(await handle(say(order, `➕ ${linkTo(product)}`)), "items");
  const earlier = say(order, "🚫 1");
  assert.equal(await handle(say(order, "🚫 3"), makeHandler({ now: () => new Date() })), "items");
  const before = await f.storedItems(order);
  const published = Promise.withResolvers();
  const release = Promise.withResolvers();
  const publishing = strapi.db.transaction(async ({ trx }) => {
    const { documentId } = product;
    await strapi.documents("api::product.product").publish({ documentId, locale: "uk" });
    const count = await f.products().transacting(trx).where({ document_id: documentId, locale: "uk" })
      .whereNotNull("published_at").update({ number_of: 9, stock_base: 9, restock_held_until: null });
    assert.equal(count, 1);
    published.resolve((await trx.raw("select pg_backend_pid() as pid")).rows[0].pid);
    await release.promise;
  });
  publishing.catch(published.reject);
  const pid = await published.promise;
  const removing = handle(earlier, makeHandler());
  let blocked = false;
  try {
    blocked = await waitForProductWaiter(pid);
  } finally {
    release.resolve();
    await publishing;
  }
  const outcome = await removing;
  assert.equal(blocked, true);
  assert.deepEqual((await f.stock(product)).sort(), [0, 0, 0, 9]);
  assert.equal(outcome, "stale");
  assert.deepEqual(await f.storedItems(order), before);
});
