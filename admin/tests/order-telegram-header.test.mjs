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
const { findPostByThread, registerOrderPosts } = require("../src/order-telegram/posts.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");
const { PostBodyError, refreshOrderHeader } = require("../src/order-telegram/header.js");
const {
  changeOrderItems,
  loadOrderView,
  orderAmounts,
} = require("../src/api/order/utils/order-item-changes.js");
const { patchPostTexts } = require("../src/order-telegram/post-body.js");
const { replaceHeader } = require("../src/order-telegram/status.js");
const { REASON } = require("../src/order-telegram/texts.js");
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
  let sendFailure = null;
  const failures = new Map();
  return {
    calls,
    failWith: (error) => (failure = error),
    failFor: (messageId, error) => failures.set(messageId, error),
    failAfterSending: (error) => (sendFailure = error),
    async call(method, params) {
      const call = { method, params };
      calls.push(call);
      if (failure) throw failure;
      if (failures.has(params?.message_id)) throw failures.get(params.message_id);
      if (method === "sendMessage") {
        call.result = { message_id: (nextMessageId += 1) };
        if (sendFailure) throw sendFailure;
        return call.result;
      }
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

const AT = new Date("2026-12-15T08:20:00.000Z");
const HEAD = `🔄 ${PROCESSING}`;
const SHIPPED_HEADER = `📦 ${SHIPPED} · Назар · 15.12 10:20`;
const CLIENT = "    👤 <b>Ім'я:</b> Client\n    ----------------------\n    🛒 <b>Замовлення:</b>";
const SEPARATOR = "\n                ---------------------- ----------------------\n";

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

const blocksOf = (items, from, to) =>
  items
    .slice(from, to)
    .map((item, index) => itemBlock(item, from + index + 1))
    .join(SEPARATOR);

const totalsOf = (items) => {
  const { amount, amountWithDiscount } = orderAmounts(items);
  return [
    "      ----------------------",
    `      💵 <b>Загальна сума:</b> ${amount} грн`,
    `      💵 <b>Загальна сума зі знижкою:</b> ${amountWithDiscount} грн`,
  ].join("\n");
};

const singlePost = (items, extra = []) =>
  [HEAD, CLIENT, ...extra, blocksOf(items, 0), totalsOf(items)].join("\n");

const splitPosts = (items) => [
  [HEAD, CLIENT, blocksOf(items, 0, 2)].join("\n"),
  [blocksOf(items, 2), totalsOf(items)].join("\n"),
];

let itemSequence = 0;
const itemOrder = async (quantities = [1, 3, 2]) => {
  const lines = [];
  for (const [index, quantity] of quantities.entries()) {
    itemSequence += 1;
    const product = await f.createProduct({
      name: `Header item ${itemSequence}`,
      ruName: `Товар ${itemSequence}`,
      price: 100 + index * 10,
      stock: 5,
    });
    lines.push({ compositeId: product.compositeId, quantity });
  }
  const order = await f.createOrder(lines);
  return { ...order, items: await f.storedItems(order) };
};

const postTexts = async (order, texts) => {
  const ids = texts.map(() => (nextMessageId += 1));
  await registerOrderPosts(
    strapi,
    order.id,
    texts.map((text, index) => ({ messageId: ids[index], text }))
  );
  await settle();
  client.calls.length = 0;
  return ids;
};

let commentId = 9000;
const changeBy = () => ({
  authorName: "Nazar",
  authorId: 42,
  commentMessageId: (commentId += 1),
  at: AT,
});
const removeLines = (order, reason, lines) =>
  changeOrderItems(strapi, order.id, { kind: "remove", reason, lines }, changeBy());
const restoreLines = (order, lines) =>
  changeOrderItems(strapi, order.id, { kind: "restore", reason: null, lines }, changeBy());

const orderColumn = (attribute) =>
  strapi.db.metadata.get(ORDER_UID).attributes[attribute].columnName;

const stampStatus = (order, status, cancelReason = null) =>
  f
    .orders()
    .where("id", order.id)
    .update({
      [orderColumn("orderStatus")]: status,
      [orderColumn("statusChangedBy")]: "Назар",
      [orderColumn("statusChangedAt")]: AT,
      [orderColumn("cancelReason")]: cancelReason,
    });

const storedPosts = (order) =>
  strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: order.id } },
    orderBy: [{ part: "asc" }],
  });

const patchedTexts = async (order, bases, header) => {
  const patched = patchPostTexts(bases, await loadOrderView(strapi, order.id));
  assert.ok(patched, "the test post texts must line up with the order");
  return patched.map((text, index) => (index === 0 ? replaceHeader(text, header) : text));
};

const editOf = (messageId, text) => ({
  chat_id: CHANNEL_ID,
  message_id: messageId,
  text,
  parse_mode: "HTML",
  link_preview_options: { is_disabled: true },
});

test("a cancelled order shows the cancel reason in the header", async () => {
  const order = await postedOrder();
  await stampStatus(order, CANCELLED, REASON.supplierOut);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const header = `❌ ${CANCELLED} · немає у постачальника · Назар · 15.12 10:20`;
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(order.messageId, `${header}${BODY}`)]
  );
  const post = await storedPost(order);
  assert.equal(post.header, header);
  assert.equal(post.text, `${header}${BODY}`);

  client.calls.length = 0;
  await stampStatus(order, CANCELLED, null);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.equal(edits()[0].params.text, `❌ ${CANCELLED} · Назар · 15.12 10:20${BODY}`);
});

test("a removal rewrites the post body under the current header and stores the base text", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items);
  const [messageId] = await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: 1 }]);
  await removeLines(order, REASON.supplierOut, [{ position: 1, quantity: null }]);

  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [expected] = await patchedTexts(order, [base], HEAD);
  assert.ok(expected.startsWith(`${HEAD}\n`));
  assert.ok(expected.includes(`<s><b>Назва:</b> ${order.items[0].name}</s>`), expected);
  assert.ok(expected.includes("<b>Кількість:</b> 2 (було 3, ➖ клієнт відмовився)"), expected);
  assert.deepEqual(
    client.calls.map((call) => call.method),
    ["editMessageText"]
  );
  assert.deepEqual(edits()[0].params, editOf(messageId, expected));
  const [row] = await storedPosts(order);
  assert.equal(row.text, expected);
  assert.equal(row.baseText, base);
  assert.equal(row.header, HEAD);
});

test("a second refresh of a patched post makes no Telegram call", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items);
  await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 3, quantity: null }]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [before] = await storedPosts(order);
  client.calls.length = 0;

  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);
  const [after] = await storedPosts(order);
  assert.equal(after.text, before.text);
  assert.equal(after.baseText, base);
});

test("a restore brings the post back to its base text under the current header", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items);
  const [messageId] = await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: null }]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.notEqual((await storedPosts(order))[0].text, base);
  client.calls.length = 0;

  await restoreLines(order, [{ position: 2, quantity: null }]);
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const expected = replaceHeader(base, SHIPPED_HEADER);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(messageId, expected)]
  );
  const [row] = await storedPosts(order);
  assert.equal(row.text, expected);
  assert.equal(row.baseText, base);
  assert.equal(row.header, SHIPPED_HEADER);
});

test("a two-post order edits only the posts whose text changed", async () => {
  const order = await itemOrder();
  const bases = splitPosts(order.items);
  const [first, second] = await postTexts(order, bases);
  await removeLines(order, REASON.supplierOut, [{ position: 3, quantity: null }]);

  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const expected = await patchedTexts(order, bases, HEAD);
  assert.equal(expected[0], bases[0]);
  assert.notEqual(expected[1], bases[1]);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(second, expected[1])]
  );
  let rows = await storedPosts(order);
  assert.deepEqual(
    rows.map((row) => [row.part, row.text, row.baseText]),
    [
      [1, bases[0], null],
      [2, expected[1], bases[1]],
    ]
  );

  client.calls.length = 0;
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const withHeader = replaceHeader(bases[0], SHIPPED_HEADER);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(first, withHeader)]
  );
  rows = await storedPosts(order);
  assert.deepEqual(
    rows.map((row) => [row.part, row.text, row.header]),
    [
      [1, withHeader, SHIPPED_HEADER],
      [2, expected[1], null],
    ]
  );
});

test("posts are edited in part order and a Telegram failure stops the refresh", async () => {
  const order = await itemOrder();
  const bases = splitPosts(order.items);
  const [first, second] = await postTexts(order, bases);
  await removeLines(order, REASON.clientRefused, [{ position: 1, quantity: null }]);

  const refused = new Error("Telegram answered HTTP 400: Bad Request: message to edit not found");
  client.failWith(refused);
  await assert.rejects(refreshOrderHeader(strapi, order.id), (error) => error === refused);
  assert.deepEqual(
    edits().map((call) => call.params.message_id),
    [first]
  );
  assert.deepEqual(
    (await storedPosts(order)).map((row) => [row.text, row.baseText]),
    [
      [bases[0], null],
      [bases[1], null],
    ]
  );

  client.failWith(null);
  client.calls.length = 0;
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const expected = await patchedTexts(order, bases, HEAD);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(first, expected[0]), editOf(second, expected[1])]
  );
});

test("a body edit answered with message is not modified is stored", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items);
  await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: 1 }]);
  client.failWith(new Error("Telegram answered HTTP 400: Bad Request: message is not modified"));
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [expected] = await patchedTexts(order, [base], HEAD);
  const [row] = await storedPosts(order);
  assert.equal(row.text, expected);
  assert.equal(row.baseText, base);
});

test("an over-long edit drops original values and moves totals when the body still does not fit", async () => {
  const order = await itemOrder();
  const padding = "    📝 <b>Коментар:</b> ";
  const unpadded = singlePost(order.items, [padding]);
  const room = 4090 - replaceHeader(unpadded, SHIPPED_HEADER).length;
  const base = singlePost(order.items, [padding + "x".repeat(room)]);
  const headerOnly = replaceHeader(base, SHIPPED_HEADER);
  assert.equal(headerOnly.length, 4090);
  const [messageId] = await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: 1 }]);
  await stampStatus(order, SHIPPED);
  const [patched] = await patchedTexts(order, [base], SHIPPED_HEADER);
  assert.ok(patched.length > 4096, String(patched.length));

  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [{ params }] = edits();
  assert.equal(params.message_id, messageId);
  assert.ok(params.text.length <= 4096);
  assert.match(params.text, /Кількість:<\/b> 2 \(➖ клієнт відмовився\)/);
  assert.doesNotMatch(params.text, /було|Загальна сума/);
  const [row, continuation] = await storedPosts(order);
  assert.equal(row.header, SHIPPED_HEADER);
  assert.equal(row.baseText, base);
  assert.match(continuation.text, /Загальна сума:<\/b> 560 грн/);
});

test("texts that do not line up keep the bodies, refresh the header and fail", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items.map((item) => ({ ...item, quantity: item.quantity + 4 })));
  const [messageId] = await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: 1 }]);
  await stampStatus(order, SHIPPED);

  await assert.rejects(
    refreshOrderHeader(strapi, order.id),
    (error) => error instanceof PostBodyError && /line up/i.test(error.message)
  );
  const headerOnly = replaceHeader(base, SHIPPED_HEADER);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(messageId, headerOnly)]
  );
  const [row] = await storedPosts(order);
  assert.equal(row.text, headerOnly);
  assert.equal(row.baseText, null);
});

test("an unchanged two-post order edits only the header of the first post", async () => {
  const order = await itemOrder();
  const bases = splitPosts(order.items);
  const [first] = await postTexts(order, bases);
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(first, replaceHeader(bases[0], SHIPPED_HEADER))]
  );
  assert.deepEqual(
    (await storedPosts(order)).map((row) => [row.text, row.baseText, row.header]),
    [
      [replaceHeader(bases[0], SHIPPED_HEADER), null, SHIPPED_HEADER],
      [bases[1], null, null],
    ]
  );
  client.calls.length = 0;
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);
});

test("a failure on a later part keeps the earlier part updated", async () => {
  const order = await itemOrder();
  const bases = splitPosts(order.items);
  const [first, second] = await postTexts(order, bases);
  await removeLines(order, REASON.clientRefused, [{ position: 1, quantity: null }]);
  const expected = await patchedTexts(order, bases, HEAD);
  assert.notEqual(expected[0], bases[0]);
  assert.notEqual(expected[1], bases[1]);

  const refused = new Error("Telegram answered HTTP 400: Bad Request: message to edit not found");
  client.failFor(second, refused);
  await assert.rejects(refreshOrderHeader(strapi, order.id), (error) => error === refused);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(first, expected[0]), editOf(second, expected[1])]
  );
  assert.deepEqual(
    (await storedPosts(order)).map((row) => [row.part, row.text, row.baseText, row.header]),
    [
      [1, expected[0], bases[0], HEAD],
      [2, bases[1], null, null],
    ]
  );
});

test("a legacy first post with a newer header is patched from its stored text", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items);
  const [messageId] = await postTexts(order, [base]);
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const legacy = replaceHeader(base, SHIPPED_HEADER);
  const [stored] = await storedPosts(order);
  assert.deepEqual([stored.text, stored.baseText], [legacy, null]);
  client.calls.length = 0;

  await removeLines(order, REASON.supplierOut, [{ position: 2, quantity: 1 }]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [expected] = await patchedTexts(order, [legacy], SHIPPED_HEADER);
  assert.ok(expected.startsWith(`${SHIPPED_HEADER}\n`));
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(messageId, expected)]
  );
  const [row] = await storedPosts(order);
  assert.deepEqual([row.text, row.baseText, row.header], [expected, legacy, SHIPPED_HEADER]);
});

const orderWithoutFirstPart = async (bodyOf) => {
  const owner = await newOrder();
  const order = await itemOrder();
  const shared = (nextMessageId += 1);
  const own = (nextMessageId += 1);
  await registerOrderPosts(strapi, owner.id, [{ messageId: shared, text: `${HEAD}${BODY}` }]);
  const body = bodyOf(order.items);
  await registerOrderPosts(strapi, order.id, [
    { messageId: shared, text: `${HEAD}\nshared` },
    { messageId: own, text: body },
  ]);
  await settle();
  client.calls.length = 0;
  const rows = await storedPosts(order);
  assert.deepEqual(
    rows.map((row) => [row.part, Number(row.channelMessageId)]),
    [[2, own]]
  );
  return { order, own, body };
};

test("an order without a first part gets no header but its bodies are patched", async () => {
  const { order, own, body } = await orderWithoutFirstPart((items) =>
    [blocksOf(items, 0), totalsOf(items)].join("\n")
  );
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);

  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: null }]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [expected] = patchPostTexts([body], await loadOrderView(strapi, order.id));
  assert.notEqual(expected, body);
  assert.ok(expected.startsWith(blocksOf(order.items, 0, 1)), expected);
  assert.deepEqual(
    edits().map((call) => call.params),
    [editOf(own, expected)]
  );
  const [row] = await storedPosts(order);
  assert.deepEqual([row.text, row.baseText, row.header], [expected, body, null]);
});

test("an order without a first part whose body does not line up fails without edits", async () => {
  const { order } = await orderWithoutFirstPart((items) =>
    [blocksOf(items.map((item) => ({ ...item, quantity: item.quantity + 4 })), 0), totalsOf(items)].join("\n")
  );
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: null }]);
  await stampStatus(order, SHIPPED);
  await assert.rejects(
    refreshOrderHeader(strapi, order.id),
    (error) => error instanceof PostBodyError && /line up/i.test(error.message)
  );
  assert.deepEqual(client.calls, []);
});

test("a queued refresh logs a post body failure as it is", async () => {
  const order = await itemOrder();
  const base = singlePost(order.items.map((item) => ({ ...item, quantity: item.quantity + 4 })));
  const [messageId] = await postTexts(order, [base]);
  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: 1 }]);
  const logs = captureErrorLogs(strapi);
  try {
    await f.updateOrder(order, { orderStatus: SHIPPED });
    await settle();
  } finally {
    logs.restore();
  }
  assert.deepEqual(
    edits().map((call) => call.params.message_id),
    [messageId]
  );
  assert.equal(logs.logged.length, 1);
  const logged = logs.logged[0].map(String).join(" ");
  assert.match(logged, new RegExp(`^Order ${order.id} post bodies were not refreshed: .*line up`));
  assert.doesNotMatch(logged, /header was not refreshed/);
});

const addItem = (order, item, quantity = 1) => changeOrderItems(strapi, order.id, {
  kind: "add",
  lines: [{ compositeId: item.compositeId, odId: item.odId, quantity }],
}, changeBy());

test("added lines move from inline to a registered continuation and later edits reuse it", async () => {
  const order = await itemOrder([1]);
  const base = singlePost(order.items, ["x".repeat(3930 - singlePost(order.items).length)]);
  await postTexts(order, [base]);
  const [item] = order.items;
  assert.equal((await addItem(order, item)).outcome, "changed");
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.equal(client.calls.filter((call) => call.method === "sendMessage").length, 0);
  assert.match(edits()[0].params.text, /2️⃣ .*➕ додано/);
  client.calls.length = 0;

  assert.equal((await addItem(order, item, 2)).outcome, "changed");
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [continuation] = client.calls.filter((call) => call.method === "sendMessage");
  assert.equal(continuation.params.chat_id, CHANNEL_ID);
  assert.match(continuation.params.text, /2️⃣ .*➕ додано/);
  assert.match(continuation.params.text, /3️⃣ .*➕ додано/);
  assert.doesNotMatch(edits()[0].params.text, /➕ додано/);
  assert.match(edits()[0].params.text, /400 грн \(було 100\)/);
  const posts = await storedPosts(order);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].part, 2);
  assert.equal(posts[1].baseText, "");
  assert.equal(Number(posts[1].channelMessageId), continuation.result.message_id);

  client.calls.length = 0;
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.deepEqual(client.calls, []);

  await removeLines(order, REASON.clientRefused, [{ position: 2, quantity: null }]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const edit = edits().find((call) => call.params.message_id === continuation.result.message_id);
  assert.match(edit.params.text, /2️⃣ <s>.*<\/s>.*➕ додано/);
  assert.equal((await storedPosts(order)).length, 2);
});

test("a full original totals part moves the added block and new totals together", async () => {
  const order = await itemOrder([1]);
  const [first, summary] = [[HEAD, CLIENT, blocksOf(order.items, 0)].join("\n"), totalsOf(order.items)];
  const totalsPart = "x".repeat(4095 - summary.length) + "\n" + summary;
  const [, totalsId] = await postTexts(order, [first, totalsPart]);
  const product = await f.createProduct({ name: "Additional item", price: 900 });
  assert.equal((await addItem(order, product)).outcome, "changed");

  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const sent = client.calls.find((call) => call.method === "sendMessage");
  assert.match(sent.params.text, /2️⃣ .*➕ додано/);
  assert.match(sent.params.text, /Загальна сума:<\/b> 1000 грн/);
  assert.match(sent.params.text, /Загальна сума зі знижкою:<\/b> 1000 грн/);
  assert.doesNotMatch(sent.params.text, /було/);
  assert.deepEqual(edits().map((call) => call.params.message_id), [totalsId]);
  assert.doesNotMatch(edits()[0].params.text, /Загальна сума/);
  assert.ok(client.calls.every(({ params }) => params.text.length <= 4096));
});

test("a separate original totals part keeps both totals when the addition fits there", async () => {
  const order = await itemOrder([1]);
  const [, totalsId] = await postTexts(order, [
    [HEAD, CLIENT, blocksOf(order.items, 0)].join("\n"),
    totalsOf(order.items),
  ]);
  assert.equal((await addItem(order, order.items[0])).outcome, "changed");
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.equal(client.calls.length, 1);
  assert.equal(edits()[0].params.message_id, totalsId);
  assert.match(edits()[0].params.text, /2️⃣ .*➕ додано/);
  assert.match(edits()[0].params.text, /Загальна сума:<\/b> 200 грн/);
  assert.match(edits()[0].params.text, /Загальна сума зі знижкою:<\/b> 200 грн/);
});

test("a stale continuation without a delivery or forward is sent again and the original parts are refreshed", async () => {
  const order = await itemOrder([1]);
  const first = [HEAD, CLIENT, blocksOf(order.items, 0)].join("\n");
  const summary = totalsOf(order.items);
  const totalsPart = "x".repeat(4095 - summary.length) + "\n" + summary;
  const [firstId, totalsId] = await postTexts(order, [first, totalsPart]);
  const product = await f.createProduct({ name: "Additional item", price: 900 });
  assert.equal((await addItem(order, product)).outcome, "changed");

  client.failWith(new Error("Telegram connection failed"));
  await assert.rejects(refreshOrderHeader(strapi, order.id), /connection failed/);
  client.failWith(null);
  const sends = () => client.calls.filter(({ method }) => method === "sendMessage");
  const [, , claim] = await storedPosts(order);
  assert.equal(claim.channelMessageId, null);
  assert.match(claim.text, /Загальна сума:<\/b> 1000 грн/);
  assert.equal(sends()[0].result, undefined);
  await assert.rejects(refreshOrderHeader(strapi, order.id), /already has a delivery claim/);
  assert.equal(sends().length, 1);

  const staleAt = new Date(Date.now() - 3 * 60 * 1000);
  await strapi.db.connection("order_posts").where("id", claim.id).update({
    created_at: staleAt,
    updated_at: staleAt,
  });
  assert.equal((await addItem(order, product)).outcome, "changed");
  await stampStatus(order, SHIPPED);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");

  assert.equal(sends().length, 2);
  const [, sent] = sends();
  assert.equal(sent.params.text.split("\n")[0], `🛒 <b>Замовлення № ${order.id} · частина 3</b>`);
  assert.match(sent.params.text, /Загальна сума:<\/b> 1900 грн/);
  assert.deepEqual(edits().map(({ params }) => params.message_id), [firstId, totalsId]);
  assert.ok(edits()[0].params.text.startsWith(SHIPPED_HEADER));
  assert.doesNotMatch(edits()[1].params.text, /Загальна сума/);
  const posts = await storedPosts(order);
  assert.equal(posts.length, 3);
  const finished = posts[2];
  assert.equal(finished.id, claim.id);
  assert.equal(new Date(finished.createdAt).getTime(), staleAt.getTime());
  assert.ok(new Date(finished.updatedAt) > staleAt);
  assert.equal(Number(finished.channelMessageId), sent.result.message_id);
  assert.equal(finished.text, sent.params.text);
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
});

for (const failure of ["Telegram timeout", "database write failure"]) {
  test(`a continuation survives a ${failure} and recovers from its automatic forward`, async () => {
    const order = await itemOrder([1]);
    const base = singlePost(order.items, ["x".repeat(4060 - singlePost(order.items).length)]);
    await postTexts(order, [base]);
    await addItem(order, order.items[0]);
    const failedWrite = failure === "database write failure";
    const db = strapi.db.connection;
    if (failedWrite) {
      await db.raw(`alter table order_posts add constraint test_continuation_write
        check (part <> 2 or channel_message_id is null) not valid`);
    } else {
      client.failAfterSending(new Error("Telegram request timed out"));
    }
    try {
      await assert.rejects(refreshOrderHeader(strapi, order.id),
        failedWrite ? /test_continuation_write/ : /request timed out/);
    } finally {
      if (failedWrite) await db.raw("alter table order_posts drop constraint test_continuation_write");
      client.failAfterSending(null);
    }
    const [first, claim] = await storedPosts(order);
    assert.equal(first.text, base);
    assert.equal(claim.channelMessageId, null);
    await assert.rejects(refreshOrderHeader(strapi, order.id), /already has a delivery claim/);
    const sends = () => client.calls.filter(({ method }) => method === "sendMessage");
    assert.equal(sends().length, 1);

    const config = readOrderTelegramConfig(strapi);
    const handler = createUpdateHandler(strapi, { client, config });
    const sent = sends()[0];
    const channelMessageId = sent.result.message_id;
    const threadMessageId = (nextMessageId += 1);
    assert.equal(await handler.handle({ message: {
      chat: { id: config.groupId },
      message_id: threadMessageId,
      text: sent.params.text.replace(/<\/?b>/g, ""),
      is_automatic_forward: true,
      forward_origin: { chat: { id: CHANNEL_ID }, message_id: channelMessageId },
    } }), "thread");

    assert.equal(sends().length, 1);
    assert.deepEqual(await findPostByThread(strapi, threadMessageId), { id: claim.id, orderId: order.id, part: 2 });
    const [updated, finished] = await storedPosts(order);
    assert.match(updated.text, /Загальна сума:<\/b> 200 грн/);
    assert.equal(Number(finished.channelMessageId), channelMessageId);
    assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  });
}
