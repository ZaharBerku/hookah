import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import {
  CANCELLED,
  DONE,
  ORDER_UID,
  PROCESSING,
  SHIPPED,
  captureErrorLogs,
  createOrderFixtures,
} from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { ORDER_COMMENT_UID } = require("../src/order-telegram/content-types.js");
const { findPostByThread, registerOrderPosts } = require("../src/order-telegram/posts.js");
const { readOrderTelegramConfig } = require("../src/order-telegram/settings.js");
const { REPLIES } = require("../src/order-telegram/texts.js");
const { describeMessage, saveComment } = require("../src/order-telegram/comments.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");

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
const orderUpdates = [];

const newId = () => (nextId += 1);

const fakeClient = (members = { 501: "administrator", 502: "member" }) => {
  const calls = [];
  const failures = new Map();
  return {
    calls,
    fail: (method, error) => failures.set(method, error),
    async call(method, params) {
      calls.push({ method, params });
      const failure = failures.get(method);
      if (failure) throw failure;
      if (method === "getChatMember") {
        return { status: members[params.user_id] ?? "left", user: { id: params.user_id } };
      }
      return true;
    },
  };
};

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
  app = await startStrapi({ name: "order_telegram_handler" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  strapi.documents.use(async (context, next) => {
    if (context.uid === ORDER_UID && context.action === "update") {
      orderUpdates.push(context.params);
      if (failUpdate) throw failUpdate;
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

test("a comment ✅ ТТН 123 from an admin sets Виконано", async () => {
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
  assert.equal(comment.text, "✅ ТТН 123");
  assert.equal(Number(comment.authorId), 501);
  assert.equal(comment.authorName, "Олег");
  assert.equal(comment.anonymous, false);
  assert.equal(comment.media, null);
  assert.equal(comment.link, `https://t.me/c/1000000002/${messageId}?thread=${order.thread}`);
  assert.equal(new Date(comment.sentAt).getTime(), date * 1000);
  assert.equal(comment.editedAt, null);
  assert.equal(comment.summary, "14.12 15:30 Олег: ✅ ТТН 123");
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

test("a photo with caption ❌ відмова cancels the order and returns its stock", async () => {
  const order = await postedOrder();
  const reserved = await f.stock(order.coal);
  const update = commentOn(order, "photo-comment");

  assert.equal(await handle(update), "changed");

  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(order.coal), reserved.map((count) => count + 1));
  const comment = await commentRow(messageOf(update).message_id);
  assert.equal(comment.media, "photo");
  assert.equal(comment.text, "❌ відмова");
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
  assert.equal(comment.text, "✅ готово");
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
  const update = commentOn(order, "admin-comment", { text: "🔄 повертаємо" });
  const messageId = messageOf(update).message_id;

  assert.equal(await handle(update), "failed");
  assert.equal(await handle(update), "failed");

  await commentRow(messageId);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal(orderUpdates.length, 2);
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
  const latest = commentOn(order, "admin-reply");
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
    text: "❌ не той",
  });
  assert.equal(await handle(editOfOlder), "note");
  assert.equal(await f.statusOf(order), SHIPPED);
  const olderRow = await commentRow(olderId);
  assert.equal(olderRow.text, "❌ не той");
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
  const update = commentOn(order, "admin-comment", { text: "🔄 чекаємо оплату" });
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

test("an edit of the status comment from ✅ to 📦 changes the status", async () => {
  const order = await postedOrder();
  const update = commentOn(order, "admin-comment");
  const messageId = messageOf(update).message_id;
  assert.equal(await handle(update), "changed");
  client.calls.length = 0;

  const edit = withMessage("comment-edit", { message_id: messageId, message_thread_id: order.thread });
  assert.equal(await handle(edit), "changed");

  const row = await orderRow(order);
  assert.equal(row.orderStatus, SHIPPED);
  assert.equal(Number(row.statusCommentId), messageId);
  const comment = await commentRow(messageId);
  assert.equal(comment.text, "📦 ТТН 123, ще в дорозі");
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
  const update = commentOn(order, "admin-comment", { text: "🔄 клієнт передумав" });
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
  let outcome;
  try {
    outcome = await handle(update);
  } finally {
    logs.restore();
  }
  assert.equal(outcome, "failed");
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
    withMessage("admin-comment", { message_id: newId(), message_thread_id: orphanThread }),
    withMessage("admin-comment", { message_id: newId(), message_thread_id: newId() }),
    withMessage("admin-comment", { message_id: newId() }),
    commentOn(order, "other-chat"),
    commentOn(order, "service-message"),
    commentOn(order, "bot-comment"),
    { update_id: 1, channel_post: { message_id: newId(), chat: { id: CHANNEL_ID }, text: "✅" } },
  ];
  delete messageOf(updates[2]).message_thread_id;
  for (const update of updates) {
    assert.equal(await handle(update), "ignored", JSON.stringify(update));
    const message = messageOf(update);
    if (message) assert.deepEqual(await commentRows(message.message_id), []);
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(client.calls, []);
  assert.deepEqual(orderUpdates, []);
});

test("getChatMember is asked once for two comments of one user", async () => {
  const first = await postedOrder();
  const second = await postedOrder();
  assert.equal(await handle(commentOn(first, "admin-comment")), "changed");
  assert.equal(await handle(commentOn(second, "admin-reply")), "changed");
  assert.equal(callsOf("getChatMember").length, 1);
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
    text: "📦 відправили",
    media: null,
    link: "https://t.me/c/1000000002/15?thread=10",
    sentAt: new Date(anonymous.date * 1000),
    editedAt: null,
  });

  const photo = messageOf(fixture("photo-comment"));
  const described = describeMessage({ ...photo, document: { file_id: "doc" } }, GROUP_ID);
  assert.equal(described.media, "photo");
  assert.equal(described.text, "❌ відмова");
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
