import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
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
const { orderReportSinks, queueOrderReport, queuedOrderReports } = require("../src/order-report/events.js");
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
  const reported = recorded.length;
  const order = await createOrder(quantities);
  await reportsReached(reported + 1);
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
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A report queued outside a transaction is not a commit hook, so settle() alone does not wait for it.
const waitUntil = async (check, what) => {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await pause(5);
  }
  await settle();
  await pause(20);
};

const reportsReached = (count) => waitUntil(() => recorded.length >= count, `${count} reports`);

test("a created order queues one report after it is committed with its stock reserved", async () => {
  const order = await createOrder();
  await reportsReached(1);

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: PROCESSING }]);
  assert.equal(await f.isReserved(order), true);
});

test("an order whose stock reservation fails queues nothing", async () => {
  itemSequence += 1;
  const product = await f.createProduct({ name: `Report item ${itemSequence}`, stock: 1 });
  const before = await f.orderCount();

  await assert.rejects(f.createOrder([{ compositeId: product.compositeId, quantity: 3 }]));
  await settle();
  assert.deepEqual(queuedOrderReports(strapi), []);
  await pause(20);

  assert.equal(await f.orderCount(), before);
  assert.deepEqual(recorded, []);
});

test("an admin update queues one report", async () => {
  const order = await createOrder();
  await reportsReached(1);
  recorded.length = 0;

  await f.updateOrder(order, { orderStatus: DONE });
  await reportsReached(1);

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: DONE }]);
});

test("an update inside a rolled-back transaction queues nothing", async () => {
  const order = await createOrder();
  await reportsReached(1);
  recorded.length = 0;

  await assert.rejects(
    strapi.db.transaction(async () => {
      await f.updateOrder(order, { orderStatus: DONE });
      throw new Error("roll back");
    }),
    /roll back/,
  );
  await settle();
  assert.deepEqual(queuedOrderReports(strapi), []);
  await pause(20);

  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(recorded, []);
});

test("an update in a rolled-back savepoint queues nothing while the outer transaction commits", async () => {
  const undone = await createOrder();
  const kept = await createOrder();
  await reportsReached(2);
  recorded.length = 0;

  await strapi.db.transaction(async () => {
    await assert.rejects(
      strapi.db.savepoint(async () => {
        await f.updateOrder(undone, { orderStatus: DONE });
        throw new Error("undo");
      }),
      /undo/,
    );
    await f.updateOrder(kept, { orderStatus: DONE });
  });
  await reportsReached(1);

  assert.equal(await f.statusOf(undone), PROCESSING);
  assert.deepEqual(recorded, [{ sink: "recorder", orderId: kept.id, status: DONE }]);
});

test("free notes about a shipment, payment or cancellation queue no reports", async () => {
  const order = await postedOrder();
  for (const note of ["🚫 постачальник підвів", "📦 відправили", "💳 очікую оплату", "➖ 3 у резерві"]) {
    assert.equal(await say(order, note), "note");
  }
  await settle();
  assert.deepEqual(queuedOrderReports(strapi), []);
  assert.deepEqual(recorded, []);
});

test("a status comment queues one report", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "📦"), "changed");
  await reportsReached(1);

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: SHIPPED }]);
});

for (const command of ["➖ 3 х1", "🚫 2"]) {
  test(`the item command ${command} queues one report`, async () => {
    const order = await postedOrder();

    assert.equal(await say(order, command), "items");
    await reportsReached(1);

    assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: PROCESSING }]);
  });
}

test("➕ after ➖ queues one report for each change", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "➖ 3 х1"), "items");
  await reportsReached(1);
  assert.equal(await say(order, "➕ 3"), "items");
  await reportsReached(2);

  assert.equal(reportsOf(order).length, 2);
});

test("an item command that empties the order queues one report", async () => {
  const order = await postedOrder([1]);

  assert.equal(await say(order, "🚫 1"), "changed");
  await reportsReached(1);

  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: CANCELLED }]);
});

test("a supplier-out cancel of the whole order queues one report", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "🚫"), "changed");
  await reportsReached(1);

  assert.equal((await f.orderRow(order)).cancel_reason, REASON.supplierOut);
  assert.deepEqual(reportsOf(order), [{ sink: "recorder", orderId: order.id, status: CANCELLED }]);
});

test("a rejected item command queues nothing", async () => {
  const order = await postedOrder();

  assert.equal(await say(order, "➖ 9"), "rejected");
  await pause(50);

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

test("the sheet sink is listed when the config is ready, without calling the network", () => {
  delete strapi.orderReportSinks;
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  strapi.config.set("order-report", {
    sheetId: "sheet-id",
    clientEmail: "report@example.iam.gserviceaccount.com",
    privateKey,
  });
  const originalFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    throw new Error("no network in tests");
  };
  try {
    assert.deepEqual(
      orderReportSinks(strapi).map((sink) => sink.name),
      ["sheet"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(fetched, []);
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
    await reportsReached(2);
  } finally {
    logs.restore();
  }

  assert.equal(await f.statusOf(order), DONE);
  assert.equal(replies().length, 1);
  assert.deepEqual(logs.logged, [
    [`Order ${order.id} was not reported to broken: sheet is down`],
    [`Order ${order.id} was not reported to broken: sheet is down`],
  ]);
  assert.equal(reportsOf(order).length, 2);
  assert.deepEqual(rejections, []);
});

test("a sink error is passed through the sink's scrub before it is logged", async () => {
  strapi.orderReportSinks = [
    {
      name: "secretive",
      run: async () => {
        throw new Error("request with token s3cr3t-t0ken failed");
      },
      scrub: (text) => text.replaceAll("s3cr3t-t0ken", "[hidden]"),
    },
    recordingSink(),
  ];
  const logs = captureErrorLogs(strapi);
  try {
    queueOrderReport(strapi, 4242);
    await reportsReached(1);
  } finally {
    logs.restore();
  }

  assert.deepEqual(logs.logged, [["Order 4242 was not reported to secretive: request with token [hidden] failed"]]);
});

test("a transaction that cannot start logs one line and leaves no unhandled rejection", async () => {
  const original = strapi.db.transaction;
  strapi.db.transaction = () => Promise.reject(new Error("pool is closed"));
  const logs = captureErrorLogs(strapi);
  try {
    queueOrderReport(strapi, 4343);
    await pause(20);
  } finally {
    strapi.db.transaction = original;
    logs.restore();
  }

  assert.deepEqual(logs.logged, [["Order 4343 report was not queued: pool is closed"]]);
  assert.deepEqual(recorded, []);
  assert.deepEqual(rejections, []);
});

test("two quick updates of one order run their sinks one after the other", async () => {
  const order = await createOrder();
  await reportsReached(1);
  const events = [];
  let call = 0;
  strapi.orderReportSinks = [
    {
      name: "slow",
      run: async () => {
        call += 1;
        const mine = call;
        events.push(`start ${mine}`);
        await pause(50);
        events.push(`end ${mine}`);
      },
    },
  ];

  await f.updateOrder(order, { orderStatus: SHIPPED });
  await f.updateOrder(order, { orderStatus: DONE });
  await waitUntil(() => events.length >= 4, "both slow sinks");

  assert.deepEqual(events, ["start 1", "end 1", "start 2", "end 2"]);
});

test("a report for an order deleted before it ran logs nothing and writes nothing", async () => {
  const fake = createFakeSheet();
  strapi.orderReportClient = fake.client;
  assert.deepEqual(
    orderReportSinks(strapi).map((sink) => sink.name),
    ["sheet", "recorder"],
  );
  const logs = captureErrorLogs(strapi);
  try {
    queueOrderReport(strapi, 987654321);
    await reportsReached(1);
  } finally {
    logs.restore();
  }

  assert.deepEqual(recorded, [{ sink: "recorder", orderId: 987654321, status: null }]);
  assert.deepEqual(logs.logged, []);
  assert.equal(fake.writes().length, 0);
});

test("a created and changed order lands in the fake sheet end to end", async () => {
  const fake = createFakeSheet();
  strapi.orderReportClient = fake.client;

  const order = await postedOrder([1, 2]);
  const row = fake.findRow("Доходи", "B", order.id);
  assert.ok(row > 1, "the order has an income row");
  assert.equal(fake.cell("Доходи", `F${row}`), 3);

  assert.equal(await say(order, "➖ 2 х1"), "items");
  await reportsReached(1);

  assert.equal(fake.findRow("Доходи", "B", order.id), row);
  assert.equal(fake.cell("Доходи", `F${row}`), 2);
  assert.equal(fake.rowsOf("Зміни складу").length, 2);
});

test("changes made while a run is waiting share that run", async () => {
  const order = await createOrder();
  await reportsReached(1);
  const key = String(order.id);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const names = [];
  strapi.orderReportSinks = [
    {
      name: "gated",
      run: async (_strapi, orderId) => {
        names.push((await f.orders().where("id", orderId).first("name")).name);
        if (names.length === 1) await gate;
      },
    },
  ];

  await f.updateOrder(order, { name: "Client 0" });
  await waitUntil(() => names.length === 1, "the first run");
  for (let index = 1; index <= 5; index += 1) await f.updateOrder(order, { name: `Client ${index}` });
  await settle();
  assert.deepEqual(names, ["Client 0"]);
  assert.ok(queuedOrderReports(strapi).includes(key));

  release();
  await waitUntil(() => names.length >= 2, "the waiting run");
  await waitUntil(() => !queuedOrderReports(strapi).includes(key), "an idle queue");
  assert.deepEqual(names, ["Client 0", "Client 5"]);

  await f.updateOrder(order, { name: "Client 6" });
  await waitUntil(() => names.length >= 3, "a run after the queue went idle");
  await waitUntil(() => !queuedOrderReports(strapi).includes(key), "an idle queue");
  assert.deepEqual(names, ["Client 0", "Client 5", "Client 6"]);
});

const withinTime = async (promise, what, ms = 3000) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} waited for the report`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

test("a sink that never settles holds up neither an order update nor a bot reply", async () => {
  const order = await postedOrder();
  let calls = 0;
  strapi.orderReportSinks = [
    {
      name: "stuck",
      run: () => {
        calls += 1;
        return new Promise(() => {});
      },
    },
  ];

  await withinTime(f.updateOrder(order, { name: "Stuck client" }), "the order update");
  await waitUntil(() => calls === 1, "the stuck run");
  assert.equal(await withinTime(say(order, "➖ 3 х1"), "the item command"), "items");

  assert.equal((await f.orderRow(order)).name, "Stuck client");
  assert.equal(replies().length, 1);
  assert.equal(calls, 1);
});
