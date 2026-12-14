import assert from "node:assert/strict";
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
const { ORDER_POST_UID } = require("../src/order-telegram/content-types.js");
const { registerOrderPosts } = require("../src/order-telegram/posts.js");
const { refreshOrderHeader } = require("../src/order-telegram/header.js");
const {
  orderTelegramClient,
  readOrderTelegramConfig,
} = require("../src/order-telegram/settings.js");

const CHANNEL_ID = -1001234567890;
const CONFIG = {
  botToken: "test-token",
  webhookSecret: "test-secret",
  channelId: String(CHANNEL_ID),
  groupId: "-1009876543210",
  publicUrl: "https://admin.example.test",
  timeoutMs: 1000,
};

let app;
let strapi;
let f;
let client;
let nextMessageId = 5000;

const fakeClient = () => {
  const calls = [];
  let failure = null;
  return {
    calls,
    failWith: (error) => (failure = error),
    async call(method, params) {
      calls.push({ method, params });
      if (failure) throw failure;
      return true;
    },
  };
};

before(async () => {
  app = await startStrapi({ name: "order_telegram_header" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

beforeEach(() => {
  strapi.config.set("order-telegram", { ...CONFIG });
  client = fakeClient();
  strapi.orderTelegramClient = client;
});
afterEach(() => {
  delete strapi.orderTelegramClient;
});

const settle = () => strapi.db.settleTransactionHooks();

const newOrder = async () => {
  const coal = await f.catalog.coal();
  return f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
};

const BODY = "\n👤 Client\n📞 +380000000000";

const postedOrder = async () => {
  const order = await newOrder();
  const messageId = (nextMessageId += 1);
  await registerOrderPosts(strapi, order.id, [
    { messageId, text: `🔄 ${PROCESSING}${BODY}` },
  ]);
  await settle();
  client.calls.length = 0;
  return { ...order, messageId };
};

const storedPost = async (order) =>
  strapi.db.query(ORDER_POST_UID).findOne({
    where: { order: { id: order.id } },
    orderBy: { part: "asc" },
  });

const edits = () =>
  client.calls.filter((call) => call.method === "editMessageText");

test("a status change in the admin edits the header", async () => {
  const order = await postedOrder();
  await strapi.documents(ORDER_UID).update({
    documentId: order.documentId,
    data: { orderStatus: DONE },
  });
  await settle();

  assert.equal(edits().length, 1);
  const [{ params }] = edits();
  assert.equal(params.chat_id, CHANNEL_ID);
  assert.equal(params.message_id, order.messageId);
  assert.equal(params.parse_mode, "HTML");
  assert.deepEqual(params.link_preview_options, { is_disabled: true });
  assert.ok(params.text.startsWith(`✅ ${DONE} · адмінка · `), params.text);
  assert.ok(params.text.endsWith(BODY));
  const header = params.text.split("\n", 1)[0];
  assert.match(header, / · \d{2}\.\d{2} \d{2}:\d{2}$/);

  const post = await storedPost(order);
  assert.equal(post.header, header);
  assert.equal(post.text, params.text);
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  assert.equal(row.statusChangedBy, "адмінка");
  assert.ok(row.statusChangedAt);
  assert.equal(row.statusCommentId, null);
});

test("an update that keeps the status does not call Telegram", async () => {
  const order = await postedOrder();
  await f.updateOrder(order, { orderStatus: PROCESSING });
  await f.updateOrder(order, { name: "Renamed" });
  await settle();
  assert.deepEqual(client.calls, []);
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  assert.equal(row.statusChangedBy, null);
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);
});

test("an order without a post is left alone", async () => {
  const order = await newOrder();
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  assert.equal(await refreshOrderHeader(strapi, order.id), "no-post");
  assert.deepEqual(client.calls, []);
});

test("an unconfigured bot changes nothing", async () => {
  const order = await postedOrder();
  delete strapi.orderTelegramClient;
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
  assert.equal(readOrderTelegramConfig(strapi).ready, false);
  assert.equal(orderTelegramClient(strapi), null);
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: DONE });
    await settle();
    assert.equal(await refreshOrderHeader(strapi, order.id), "off");
  } finally {
    logs.restore();
  }
  assert.deepEqual(logs.logged, []);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal((await storedPost(order)).header, `🔄 ${PROCESSING}`);
  assert.deepEqual(client.calls, []);
});

test("a refused edit does not fail the update", async () => {
  const order = await postedOrder();
  client.failWith(new Error("Telegram answered HTTP 400: Bad Request: message to edit not found"));
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: SHIPPED });
    await settle();
  } finally {
    logs.restore();
  }
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(edits().length, 1);
  assert.equal(logs.logged.length, 1);
  assert.match(String(logs.logged[0][0]), new RegExp(`order ${order.id}`, "i"));
  assert.match(logs.logged[0].map(String).join(" "), /message to edit not found/);
  assert.equal((await storedPost(order)).header, `🔄 ${PROCESSING}`);
});

test("a Telegram edit that never answers does not hold up the update", async () => {
  const order = await postedOrder();
  let edited;
  let answer;
  const asked = new Promise((resolve) => (edited = resolve));
  const pending = new Promise((resolve) => (answer = resolve));
  strapi.orderTelegramClient = {
    call(method) {
      if (method === "editMessageText") edited();
      return pending;
    },
  };
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("the update waited for Telegram")), 2000);
  });
  try {
    await Promise.race([
      strapi.documents(ORDER_UID).update({
        documentId: order.documentId,
        data: { orderStatus: SHIPPED },
      }),
      timeout,
    ]);
    await Promise.race([asked, timeout]);
  } finally {
    clearTimeout(timer);
    answer(true);
    await settle();
  }
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("message is not modified is treated as done", async () => {
  const order = await postedOrder();
  client.failWith(
    new Error("Telegram answered HTTP 400: Bad Request: message is not modified: specified new message content and reply markup are exactly the same")
  );
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: DONE });
    await settle();
  } finally {
    logs.restore();
  }
  assert.deepEqual(logs.logged, []);
  assert.equal(edits().length, 1);
  assert.equal((await storedPost(order)).header, edits()[0].params.text.split("\n", 1)[0]);
});

test("explicit author is kept", async () => {
  const order = await postedOrder();
  const at = new Date();
  await f.updateOrder(order, {
    orderStatus: DONE,
    statusChangedBy: "Назар",
    statusChangedAt: at.toISOString(),
    statusCommentId: 77,
  });
  await settle();
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  assert.equal(row.statusChangedBy, "Назар");
  assert.equal(new Date(row.statusChangedAt).getTime(), at.getTime());
  assert.equal(Number(row.statusCommentId), 77);
  assert.equal(edits().length, 1);
  const header = edits()[0].params.text.split("\n", 1)[0];
  assert.ok(header.startsWith(`✅ ${DONE} · Назар`), header);
  assert.ok(!header.includes("адмінка"));
  assert.equal((await storedPost(order)).header, header);
});

const OLD_STAMP = new Date("2026-01-02T03:04:00.000Z");

const stampedOrder = async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({
    status_changed_by: "Назар",
    status_changed_at: OLD_STAMP,
    status_comment_id: 4242,
  });
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  client.calls.length = 0;
  return order;
};

const stampOf = async (order) => {
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  return {
    by: row.statusChangedBy,
    at: row.statusChangedAt ? new Date(row.statusChangedAt).getTime() : null,
    commentId: row.statusCommentId === null ? null : Number(row.statusCommentId),
  };
};

const assertFreshAdminStamp = async (order, startedAt) => {
  const stamp = await stampOf(order);
  assert.equal(stamp.by, "адмінка");
  assert.ok(stamp.at >= startedAt - 1000, `stale time ${new Date(stamp.at).toISOString()}`);
  assert.equal(stamp.commentId, null);
};

test("a form echo of the previous stamp is restamped as the admin panel", async () => {
  const order = await stampedOrder();
  const startedAt = Date.now();
  await f.updateOrder(order, {
    orderStatus: SHIPPED,
    statusChangedBy: "Назар",
    statusChangedAt: OLD_STAMP.toISOString(),
    statusCommentId: 4242,
  });
  await settle();
  await assertFreshAdminStamp(order, startedAt);
  assert.equal(edits().length, 1);
  const header = edits()[0].params.text.split("\n", 1)[0];
  assert.ok(header.includes(" · адмінка · "), header);
  assert.ok(!header.includes("Назар"), header);
});

test("a stale form saved after a newer comment is restamped as the admin panel", async () => {
  const order = await postedOrder();
  const t0 = new Date(Date.now() - 120000);
  const t1 = new Date(Date.now() - 60000);
  await f.updateOrder(order, {
    orderStatus: SHIPPED,
    statusChangedBy: "Назар",
    statusChangedAt: t0.toISOString(),
    statusCommentId: 42,
  });
  const staleForm = { statusChangedBy: "Назар", statusChangedAt: t0.toISOString(), statusCommentId: 42 };
  await f.updateOrder(order, {
    orderStatus: DONE,
    statusChangedBy: "Олег",
    statusChangedAt: t1.toISOString(),
    statusCommentId: 99,
  });
  assert.deepEqual(await stampOf(order), { by: "Олег", at: t1.getTime(), commentId: 99 });
  await settle();
  client.calls.length = 0;

  const startedAt = Date.now();
  await f.updateOrder(order, { orderStatus: CANCELLED, ...staleForm });
  await settle();
  await assertFreshAdminStamp(order, startedAt);
  const header = edits()[0].params.text.split("\n", 1)[0];
  assert.ok(header.startsWith(`❌ ${CANCELLED} · адмінка · `), header);
});

test("an author without a time is not an explicit stamp", async () => {
  const order = await stampedOrder();
  const startedAt = Date.now();
  await f.updateOrder(order, { orderStatus: SHIPPED, statusChangedBy: "Олена" });
  await settle();
  await assertFreshAdminStamp(order, startedAt);
});

test("a form echo that keeps the status leaves the stamp alone", async () => {
  const order = await stampedOrder();
  await f.updateOrder(order, {
    orderStatus: PROCESSING,
    name: "Renamed",
    statusChangedBy: "Назар",
    statusChangedAt: OLD_STAMP.toISOString(),
    statusCommentId: 4242,
  });
  await settle();
  assert.deepEqual(await stampOf(order), {
    by: "Назар",
    at: OLD_STAMP.getTime(),
    commentId: 4242,
  });
  assert.deepEqual(client.calls, []);
});

test("a rolled-back status change sends no edit", async () => {
  const order = await postedOrder();
  const rollback = new Error("roll back");
  await assert.rejects(
    strapi.db.transaction(async () => {
      await f.updateOrder(order, { orderStatus: DONE });
      throw rollback;
    }),
    (error) => error === rollback
  );
  await settle();
  assert.deepEqual(client.calls, []);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("refreshes of one order run one at a time", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({
    status: SHIPPED,
    status_changed_by: "Назар",
    status_changed_at: new Date(),
  });
  const results = await Promise.all([
    refreshOrderHeader(strapi, order.id),
    refreshOrderHeader(strapi, order.id),
  ]);
  assert.deepEqual(results, ["updated", "unchanged"]);
  assert.equal(edits().length, 1);
});

test("an order with an unknown status is never refreshed", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({ status: null });
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);
});

test("an order with a status outside the list is never refreshed", async () => {
  const order = await postedOrder();
  await f.orders().where("id", order.id).update({ status: "Архів" });
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);
});

test("the config reads ids as numbers and is ready only when complete", () => {
  const config = readOrderTelegramConfig(strapi);
  assert.equal(config.channelId, CHANNEL_ID);
  assert.equal(config.groupId, -1009876543210);
  assert.equal(config.ready, true);
  for (const key of ["botToken", "webhookSecret", "channelId", "groupId", "publicUrl"]) {
    strapi.config.set("order-telegram", { ...CONFIG, [key]: "" });
    assert.equal(readOrderTelegramConfig(strapi).ready, false, key);
  }
  strapi.config.set("order-telegram", { ...CONFIG, channelId: "not-a-number" });
  assert.equal(readOrderTelegramConfig(strapi).channelId, null);
});
