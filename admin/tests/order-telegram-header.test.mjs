import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import {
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
  await f.updateOrder(order, { orderStatus: DONE, statusChangedBy: "Назар" });
  await settle();
  assert.equal(edits().length, 1);
  const header = edits()[0].params.text.split("\n", 1)[0];
  assert.ok(header.startsWith(`✅ ${DONE} · Назар`), header);
  assert.ok(!header.includes("адмінка"));
  assert.equal((await storedPost(order)).header, header);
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
