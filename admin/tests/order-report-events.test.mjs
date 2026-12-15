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
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { orderReportSinks, queueOrderReport } = require("../src/order-report/events.js");
const { resetLayoutCache } = require("../src/order-report/layout.js");
const { registerOrderPosts } = require("../src/order-telegram/posts.js");
const { readOrderTelegramConfig } = require("../src/order-telegram/settings.js");
const { REASON } = require("../src/order-telegram/texts.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");

const CHANNEL_ID = -1001000000001;
const GROUP_ID = -1001000000002;
const TELEGRAM_CONFIG = {
  botToken: "test-token",
  webhookSecret: "test-secret",
  channelId: String(CHANNEL_ID),
  groupId: String(GROUP_ID),
  publicUrl: "https://admin.example.test",
  timeoutMs: 1000,
};
const NOW = new Date("2026-12-14T13:30:00Z");
const HEAD = `🔄 ${PROCESSING}`;
const CLIENT = "    👤 <b>Ім'я:</b> Client\n    ----------------------\n    🛒 <b>Замовлення:</b>";
const ITEM_SEPARATOR = "\n                ---------------------- ----------------------\n";

let app;
let strapi;
let f;
let telegram;
let handler;
let recorded;
let nextId = 7000;
let itemSequence = 0;
const rejections = [];
const onRejection = (reason) => rejections.push(reason);

const newId = () => (nextId += 1);
const settle = () => strapi.db.settleTransactionHooks();

const fakeTelegram = () => {
  const calls = [];
  return {
    calls,
    async call(method, params) {
      calls.push({ method, params });
      if (method === "getChatMember") return { status: "administrator", user: { id: params.user_id } };
      return true;
    },
  };
};

const recordingSink = (name = "recorder") => ({
  name,
  run: async (_strapi, orderId) => {
    const row = await f.orders().where("id", orderId).first("id", "status");
    recorded.push({ sink: name, orderId, status: row?.status ?? null });
  },
});

before(async () => {
  app = await startStrapi({ name: "order_report_events" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  process.on("unhandledRejection", onRejection);
});
after(async () => {
  process.off("unhandledRejection", onRejection);
  await app?.stop();
});

beforeEach(() => {
  resetLayoutCache();
  strapi.config.set("order-telegram", { ...TELEGRAM_CONFIG });
  strapi.config.set("order-report", {});
  telegram = fakeTelegram();
  strapi.orderTelegramClient = telegram;
  handler = createUpdateHandler(strapi, {
    client: telegram,
    config: readOrderTelegramConfig(strapi),
    now: () => NOW,
  });
  recorded = [];
  rejections.length = 0;
  strapi.orderReportSinks = [recordingSink()];
});
afterEach(async () => {
  await settle();
  delete strapi.orderTelegramClient;
  delete strapi.orderReportClient;
  delete strapi.orderReportSinks;
});

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/order-telegram/${name}.json`, import.meta.url), "utf8"));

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
  const total = items.reduce((sum, item) => sum + Math.floor(Number(item.price) * Number(item.quantity)), 0);
  return [
    HEAD,
    CLIENT,
    items.map((item, index) => itemBlock(item, index + 1)).join(ITEM_SEPARATOR),
    "      ----------------------",
    `      💵 <b>Загальна сума:</b> ${total} грн`,
    `      💵 <b>Загальна сума зі знижкою:</b> ${total} грн`,
  ].join("\n");
};

const createOrder = async (quantities = [1, 2]) => {
  const products = [];
  for (const quantity of quantities) {
    itemSequence += 1;
    const product = await f.createProduct({ name: `Report item ${itemSequence}`, stock: 5 });
    products.push({ compositeId: product.compositeId, quantity });
  }
  return f.createOrder(products);
};

const postedOrder = async (quantities = [1, 3, 2]) => {
  const order = await createOrder(quantities);
  const items = await f.storedItems(order);
  const channelMessageId = newId();
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text: postTextOf(items) }]);
  const thread = newId();
  const copy = fixture("automatic-copy");
  copy.message.message_id = thread;
  copy.message.forward_origin.message_id = channelMessageId;
  assert.equal(await handler.handle(copy), "thread");
  await settle();
  recorded.length = 0;
  telegram.calls.length = 0;
  return { ...order, thread };
};

const say = async (order, text) => {
  const update = fixture("admin-comment");
  Object.assign(update.message, { message_id: newId(), message_thread_id: order.thread, text });
  const outcome = await handler.handle(update);
  await settle();
  return outcome;
};

const reportsOf = (order) => recorded.filter((entry) => entry.orderId === order.id);
const replies = () => telegram.calls.filter((call) => call.method === "sendMessage");

test("a created order queues one report after it is committed with its stock reserved", async () => {
  const order = await createOrder();
  await settle();

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: PROCESSING }]);
  assert.equal(await f.isReserved(order), true);
});

test("an order whose stock reservation fails queues nothing", async () => {
  itemSequence += 1;
  const product = await f.createProduct({ name: `Report item ${itemSequence}`, stock: 1 });
  const before = await f.orderCount();

  await assert.rejects(f.createOrder([{ compositeId: product.compositeId, quantity: 3 }]));
  await settle();

  assert.equal(await f.orderCount(), before);
  assert.deepEqual(recorded, []);
});

test("an admin update queues one report", async () => {
  const order = await createOrder();
  await settle();
  recorded.length = 0;

  await f.updateOrder(order, { orderStatus: DONE });
  await settle();

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: DONE }]);
});

test("an update inside a rolled-back transaction queues nothing", async () => {
  const order = await createOrder();
  await settle();
  recorded.length = 0;

  await assert.rejects(
    strapi.db.transaction(async () => {
      await f.updateOrder(order, { orderStatus: DONE });
      throw new Error("roll back");
    }),
    /roll back/,
  );
  await settle();

  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(recorded, []);
});

test("a status comment queues one report", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "📦 відправили"), "changed");

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: SHIPPED }]);
});

for (const command of ["➖ 3 х1", "🚫 2"]) {
  test(`the item command ${command} queues one report`, async () => {
    const order = await postedOrder();

    assert.equal(await say(order, command), "items");

    assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: PROCESSING }]);
  });
}

test("➕ after ➖ queues one report for each change", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "➖ 3 х1"), "items");
  assert.equal(await say(order, "➕ 3"), "items");

  assert.equal(reportsOf(order).length, 2);
});

test("an item command that empties the order queues one report", async () => {
  const order = await postedOrder([1]);

  assert.equal(await say(order, "🚫 1"), "changed");

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: CANCELLED }]);
});

test("a supplier-out cancel of the whole order queues one report", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "🚫 постачальник підвів"), "changed");

  assert.equal((await f.orderRow(order)).cancel_reason, REASON.supplierOut);
  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: CANCELLED }]);
});

test("a rejected item command queues nothing", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "➖ 9"), "rejected");

  assert.deepEqual(recorded, []);
});

test("nothing is queued and no transaction starts when the report is not configured", async () => {
  delete strapi.orderReportSinks;
  strapi.config.set("order-report", { sheetId: "sheet-only" });
  assert.deepEqual(orderReportSinks(strapi), []);

  const original = strapi.db.transaction;
  let started = 0;
  strapi.db.transaction = (...args) => {
    started += 1;
    return original.apply(strapi.db, args);
  };
  try {
    queueOrderReport(strapi, 1);
  } finally {
    strapi.db.transaction = original;
  }

  assert.equal(started, 0);
  const order = await createOrder();
  await f.updateOrder(order, { orderStatus: DONE });
  await settle();
  assert.equal(await f.statusOf(order), DONE);
});

test("the sheet sink is listed when the sheet client is set", () => {
  delete strapi.orderReportSinks;
  strapi.orderReportClient = createFakeSheet().client;

  assert.deepEqual(
    orderReportSinks(strapi).map((sink) => sink.name),
    ["sheet"],
  );
});

test("a failing sink logs one line and fails neither the update, the bot reply nor later sinks", async () => {
  strapi.orderReportSinks = [
    { name: "broken", run: async () => Promise.reject(new Error("sheet is down")) },
    recordingSink(),
  ];
  const order = await postedOrder();
  const logs = captureErrorLogs(strapi);
  try {
    assert.equal(await say(order, "➖ 3 х1"), "items");
    await f.updateOrder(order, { orderStatus: DONE });
    await settle();
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    logs.restore();
  }

  assert.equal(await f.statusOf(order), DONE);
  assert.equal(replies().length, 1);
  const lines = logs.logged.filter((args) => String(args[0]).includes("broken"));
  assert.deepEqual(lines, [
    [`Order ${order.id} was not reported to broken: sheet is down`],
    [`Order ${order.id} was not reported to broken: sheet is down`],
  ]);
  assert.equal(reportsOf(order).length, 2);
  assert.deepEqual(rejections, []);
});

test("two quick updates of one order run their sinks one after the other", async () => {
  const order = await createOrder();
  await settle();
  const events = [];
  let call = 0;
  strapi.orderReportSinks = [
    {
      name: "slow",
      run: async () => {
        call += 1;
        const mine = call;
        events.push(`start ${mine}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
        events.push(`end ${mine}`);
      },
    },
  ];

  await f.updateOrder(order, { orderStatus: SHIPPED });
  await f.updateOrder(order, { orderStatus: DONE });
  await settle();

  assert.deepEqual(events, ["start 1", "end 1", "start 2", "end 2"]);
});

test("a report for an order deleted before it ran logs nothing", async () => {
  const fake = createFakeSheet();
  strapi.orderReportClient = fake.client;
  delete strapi.orderReportSinks;
  const logs = captureErrorLogs(strapi);
  try {
    queueOrderReport(strapi, 987654321);
    await settle();
  } finally {
    logs.restore();
  }

  assert.deepEqual(logs.logged, []);
  assert.equal(fake.writes().length, 0);
});

test("a created and changed order lands in the fake sheet end to end", async () => {
  const fake = createFakeSheet();
  strapi.orderReportClient = fake.client;
  delete strapi.orderReportSinks;

  const order = await postedOrder([1, 2]);
  const row = fake.findRow("Доходи", "B", order.id);
  assert.ok(row > 1, "the order has an income row");
  assert.equal(fake.cell("Доходи", `F${row}`), 3);

  assert.equal(await say(order, "➖ 2 х1"), "items");

  assert.equal(fake.findRow("Доходи", "B", order.id), row);
  assert.equal(fake.cell("Доходи", `F${row}`), 2);
  assert.equal(fake.rowsOf("Зміни складу").length, 2);
});
