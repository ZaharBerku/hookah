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
const { updateOrderStatus } = require("../src/api/order/utils/order-status");
const { ORDER_POST_UID, ORDER_REFRESH_UID } = require("../src/order-telegram/content-types.js");
const { findPostByThread, registerOrderPosts } = require("../src/order-telegram/posts.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");
const { PostBodyError, refreshOrderHeader } = require("../src/order-telegram/header.js");
const { TelegramError } = require("../src/supplier-watch/telegram");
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

test("a trusted transition keeps its explicit author", async () => {
  const order = await postedOrder();
  const at = new Date();
  await updateOrderStatus(strapi, order, {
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

test("a stale form saved after a newer comment requires a reload without changing the header", async () => {
  const order = await stampedOrder();
  const staleForm = { statusChangedBy: "Назар", statusChangedAt: OLD_STAMP.toISOString(), statusCommentId: 4242 };
  await updateOrderStatus(strapi, order, {
    orderStatus: DONE, statusChangedBy: "Oleh", statusChangedAt: new Date(), statusCommentId: 4243,
  });
  await settle();
  const current = await stampOf(order);
  assert.equal(current.commentId, 4243);
  client.calls.length = 0;
  await assert.rejects(f.updateOrder(order, { orderStatus: CANCELLED, ...staleForm }), /reload/i);
  await settle();
  assert.equal(await f.statusOf(order), DONE);
  assert.deepEqual(await stampOf(order), current);
  assert.deepEqual(edits(), []);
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
  assert.equal(await jobs(order).first(), undefined);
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
  const order = await itemOrder();
  const own = (nextMessageId += 1);
  const body = bodyOf(order.items);
  await registerOrderPosts(strapi, order.id, [{ messageId: own, text: body }], { firstPart: 2 });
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

test("a stale continuation needs confirmation of non-delivery before another send", async () => {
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
  await assert.rejects(refreshOrderHeader(strapi, order.id), /already has a delivery claim/);
  const headerOnly = replaceHeader(first, SHIPPED_HEADER);
  assert.deepEqual(edits().map(({ params }) => params), [editOf(firstId, headerOnly)]);
  const [updated, totals, blocked] = await storedPosts(order);
  assert.deepEqual([updated.header, updated.text, updated.baseText], [SHIPPED_HEADER, headerOnly, null]);
  assert.equal(totals.text, totalsPart);
  assert.equal(blocked.channelMessageId, null);
  await assert.rejects(refreshOrderHeader(strapi, order.id, {
    retryMissing: { id: claim.id, claimedAt: claim.updatedAt },
  }), /already has a delivery claim/);
  assert.equal(sends().length, 1);
  assert.equal(await refreshOrderHeader(strapi, order.id, {
    retryMissing: { id: claim.id, claimedAt: staleAt },
  }), "updated");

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
    await settle();

    assert.equal(sends().length, 1);
    assert.deepEqual(await findPostByThread(strapi, threadMessageId), { id: claim.id, orderId: order.id, part: 2 });
    const [updated, finished] = await storedPosts(order);
    assert.match(updated.text, /Загальна сума:<\/b> 200 грн/);
    assert.equal(Number(finished.channelMessageId), channelMessageId);
    assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  });
}

const jobs = (order) => f.db("order_refreshes").where({ order_id: order.id });
const worker = () => require("../src/order-telegram/refresh-worker.js");
const due = async (order) => {
  assert.equal(await jobs(order).update({ ready_at: 0 }), 1);
};
const replaceWorker = () => Object.create(strapi);

test("a lost continuation updates the known header and keeps the late edit correction", async (t) => {
  const order = await itemOrder([1]);
  const base = singlePost(order.items, ["x".repeat(4060 - singlePost(order.items).length)]);
  const [id] = await postTexts(order, [base]);
  const log = captureErrorLogs(strapi);
  t.after(log.restore);
  await stampStatus(order, SHIPPED);
  client.failWith(new TelegramError("edit timed out"));
  await assert.rejects(refreshOrderHeader(strapi, order.id), /edit timed out/);
  client.failWith(null);
  await addItem(order, order.items[0]);
  await stampStatus(order, DONE);
  const timeout = new TelegramError("send timed out");
  client.failAfterSending(timeout);
  await assert.rejects(refreshOrderHeader(strapi, order.id),
    (error) => error instanceof PostBodyError && error.cause === timeout);
  const [post, claim] = await storedPosts(order);
  assert.ok(post.header.includes(DONE));
  assert.equal(post.text, replaceHeader(base, post.header));
  assert.equal(post.baseText, null);
  assert.equal(claim.channelMessageId, null);
  assert.deepEqual(edits().at(-1).params, editOf(id, post.text));
  await assert.rejects(refreshOrderHeader(strapi, order.id), /already has a delivery claim/);
  assert.equal(edits().length, 2);
  const correction = await jobs(order).first();
  assert.ok(correction.ready_at > Date.now());
  t.mock.timers.enable({ apis: ["Date"], now: Number(correction.ready_at) + 1 });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.deepEqual(edits().slice(1).map(({ params }) => params), [editOf(id, post.text), editOf(id, post.text)]);
  assert.equal(client.calls.filter(({ method }) => method === "sendMessage").length, 1);
  assert.equal(await jobs(order).first(), undefined);
});

test("a header fallback skips a timed-out continuation without a cached body until its layout is known", async () => {
  const order = await itemOrder([1]);
  const base = singlePost(order.items, ["x".repeat(4060 - singlePost(order.items).length)]);
  const [firstId] = await postTexts(order, [base]);
  await addItem(order, order.items[0]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [first, continuation] = await storedPosts(order);
  const row = (post) => f.db("order_posts").where("id", post.id);
  await row(continuation).update({ text: null });
  client.failWith(new TelegramError("edit timed out"));
  await assert.rejects(refreshOrderHeader(strapi, order.id), /edit timed out/);
  client.failWith(null);
  client.calls.length = 0;
  await row(first).update({ base_text: "missing item lines" });
  await stampStatus(order, SHIPPED);
  await assert.rejects(refreshOrderHeader(strapi, order.id), PostBodyError);
  assert.deepEqual(edits().map(({ params }) => params), [editOf(firstId, replaceHeader(first.text, SHIPPED_HEADER))]);
  assert.equal((await storedPosts(order))[1].text, null);
  await row(first).update({ base_text: base });
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.equal((await storedPosts(order))[1].text, continuation.text);
  assert.equal(client.calls.filter(({ method }) => method === "sendMessage").length, 0);
});

test("a failed fallback edit retries the header with the last published body without resending", async (t) => {
  const order = await itemOrder([1]);
  const base = singlePost(order.items, ["x".repeat(3930 - singlePost(order.items).length)]);
  const [id] = await postTexts(order, [base]);
  await addItem(order, order.items[0]);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const previous = await storedPost(order);
  assert.notEqual(previous.text, base);
  await addItem(order, order.items[0], 2);
  await stampStatus(order, SHIPPED);
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const failed = new Error("edit failed");
  client.failAfterSending(new TelegramError("ambiguous delivery", 502));
  client.failFor(id, failed);
  await assert.rejects(refreshOrderHeader(strapi, order.id), (error) => error === failed);
  const [unchanged, claim] = await storedPosts(order);
  assert.equal(unchanged.text, previous.text);
  assert.equal(claim.channelMessageId, null);
  const next = replaceWorker();
  next.orderTelegramClient = fakeClient();
  await due(order);
  await worker().recoverOrderRefreshes(next, order.id);
  const expected = replaceHeader(previous.text, SHIPPED_HEADER);
  assert.deepEqual(next.orderTelegramClient.calls, [{ method: "editMessageText", params: editOf(id, expected) }]);
  const [stored, pending] = await storedPosts(order);
  assert.equal(stored.text, expected);
  assert.equal(stored.baseText, base);
  assert.equal(pending.id, claim.id);
  assert.equal(pending.channelMessageId, null);
  assert.equal(await jobs(order).first(), undefined);
});

test("a rate-limited continuation releases its claim and respects retry_after across workers", async (t) => {
  const order = await itemOrder([1]);
  const base = singlePost(order.items, ["x".repeat(4060 - singlePost(order.items).length)]);
  await postTexts(order, [base]);
  await addItem(order, order.items[0]);
  await jobs(order).update({ attempts: 7 });
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const limited = new TelegramError("rate limited", 429, 901);
  client.failWith(limited);
  await assert.rejects(refreshOrderHeader(strapi, order.id),
    (error) => error instanceof PostBodyError && error.cause === limited);
  assert.equal((await storedPosts(order)).length, 1);
  assert.equal(Number((await jobs(order).first()).ready_at), now + 901_000);
  client.failWith(null);
  t.mock.timers.tick(900_000);
  assert.equal(await refreshOrderHeader(replaceWorker(), order.id), "pending");
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(client.calls.length, 1);
  t.mock.timers.tick(1000);
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  const [post, continuation] = await storedPosts(order);
  assert.match(post.text, /200 грн/);
  assert.ok(continuation.channelMessageId);
  assert.equal(client.calls.filter(({ method }) => method === "sendMessage").length, 2);
  assert.equal(await jobs(order).first(), undefined);
});

test("a failed manual refresh survives restart with carrier polling disabled", async (t) => {
  const order = await postedOrder();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failWith(new Error("private data 380000000000 test-token"));
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  assert.equal(edits().length, 1);
  assert.doesNotMatch(JSON.stringify(logs.logged), /380000000000|test-token/);
  const queued = await jobs(order).first();
  assert.equal(queued.owner, null);
  assert.ok(queued.ready_at > Date.now());
  assert.doesNotMatch(JSON.stringify(queued), /Client|380000000000|test-token/);
  client.failWith(null);
  await due(order);
  const next = replaceWorker();
  const recovery = worker().startOrderRefreshes(next);
  await recovery.tick();
  await worker().stopOrderRefreshes(next);
  const attempts = edits().filter(({ params }) => params.message_id === order.messageId);
  assert.equal(attempts.length, 2);
  const stored = await storedPost(order);
  assert.equal(stored.text, attempts.at(-1).params.text);
  assert.ok(stored.header.includes(SHIPPED));
  assert.equal(await jobs(order).first(), undefined);
});

test("a late commit after scheduler shutdown leaves work for the next startup", async () => {
  const { recordOrderRefresh, wakeOrderRefresh } = require("../src/order-telegram/header.js");
  const order = await postedOrder();
  const next = replaceWorker();
  worker().startOrderRefreshes(next);
  await worker().stopOrderRefreshes(next);
  await f.db.transaction(async (trx) => {
    await trx("orders").where({ id: order.id }).update({ status: DONE });
    await recordOrderRefresh(next, trx, order.id);
  });
  await wakeOrderRefresh(next, order.id);
  assert.ok(await jobs(order).first());
  assert.ok((await storedPost(order)).header.includes(PROCESSING));
  const restart = worker().startOrderRefreshes(next);
  try {
    await restart.tick();
    assert.ok((await storedPost(order)).header.includes(DONE));
    assert.equal(await jobs(order).first(), undefined);
  } finally {
    await worker().stopOrderRefreshes(next);
  }
});

test("a post refresh without a commit hook is recoverable only after commit", async () => {
  const order = await postedOrder();
  const change = async ({ trx }) => {
    await trx("orders").where({ id: order.id }).update({ status: DONE });
    await strapi.service(ORDER_REFRESH_UID).schedule({ trx }, order.id);
    assert.ok(await jobs(order).transacting(trx).first());
    if (app.dialect === "postgres") assert.equal(await jobs(order).first(), undefined);
    assert.deepEqual(client.calls, []);
  };

  await assert.rejects(strapi.db.transaction(async (context) => {
    await change(context);
    throw new Error("roll back the change");
  }), /roll back the change/);
  await settle();
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await jobs(order).first(), undefined);
  assert.deepEqual(client.calls, []);

  await strapi.db.transaction(change);
  await settle();
  assert.equal(await f.statusOf(order), DONE);
  assert.ok(await jobs(order).first());
  assert.deepEqual(client.calls, []);

  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  const text = `✅ ${DONE}${BODY}`;
  assert.deepEqual(client.calls, [{ method: "editMessageText", params: editOf(order.messageId, text) }]);
  assert.equal((await storedPost(order)).text, text);
  assert.equal(await jobs(order).first(), undefined);
});

test("rollback and rejected outer commit discard refresh work and report callbacks", {
  skip: !process.env.STRAPI_TEST_PG_URL,
}, async (t) => {
  const order = await postedOrder();
  const reports = [];
  strapi.orderReportSinks = [{ name: "capture", run: (app, id) => reports.push(id) }];
  t.after(() => { delete strapi.orderReportSinks; });
  await assert.rejects(strapi.db.transaction(async ({ trx }) => {
    await f.updateOrder(order, { orderStatus: SHIPPED });
    assert.ok(await trx("order_refreshes").where({ order_id: order.id }).first());
    assert.equal(await jobs(order).first(), undefined);
    throw new Error("ordinary rollback");
  }), /ordinary rollback/);
  await f.db.raw(`create function reject_order_refresh() returns trigger language plpgsql as
    $$ begin raise exception 'rejected at commit'; end $$`);
  await f.db.raw(`create constraint trigger reject_order_refresh after update on orders
    deferrable initially deferred for each row execute function reject_order_refresh()`);
  try {
    let commit;
    await strapi.db.transaction(async ({ trx }) => {
      commit = trx.executionPromise;
      await strapi.db.savepoint(() => f.updateOrder(order, { orderStatus: DONE }));
    });
    await assert.rejects(commit, /rejected at commit/);
    await settle();
  } finally {
    await f.db.raw("drop trigger reject_order_refresh on orders");
    await f.db.raw("drop function reject_order_refresh()");
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await jobs(order).first(), undefined);
  assert.deepEqual(reports, []);
  assert.deepEqual(client.calls, []);
});

test("a lease lost before the first edit leaves the new owner in charge without a failure", async (t) => {
  const order = await postedOrder();
  await f.db("orders").where({ id: order.id }).update({ status: DONE });
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_UID],
    async beforeFindOne({ params }) {
      if (!params.select?.includes("statusChangedBy")) return;
      unsubscribe();
      assert.equal(await jobs(order).update({ owner: "replacement" }), 1);
    },
  });
  t.after(unsubscribe);
  assert.equal(await refreshOrderHeader(strapi, order.id), "pending");
  assert.equal((await jobs(order).first()).owner, "replacement");
  assert.deepEqual(client.calls, []);
  await jobs(order).update({ lease_until: 0 });
  assert.equal(await refreshOrderHeader(replaceWorker(), order.id), "updated");
  assert.ok((await storedPost(order)).text.includes(DONE));
});

test("binding a post assigns its channel to earlier work recorded with the bot disabled", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, channelId: "" });
  const order = await newOrder();
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  assert.equal((await jobs(order).first()).channel_id, null);
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
  delete strapi.orderTelegramClient;
  await registerOrderPosts(strapi, order.id, [{ messageId: ++nextMessageId, text: `🔄 ${PROCESSING}${BODY}` }]);
  await settle();
  assert.equal(Number((await jobs(order).first()).channel_id), CHANNEL_ID);
  strapi.orderTelegramClient = client;
  strapi.config.set("order-telegram", { ...CONFIG, channelId: "-1008888888888" });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.deepEqual(client.calls, []);
  strapi.config.set("order-telegram", { ...CONFIG });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(edits().length, 1);
  assert.ok((await storedPost(order)).text.includes(SHIPPED));
});

test("a new refresh cannot retarget a registered message after its original job has drained", async () => {
  const order = await postedOrder();
  assert.equal(await jobs(order).first(), undefined);
  strapi.config.set("order-telegram", { ...CONFIG, channelId: "-1008888888888" });
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.deepEqual(client.calls, []);
  assert.equal(await refreshOrderHeader(strapi, order.id), "pending");
  assert.ok((await storedPost(order)).text.includes(PROCESSING));
  strapi.config.set("order-telegram", { ...CONFIG });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(edits().length, 1);
  assert.equal(client.calls[0].params.chat_id, CHANNEL_ID);
  assert.ok((await storedPost(order)).text.includes(SHIPPED));
});

test("new revisions and direct retries cannot retarget a pending edit to another channel", async (t) => {
  const order = await postedOrder();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failWith(new Error("offline"));
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  assert.equal(edits().length, 1);
  client.calls.length = 0;
  client.failWith(null);
  strapi.config.set("order-telegram", { ...CONFIG, channelId: "-1008888888888" });
  await f.updateOrder(order, { orderStatus: DONE });
  await settle();
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(await refreshOrderHeader(strapi, order.id), "pending");
  assert.equal(Number((await jobs(order).first()).channel_id), CHANNEL_ID);
  assert.deepEqual(client.calls, []);
  strapi.config.set("order-telegram", { ...CONFIG });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(edits().length, 1);
  assert.equal(client.calls[0].params.chat_id, CHANNEL_ID);
  assert.ok((await storedPost(order)).text.includes(DONE));
  assert.equal(await jobs(order).first(), undefined);
});

test("an expired editor finishing after recovery forces the latest text even with a matching cache", async () => {
  const order = await postedOrder();
  const waiting = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const chat = [];
  const call = client.call;
  client.call = async (method, params) => {
    assert.equal(strapi.db.inTransaction(), false);
    if (method === "editMessageText") {
      if (params.text.includes(SHIPPED)) {
        waiting.resolve();
        await resume.promise;
      }
      chat.push(params.text);
    }
    return call(method, params);
  };
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await waiting.promise;
  try {
    const { recordOrderRefresh } = require("../src/order-telegram/header.js");
    await f.db.transaction(async (trx) => {
      await trx("orders").where({ id: order.id }).update({ status: DONE });
      await recordOrderRefresh(strapi, trx, order.id);
      await trx("order_refreshes").where({ order_id: order.id }).update({ lease_until: 0 });
    });
    await worker().recoverOrderRefreshes(replaceWorker(), order.id);
    assert.ok(chat.at(-1)?.includes(DONE));
    assert.equal((await storedPost(order)).text, chat.at(-1));
  } finally {
    resume.resolve();
    await settle();
  }
  assert.ok(chat.at(-1).includes(DONE), JSON.stringify(chat));
  assert.equal((await storedPost(order)).text, chat.at(-1));
  assert.equal(await jobs(order).first(), undefined);
});

test("a projected multipart edit survives a lost response and a newer change during recovery", async (t) => {
  const order = await itemOrder();
  const bases = splitPosts(order.items);
  const ids = await postTexts(order, bases);
  const chat = new Map(ids.map((id, i) => [id, bases[i]]));
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await removeLines(order, REASON.clientRefused, [{ position: 1, quantity: 1 }]);
  const waiting = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let reject = true;
  client.call = async (method, { message_id: id, text }) => {
    assert.equal(method, "editMessageText");
    assert.equal(strapi.db.inTransaction(), false);
    if (!reject && id === ids[0] && text !== bases[0]) {
      waiting.resolve();
      await resume.promise;
    }
    chat.set(id, text);
    if (reject) throw new Error("response lost");
    return true;
  };
  await assert.rejects(refreshOrderHeader(strapi, order.id), /response lost/);
  reject = false;
  assert.notEqual(chat.get(ids[0]), bases[0]);
  await due(order);
  const recovery = worker().recoverOrderRefreshes(replaceWorker(), order.id);
  try {
    await waiting.promise;
    await restoreLines(order, [{ position: 1, quantity: 1 }]);
    await removeLines(order, REASON.clientRefused, [{ position: 3, quantity: 1 }]);
  } finally {
    resume.resolve();
    await recovery;
  }
  const rows = await storedPosts(order);
  assert.equal(chat.get(ids[0]), bases[0]);
  assert.match(chat.get(ids[1]), /Кількість:<\/b> 1 \(було 2/);
  assert.deepEqual(rows.map((post) => post.text), [...chat.values()]);
  assert.equal(rows[1].baseText, bases[1]);
  assert.equal(await jobs(order).first(), undefined);
});

test("manual work recorded before a post exists survives late binding and rollback", async () => {
  const order = await newOrder();
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  const pending = await jobs(order).first();
  assert.ok(pending);
  const { recordOrderRefresh, wakeOrderRefresh } = require("../src/order-telegram/header.js");
  await assert.rejects(strapi.db.transaction(async ({ trx }) => {
    await recordOrderRefresh(strapi, trx, order.id);
    await wakeOrderRefresh(strapi, order.id);
  }), /commit/i);
  assert.equal((await jobs(order).first()).revision, pending.revision);
  const messageId = ++nextMessageId;
  await registerOrderPosts(strapi, order.id, [{ messageId, text: HEAD + BODY }]);
  await settle();
  assert.equal(edits().length, 1);
  assert.ok((await storedPost(order)).header.includes(SHIPPED));
  assert.equal(await jobs(order).first(), undefined);
});

test("a timed-out edit accepted after a newer edit gets one delayed correction", async (t) => {
  const order = await postedOrder();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  let old, chat;
  const completed = [];
  client.call = async (method, { text }) => {
    if (method !== "editMessageText") return true;
    if (!old) {
      old = text;
      throw new TelegramError("Telegram request timed out");
    }
    completed.push(text);
    chat = text;
    return true;
  };
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  await f.updateOrder(order, { orderStatus: DONE });
  await settle();
  assert.ok(chat.includes(DONE));
  assert.equal((await storedPost(order)).text, chat);
  chat = old;
  assert.ok(chat.includes(SHIPPED));
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(completed.length, 1);
  const pending = await jobs(order).first();
  assert.ok(pending?.ready_at > Date.now());
  t.mock.timers.enable({ apis: ["Date"], now: Number(pending.ready_at) + 1 });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  assert.equal(completed.length, 2);
  assert.ok(chat.includes(DONE));
  assert.equal((await storedPost(order)).text, chat);
  assert.equal(await jobs(order).first(), undefined);
});

test("a permanent rejection on one part still allows a late correction on another", async (t) => {
  const order = await itemOrder();
  const [first, second] = await postTexts(order, splitPosts(order.items));
  await removeLines(order, REASON.supplierOut, [{ position: 3, quantity: null }]);
  client.failWith(new TelegramError("Telegram request timed out"));
  await assert.rejects(refreshOrderHeader(strapi, order.id), /timed out/);
  assert.equal(edits()[0].params.message_id, second);
  client.failWith(null);
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const correction = await jobs(order).first();
  const [, corrected] = await storedPosts(order);
  await stampStatus(order, SHIPPED);
  const refused = new TelegramError("message to edit not found", 400);
  client.failFor(first, refused);
  client.calls.length = 0;
  t.mock.timers.enable({ apis: ["Date"], now: Number(correction.ready_at) + 1 });
  await assert.rejects(refreshOrderHeader(strapi, order.id), (error) => error === refused);
  assert.deepEqual(edits().map(({ params }) => params.message_id), [first, second]);
  assert.equal(edits()[1].params.text, corrected.text);
  assert.equal(await jobs(order).first(), undefined);
});

test("a refresh never exposes private work and drops permanent failures and expired retries", async (t) => {
  const uid = "api::order-refresh.order-refresh";
  for (const attr of Object.values(require("../src/api/order-refresh/content-types/order-refresh/schema.json").attributes)) {
    assert.equal(attr.private, true);
  }
  assert.equal(strapi.contentType(uid).pluginOptions["content-manager"].visible, false);
  await assert.rejects(strapi.requestContext.run({}, () => strapi.db.query(uid).findMany()), /Forbidden/i);
  const order = await postedOrder();
  const log = captureErrorLogs(strapi);
  t.after(log.restore);
  client.failWith(new TelegramError("private data 380000000000", 403));
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  assert.equal(await jobs(order).first(), undefined);
  assert.match(JSON.stringify(log.logged), /HTTP 403/);
  assert.doesNotMatch(JSON.stringify(log.logged), /380000000000/);
  client.failWith(new Error("connection lost"));
  await f.updateOrder(order, { orderStatus: DONE });
  await settle();
  assert.equal(await jobs(order).update({ expires_at: 0 }), 1);
  delete strapi.orderTelegramClient;
  strapi.config.set("order-telegram", {});
  const warnings = [];
  t.mock.method(strapi.log, "warn", (message) => warnings.push(message));
  await worker().recoverOrderRefreshes(replaceWorker());
  assert.equal(await jobs(order).first(), undefined);
  assert.ok(warnings.some((message) => message.includes(`Order ${order.id} post refresh expired`)));
});

test("transient edits keep a finite backoff and never extend the original expiry", async (t) => {
  const order = await postedOrder();
  const log = captureErrorLogs(strapi);
  t.after(log.restore);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  client.failWith(new TelegramError("unavailable", 503));
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await settle();
  const expires = now + 24 * 60 * 60_000;
  assert.equal(Number((await jobs(order).first()).ready_at), now + 5000);
  await jobs(order).update({ attempts: 1024, ready_at: 0 });
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  const retry = await jobs(order).first();
  assert.ok(retry);
  assert.equal(Number(retry.expires_at), expires);
  assert.ok(retry.ready_at > now && retry.ready_at <= now + 15 * 60_000);
  t.mock.timers.tick(Number(retry.ready_at) - now);
  client.failWith(new TelegramError("rate limited", 429, Number.MAX_SAFE_INTEGER));
  await worker().recoverOrderRefreshes(replaceWorker(), order.id);
  const paused = await jobs(order).first();
  assert.equal(Number(paused.ready_at), expires);
  assert.equal(Number(paused.expires_at), expires);
  assert.equal(edits().length, 3);
});
