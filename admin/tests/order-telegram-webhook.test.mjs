import assert from "node:assert/strict";
import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { adminClient, dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { LOCK_WAIT } = require("../src/api/order/utils/order-stock.js");
const { describeMessage, saveComment } = require("../src/order-telegram/comments.js");
const { ORDER_CHANGE_UID, ORDER_COMMENT_UID } = require("../src/order-telegram/content-types.js");
const { pruneIncoming } = require("../src/order-telegram/incoming.js");
const { registerOrderPosts } = require("../src/order-telegram/posts.js");
const { PAYMENT_HEADER, PAYMENT_REPLIES, REPLIES } = require("../src/order-telegram/texts.js");
const { readTracking, recipientKey } = require("../src/order-tracking/store.js");
const { replies: trackingReplies } = require("../src/order-tracking/uk.js");
const {
  bootOrderTelegram,
  bootOrderTelegramWhenListening,
  handlerOf,
  recoverIncomingOrders,
  startIncomingOrders,
  stopIncomingOrders,
  stopOrderTelegram,
  resetOrderTelegramHandler,
} = require("../src/order-telegram/webhook.js");

const CHANNEL_ID = -1001000000001;
const GROUP_ID = -1001000000002;
const SECRET = "test-secret";
const TOKEN = "123456:test-token";
const CONFIG = {
  botToken: TOKEN,
  webhookSecret: SECRET,
  channelId: String(CHANNEL_ID),
  groupId: String(GROUP_ID),
  publicUrl: "https://admin.example.test",
  timeoutMs: 1000,
};
const HEADER = "x-telegram-bot-api-secret-token";

let app;
let strapi;
let f;
let client;
let nextId = 5000;

const newId = () => (nextId += 1);

const nonAdmin = (id) => ({ status: "member", user: { id } });

const fakeClient = () => {
  const calls = [];
  return {
    calls,
    failures: new Map(),
    member: (id) => ({ status: "administrator", user: { id } }),
    async call(method, params) {
      calls.push({ method, params });
      const failure = this.failures.get(method);
      if (failure) throw failure;
      if (method === "getChatMember") return this.member(params.user_id);
      return true;
    },
  };
};

before(async () => {
  app = await startStrapi({ name: "order_telegram_webhook", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

beforeEach(() => {
  strapi.config.set("order-telegram", { ...CONFIG });
  client = fakeClient();
  strapi.orderTelegramClient = client;
  resetOrderTelegramHandler(strapi);
});
afterEach(() => {
  delete strapi.orderTelegramClient;
  delete strapi.orderTelegramHandler;
});

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/order-telegram/${name}.json`, import.meta.url), "utf8"));

const post = (body, headers = { [HEADER]: SECRET }) =>
  fetch(`${app.url}/api/order-telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const postedOrder = async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
  const channelMessageId = newId();
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text: `🔄 ${PROCESSING}\n👤 Client` }]);
  const thread = newId();
  const copy = fixture("automatic-copy");
  copy.message.message_id = thread;
  copy.message.forward_origin.message_id = channelMessageId;
  return { order, thread, copy, coal };
};

const unreservedShipment = async () => {
  const { order, thread, copy, coal } = await postedOrder();
  assert.equal((await post(copy)).status, 200);
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  const note = fixture("admin-reply");
  Object.assign(note.message, { message_id: newId(), message_thread_id: thread, text: "📦" });
  return { order, coal, note };
};

const decision = async (note) => (await strapi.db.query(ORDER_COMMENT_UID).findOne({
  where: { messageId: note.message.message_id },
})).statusSet;

for (const [failure, expected] of [["a stock shortage", REPLIES.outOfStock], ["invalid items", REPLIES.invalid]]) {
  test(`a shipping command with ${failure} rolls back and replies once without a 500`, async (t) => {
    const { order, coal, note } = await unreservedShipment();
    const items = [];
    if (expected === REPLIES.outOfStock) {
      const unavailable = await f.catalog.coal(0);
      items.push(...await f.storedItems(order), { compositeId: unavailable.compositeId, quantity: 1 });
    } else {
      client.failures.set("sendMessage", new Error("private reply details"));
    }
    await f.orders().where({ id: order.id }).update({ order: JSON.stringify(items) });
    const before = await f.orderRow(order);
    const stock = await f.stock(coal);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);

    assert.equal((await post(note)).status, 200);
    resetOrderTelegramHandler(strapi);
    assert.equal(await handlerOf(strapi).handle(note), "failed");
    assert.equal(await decision(note), null);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(coal), stock);
    assert.deepEqual(client.calls.filter(({ method }) => method !== "getChatMember"), [{
      method: "sendMessage",
      params: {
        chat_id: GROUP_ID, text: expected,
        reply_parameters: { message_id: note.message.message_id },
      },
    }]);
    assert.doesNotMatch(JSON.stringify(logs.logged), /private reply details|not enough stock|order items|📦/i);
  });
}

test("a busy shipping command retries through the webhook and ships only once", {
  skip: dialect !== "postgres" && "requires concurrent row locks",
}, async (t) => {
  const { order, coal, note } = await unreservedShipment();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const budget = LOCK_WAIT.budgetMs;
  const blocker = await f.db.transaction();
  try {
    await f.products().transacting(blocker).where({ document_id: coal.documentId }).forUpdate().select("id");
    LOCK_WAIT.budgetMs = 100;
    assert.equal((await post(note)).status, 500);
  } finally {
    LOCK_WAIT.budgetMs = budget;
    await blocker.rollback();
  }
  assert.equal(await decision(note), null);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await f.isReserved(order), false);
  assert.match(logs.logged[0][0], /status was not changed or confirmation failed for comment/);
  assert.deepEqual(logs.logged.at(-1), ["Telegram update was not handled: Could not process the order command"]);
  assert.doesNotMatch(JSON.stringify(logs.logged), /📦|test-token/);
  assert.equal((await post(note)).status, 200);
  assert.equal((await post(note)).status, 200);
  assert.equal(await decision(note), SHIPPED);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await f.isReserved(order), true);
  assert.equal(client.calls.filter(({ method }) => method === "setMessageReaction").length, 1);
  assert.deepEqual(answersTo(note), [REPLIES.failed]);
});

test("the webhook answers 503 while the bot is not configured", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
  const handled = [];
  strapi.orderTelegramHandler = { handle: async (update) => void handled.push(update) };
  const response = await post(fixture("plain-comment"));
  assert.equal(response.status, 503);
  assert.deepEqual(handled, []);
});

test("the webhook answers 401 to a wrong, missing or differently sized secret", async () => {
  const handled = [];
  strapi.orderTelegramHandler = { handle: async (update) => void handled.push(update) };
  for (const headers of [{ [HEADER]: "wrong-secret" }, {}, { [HEADER]: "x" }, { [HEADER]: `${SECRET}-longer` }]) {
    const response = await post(fixture("plain-comment"), headers);
    assert.equal(response.status, 401, JSON.stringify(headers));
  }
  assert.deepEqual(handled, []);
  assert.equal(client.calls.length, 0);
});

test("a valid update is handled and its comment stored", async () => {
  const { order, thread, copy } = await postedOrder();
  const first = await post(copy);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true });

  const comment = fixture("plain-comment");
  comment.message.message_id = newId();
  comment.message.message_thread_id = thread;
  const second = await post(comment);
  assert.equal(second.status, 200);
  const rows = await strapi.db.query(ORDER_COMMENT_UID).findMany({
    where: { messageId: comment.message.message_id },
    populate: { order: { select: ["id"] } },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].order.id, order.id);
});

test("one handler serves every request until it is reset", () => {
  const first = handlerOf(strapi);
  assert.equal(handlerOf(strapi), first);
  resetOrderTelegramHandler(strapi);
  assert.notEqual(handlerOf(strapi), first);
});

test("a handler that throws gives 500 and no token in the log", async () => {
  const errors = [];
  const original = strapi.log.error;
  strapi.log.error = (message) => errors.push(String(message));
  strapi.orderTelegramHandler = {
    handle: async () => {
      throw new Error(`boom ${TOKEN}`);
    },
  };
  try {
    const response = await post(fixture("plain-comment"));
    assert.equal(response.status, 500);
  } finally {
    strapi.log.error = original;
  }
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes("boom"));
  assert.ok(!errors[0].includes(TOKEN));
});

test("boot registers the webhook once with the three parameters", async () => {
  assert.equal(await bootOrderTelegram(strapi), true);
  assert.deepEqual(client.calls, [
    {
      method: "setWebhook",
      params: {
        url: "https://admin.example.test/api/order-telegram/webhook",
        secret_token: SECRET,
        allowed_updates: ["message", "edited_message", "callback_query"],
      },
    },
  ]);
});

test("boot trims a trailing slash of the public URL", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, publicUrl: "https://admin.example.test/" });
  await bootOrderTelegram(strapi);
  assert.equal(client.calls[0].params.url, "https://admin.example.test/api/order-telegram/webhook");
});

test("boot does nothing while the bot is not configured", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, webhookSecret: "" });
  assert.equal(await bootOrderTelegram(strapi), false);
  assert.deepEqual(client.calls, []);
});

test("a failed registration is logged as a warning without the token and never thrown", async () => {
  client.failures.set("setWebhook", new Error(`Telegram answered HTTP 401 ${TOKEN}`));
  const warnings = [];
  const errors = [];
  const { warn, error } = strapi.log;
  strapi.log.warn = (message) => warnings.push(String(message));
  strapi.log.error = (message) => errors.push(String(message));
  try {
    assert.equal(await bootOrderTelegram(strapi), false);
  } finally {
    Object.assign(strapi.log, { warn, error });
  }
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes(TOKEN));
  assert.deepEqual(errors, []);
});

test("boot waits for the HTTP server to listen", async () => {
  const httpServer = new EventEmitter();
  const calls = [];
  const fake = {
    server: { httpServer },
    log: strapi.log,
    config: strapi.config,
    orderTelegramClient: { call: async (method, params) => void calls.push({ method, params }) },
  };
  assert.equal(bootOrderTelegramWhenListening(fake), true);
  assert.deepEqual(calls, []);
  httpServer.emit("listening");
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls.map((call) => call.method), ["setWebhook"]);
  assert.equal(bootOrderTelegramWhenListening({ ...fake, server: {} }), false);
});

const discussion = async ({ twoLines = false } = {}) => {
  const product = await f.createProduct({ name: "Coal", ruName: "Coal", stock: 6 });
  const products = twoLines ? [product, await f.catalog.coal(6)] : [product];
  const order = await f.createOrder(products.map(({ compositeId }) => ({ compositeId, quantity: 2 })));
  const copy = fixture("automatic-copy");
  const thread = newId();
  const messageId = newId();
  copy.message.message_id = thread;
  copy.message.forward_origin.message_id = messageId;
  assert.equal((await post(copy)).status, 200);
  const total = 200 * products.length;
  const text = [
    `🔄 ${PROCESSING}`, "👤 Client", "-----",
    ...products.flatMap((_, i) => [
      `${i ? "2️⃣" : "1️⃣"} <b>Назва:</b> Coal`, "<b>Кількість:</b> 2", "<b>Ціна:</b> 100 грн", "<b>Знижка:</b> 0%",
    ]),
    "-----", `💵 <b>Загальна сума:</b> ${total} грн`, `💵 <b>Загальна сума зі знижкою:</b> ${total} грн`,
  ].join("\n");
  const bind = async ({ offline = false } = {}) => {
    if (offline) strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
    try {
      await registerOrderPosts(strapi, order.id, [{ messageId, text }]);
      if (!strapi.db.inTransaction()) await strapi.db.settleTransactionHooks();
    } finally {
      if (offline) strapi.config.set("order-telegram", { ...CONFIG });
    }
  };
  const say = (text) => {
    const update = fixture("admin-comment");
    update.update_id = newId();
    Object.assign(update.message, { message_thread_id: thread, message_id: newId(), text });
    return update;
  };
  return { product, order, thread, messageId, text, bind, say };
};

const edit = ({ message }, text) => ({
  update_id: newId(), edited_message: { ...message, edit_date: message.date, text },
});
const delivered = async (body) => assert.equal((await post(body)).status, 200);
const reactions = () => client.calls.filter(({ method }) => method === "setMessageReaction");
const replies = () => client.calls.filter(({ method }) => method === "sendMessage").map(({ params }) => params.text);
const answersTo = (update) => client.calls
  .filter(({ method, params }) => method === "sendMessage" && params.reply_parameters?.message_id === update.message.message_id)
  .map(({ params }) => params.text);
const confirmationFor = (update) => {
  const line = answersTo(update)[0].split("\n").at(-1);
  assert.match(line, /^📦👍 \d{15}$/u);
  return line;
};
const storedBoolean = (value) => dialect === "sqlite" ? Number(value) : value;
const readComment = (update) => strapi.db.query(ORDER_COMMENT_UID).findOne({
  where: { messageId: update.message.message_id },
});

const asCaption = (update) => {
  const message = update.message ?? update.edited_message;
  message.photo = [{ file_id: "photo" }];
  message.caption = message.text;
  delete message.text;
  return update;
};

test("ordinary numbers survive in note text, captions and summaries without a reply", async () => {
  const { order, product, bind, say } = await discussion();
  await bind();
  const before = await f.orderRow(order);
  for (const text of [
    "Передзвонити 0501234567", "❌ 3 дні не бере трубку 0501234567", "Доставка 28.12.2026 14:30-18:00",
    "Замовлення 12, 13, 14, 15, 16", "Кількості 112, 322, 343, 544, 6", "Ціна 1 234,50, знижка 125.75",
    "Звірка о 08:35, 10:00, 12:00 та 12:15", "На 29.12.2026 19:00 ще чекаю", "Зателефонувати 050-123-45-67",
    "✅ Не сьогодні, 031 000 00 00", "Оновлений телефон +380 (50) 123-45-67", "Контакт +380501234567",
    "📦 зателефонувати 0501234567", "📦 доставка 2026-12-28 14:30-18:00", "📦 дзвонити +380501234567",
    "📦👍 2 коробки передав водію", "📦👍 14:30 забрав кур’єр", "📦 ➖ 500 грн доставка", "📦👍 3 пакунки",
    "📦🔍 №2 перевірено", "📦👍 ✅ 14:30 забрав кур’єр", "📦👍 ~500 грн доставка", "📦 ➖ 500₴ доставка",
    "📦➖ №2 повернули", "📦👍 - 2 коробки передав", "📦👍 1 код 12345 0501234567",
    "📦🔍 1 артикул 67001 телефон 0501234567", "ТТН 1200 грн, 0501234567", "ТТН 1500₴ | 0501234567",
    "📦 вартість 1500 грн, телефон 0501234567", "📦 2/3 перевірено", "ТТН №1 перевірю о 14:30",
    "📦👍 1 номер 12345 0501234567", "📦👍 1 замовлення 12345 0501234567", "📦 2045 грн | 0501234567",
    "📦🔍 3 коробки перевірено", "📦➖ 2 пізніше", "📦🔢 2 завтра", "📦🔢2 завтра", "📦👍 2 коробки, тел. 0501234567",
    "Графік 28-12-2026 - 30-12-2026", "Вартість 12345,67 + 12345,67 грн",
    "Передзвонити 0501234567 14:30", "відділення 25 0671234567", "0501234567 200 грн", "0501234567 1500 грн",
    "Телефони 0501234567 0671234567", "Контакти 0501234567\n0671234567", "номери 050-123-45-67 067-123-45-67",
    "Завтра 050 123 45 67 11:00", "замовлення 37 0501234567", "Змінив 0671234567 20.12.2026",
    "+380501234567 12:00", "+38 050 123 45 67 12:00", "Номер 0671234567 11-12", "Ціна 550 0501234567",
    "0501234567 20% знижка", "📦 зателефонувати +380 (50) 123-45-67 14:30", "📦 контакт 0501234567 1500 грн",
    "📦 доставка 28.12.2026 14:30-18:00", "📦 доставка 28-12-2026 14:30, 067 123 45 67",
    "НП 2501, 0671234567", "Передзвонити 28.12, 0671234567", "замовлення №1234 (0501234567)",
    "Ціни 1250, 1300, 450, 990", "Замовлення 12, 13, 14, 15, 16, 17, 18", "Сума 1487; 0501234567",
    "Заявка 1024 — 0501234567", "НП 2501, +380671234567", "Телефон 28.12, 067 123 45 67",
    "Суми 3500, 4500, 1200, 65", "1. 1250\n2. 1300\n3. 450", "Ціни 1250 — 1300 — 450 — 990",
    "Сума 1250+1300+1450=4000 грн", "500+500+500+500=2000", "Оплата 1200+2900+1450+1900",
    "НП 25:0671234567", "Телефон 1:+380501234567", "Телефон 1:380501234567", "Телефони 0501234567+0671234567",
    "1250 + 1300 + 450 + 990", "НП 25: +380671234567",
    "🛒 додати 67001, 67002, 67003", "🛒 клієнт просить передзвонити +380671234567",
    "🛒 Доставка 28.12.2026 14:30-18:00", "🛒 Ціни 1250, 1300, 450, 990", "🛒 Сума 1487; 0501234567",
    "🛒 67001 передзвонити +380501234567", "🛒 Телефон 1:380501234567", "🛒 add 67001, 67002, 67003",
    "🛒 додати 67001, 67002, 67003 і зробити нову ТТН", "🛒 ТТН ще немає, клієнт просить передзвонити +380671234567",
    "🛒 Доставка 28.12.2026 14:30-18:00, ТТН потім", "🛒 ттн очікую. Звірка о 08:35, 10:00, 12:00 та 12:15",
    "🛒 Стара ТТН неактуальна, передзвонити +380671234567, нова Ттн пізніше",
  ]) {
    for (const update of [say(text), asCaption(say(text))]) {
      await delivered(update);
      await delivered(update);
      const saved = await readComment(update);
      assert.equal(saved.text, text);
      assert.ok(saved.summary.endsWith(text.replace(/\s+/g, " ")));
      assert.equal(saved.statusSet, null);
      assert.equal(saved.commandState.outcome, undefined);
    }
  }
  assert.deepEqual(await f.orderRow(order), before);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(client.calls, []);
});

test("fragmented waybills and attached confirmation codes stay private in notes and captions", async (t) => {
  const { order, product, bind, say } = await discussion();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await bind();
  const before = await f.orderRow(order);
  for (const text of [
    "📦 2045,0000,0000,01 later", "📦 2045_0000_0000_01", "📦 2045\u200b0000\u200b0000\u200b01",
    "📦 2045\u20600000\u20600000\u206001", "📦 2045/0000/0000/01 later", "📦 номер 2045–0000–0000–01",
    "📦confirmab122234567f", "📦 confirmabcdefabcdef", "📦 confrim ab12_2234_567f", "📦 confirm 380123456789 later",
    "📦 👍 000,071,334,852,190", "📦 2045 0671234567 помилка", "номер 2045 0671234567", "звір 2045 067 123 45 67",
    "📦👍 000071334852190 later", "📦👍 71334 later", "📦 🔍️ 1 0501234567 later", "📦🔁 1/2 1234 later",
    "📦👍🏽 00000 0501234567", "📦👍️️ 00000 0501234567",
    "📦👍 № 12345 0501234567", "📦👍 №1234 5 0501234567", "📦👍 №1234.5 0501234567",
    "📦🔁 №1/2 204-5_0501234567", "📦👍 № 12345-0501234567", "📦👍 12345 0501234567",
    "📦🔍 1 ТТН 2045|0501234567", "📦🔍 1 ТТН 20:45|0501234567", "📦🔍 №2 ТТН 20|4№5＋0501234567",
    "📦🔍 №2 ттн 2045№0501234567", "📦🔍 №2 ТТН 2045＋0501234567", "📦👍 1 код 123450501234567",
    "📦🔍 №2 ТТН | 20:45＋0501234567", "📦🔍 1 ТТН＋2045|0501234567",
    ...["📦 ", "📦 1/2 ", "ТТН №1 ", "📦 ТТН 1/2 "].flatMap((prefix) =>
      ["|", "=", "＋"].map((separator) => prefix + "2045" + separator + "0501234567")),
    "📦 1/2 20|4№5＋0501234567", "ТТН №1 20.4501.2345.6789", "📦 2/3 2045 | 0501234567",
    "📦️ 12/13 20:45=0501234567", "ттн №2 / 3 20:45 | 0501234567",
    "📦👍1234 later", "📦👍 №12", "📦👍🏽2", "📦️️ 👍 00000 0501234567",
    "📦 2/3 2045 0671234567 later", "📦 2045 0671234567: 1 later", "📦 2045-00-00 000001 later",
    "номер 2045,0000,0000,01", "пізніше confirmab122234567f", "перевір ab12_2234_567f",
    "номер 2045,0671234567", "номер 20450000000001, 0671234567", "номер 0671234567, 20450000000001",
    "📦 2045, 0671234567 later", "ТТН 2045, 0000, 0000, 01", "звір ттн: 2045, 0671234567",
    "📦 2045+0671234567 later", "📦 20:45:06:71:23:45:67 later",
    "номер 20450+671234567", "номер 2045+067-123-45-67", "номер 2045+067 1234567", "номер 2045+0671234567:1",
    "500+20:45:06:71:23:45:67", "20:45:06:71:23:45:67:1", "20:45:06:71:23:45:67+500", "1:20:45:06:71:23:45:67",
    "confirm 380501234567", "confirm 3801:2345:6789", "confirm 380501234567+500", "1250+1300+450+990",
    "Сума 1250+1300+1450=4000 грн, 20450000000001",
    "🛒 номер 20450000000001", "🛒 ТТН 2045, 0000, 0000, 01", "🛒 перевір confirmab122234567f",
    "🛒 2045, 0671234567 later", "🛒 2 х 000,071,334,852,190 later", "🛒 confirm 3801,2345,6789",
    "🛒 перевір ab12, 2234, 567f", "🛒 1234,56ab789a", "🛒 ТТН 000,071,334,852,190",
    "🛒 перевір ab_12,2234,567f", "🛒 ab-12,2234,567f",
    "🛒 000,071,334,852,190 текст ТТН", "🛒 Нова ТТН потім, стара ттн: 000,071,334,852,190",
    "🛒 Стара Ттн №000,071,334,852,190, нова ТТН пізніше", "🛒 ТТН пізніше, перевір confirmab12,2234,567f",
    "🛒 ТТН ще немає, код confirm 3801,2345,6789", "🛒 Доставка 28.12.2026, ТТН 2045.0000.0000.01",
  ]) {
    for (const update of [say(text), asCaption(say(text))]) {
      await delivered(update);
      await delivered(update);
      const saved = await readComment(update);
      assert.equal(saved.text, "[tracking]", text);
      assert.ok(saved.summary.endsWith("[tracking]"));
      assert.equal(saved.statusSet, null);
      assert.equal(saved.commandState.outcome, undefined);
      assert.equal(await trackingReceipt(update), undefined);
      assert.deepEqual(await forMessage(update), []);
      assert.doesNotMatch(JSON.stringify([saved, logs.logged, replies()]).replace(/[^a-z0-9]/gi, ""),
        /20450000000001|20450671234567|20450123456789|0501234567|ab122234567f|abcdefabcdef|380123456789|000071334852190|380501234567|12501300450990|123456ab789a/);
    }
  }
  assert.deepEqual(await f.orderRow(order), before);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(client.calls, []);
});

test("masked parcel label mistakes and broken operands get one format hint and never register", async () => {
  const { order, bind, say } = await discussion();
  await bind();
  const labels = ["№", "#", "ТТН: ", "ТТН №"].map((label) => asCaption(say("📦 " + label + "20450000000001")));
  const missingSlot = say("📦🔁 20450000000001");
  for (const update of [...labels, missingSlot, say("📦 confirm 1234+5678+9012"), asCaption(say("📦 00000:71334:85219"))]) {
    await delivered(update);
    await delivered(update);
    assert.deepEqual(answersTo(update), [trackingReplies.invalid]);
    const comment = await readComment(update);
    assert.equal(comment.text, "[tracking]");
    assert.ok(comment.summary.endsWith("[tracking]"));
    assert.equal(comment.statusSet, null);
    assert.doesNotMatch(JSON.stringify([comment, replies(), await trackingReceipt(update)]).replace(/[+:]/g, ""),
      /20450000000001|123456789012|000007133485219/);
  }
  assert.match(answersTo(missingSlot)[0], /📦🔁 1\/2 номер/u);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(reactions(), []);
});

test("other commands cannot expose waybills in the queue, receipts, logs or replies", async (t) => {
  const { order, product, bind, say } = await discussion();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const secrets = /20450000000001|90000000000009|000000000000001|abc123ab456c|123456789012|20450671234567|1250\+?1300\+?1450|000071334852190|31365020552303|20451234567890|1072\*1/;
  const cases = [
    ["➖ 20450000000001", REPLIES.noPositions], ["➕ 20450000000001", REPLIES.noPositions],
    ["🚫 1, 20450000000001", REPLIES.noPositions], ["💳 20450000000001", PAYMENT_REPLIES.invalidPaid],
    ["💸 90 000 000 000 009", PAYMENT_REPLIES.invalidRefund], ["💸 20450000000001", PAYMENT_REPLIES.invalidRefund],
    ["➖ 000000000000001", REPLIES.noPositions], ["💸 000000000000001", PAYMENT_REPLIES.invalidRefund],
    ["➖ 2045,0671234567", REPLIES.noPositions], ["💸 20,450,000,000,001", PAYMENT_REPLIES.invalidRefund],
    ["➖ 2045, 0671234567", REPLIES.noPositions],
    ["🛒 20450000000001", REPLIES.noPositions], ["🛒 2045, 0671234567", REPLIES.noPositions],
    ["🛒 2045, 0671234567 later"], ["🛒 123456789012 ✖️ 2", REPLIES.noPositions],
    ["🛒 1250+1300+1450", REPLIES.noPositions], ["🛒 confirm 123456789012 later"],
    ["🛒 000,071,334,852,190", REPLIES.noPositions], ["🛒 00000,71334,85219 later"],
    ["➕ https://hookahstore.com.ua/uk/coal/coconut/brand/77-%32%30%34%35%30%30%30%30%30%30%30%30%30%31", REPLIES.noPositions],
    ["➕ https://hookahstore.com.ua/uk/coal/coconut/brand/77-20450000000001", REPLIES.noPositions],
    ["звір 2045-0000-0000-01"], ["📦 confirm 123456789012 later"], ["💳 abc123ab456c"], ["✅ 2045 0000 0000 01"],
    ["➖ 1250+1300+1450", REPLIES.noPositions], ["💸 1250+1300+1450", PAYMENT_REPLIES.invalidRefund],
    ["🛒 313, 650, 2055, 2303", REPLIES.articleQuantities], ["🛒 2045, 1234, 5678, 90", REPLIES.articleQuantities],
    ["🛒 1072*1, 1180*1, 2260*1", REPLIES.articleQuantities],
  ].map(([text, answer], index) => [index % 2 ? asCaption(say(text)) : say(text), answer]);
  for (const [update] of cases) {
    await delivered(update);
    const queued = await forMessage(update).first();
    assert.equal(queued.positions, null);
    assert.doesNotMatch(JSON.stringify(queued), secrets);
  }
  await bind({ offline: true });
  const before = await f.orderRow(order);
  await recoverIncomingOrders(strapi, order.id);
  for (const [update, answer] of cases) {
    await delivered(update);
    const comment = await readComment(update);
    assert.equal(comment.text, "[tracking]");
    assert.ok(comment.summary.endsWith("[tracking]"));
    assert.equal(comment.commandState.outcome, answer ? "rejected" : undefined);
    assert.deepEqual(answersTo(update), answer ? [answer] : []);
    assert.doesNotMatch(JSON.stringify([comment, replies(), logs.logged]).replace(/[ ,-]/g, ""), secrets);
  }
  assert.deepEqual(await f.orderRow(order), before);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions(), []);
});

test("a failed payment format hint never logs the private operand", async (t) => {
  const { bind, say } = await discussion();
  await bind();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("sendMessage", new Error("private 20450000000001"));
  await delivered(say("💳 20450000000001"));
  assert.equal(replies().length, 1);
  assert.doesNotMatch(JSON.stringify(logs.logged), /20450000000001/);
});

test("early duplicate decrements run before the first bound command and never move stock twice", async () => {
  const { product, order, bind, say } = await discussion();
  const remove = say("➖ 1 x1");
  await Promise.all([delivered(remove), delivered(remove)]);
  assert.equal(await readComment(remove), null);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  await bind();
  resetOrderTelegramHandler(strapi);
  await delivered(say("👌"));
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await f.storedItems(order))[0].quantity, 1);
  assert.equal(reactions()[0].params.message_id, remove.message.message_id);
  await delivered(remove);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.equal(reactions().length, 2);
});

test("early status and its same-second edits keep event order before a bound note", async () => {
  const { order, bind, say } = await discussion();
  const original = say("👌");
  const firstEdit = edit(original, "❌");
  const latest = edit(original, "📦");
  for (const event of [original, latest, firstEdit]) await delivered(event);
  await bind();
  await delivered(say("call back"));
  assert.equal(await f.statusOf(order), SHIPPED);
  const comment = await readComment(original);
  assert.equal(comment.text, "📦");
  assert.equal(comment.commandState.updateId, latest.update_id);
  assert.equal(new Date(comment.editedAt).getTime(), latest.edited_message.edit_date * 1000);
  assert.equal(Number(comment.authorId), 501);
  assert.equal(reactions().length, 1);
  await delivered(firstEdit);
  await delivered(original);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(reactions().length, 1);
});

for (const [action, text, refusal] of [
  ["status", "❌", REPLIES.notAdmin],
  ["quantity", "➖ 1 x1", REPLIES.notAdmin],
  ["payment", "💳", PAYMENT_REPLIES.notAdmin],
  ["parcel", "📦 20450000009601", trackingReplies.denied],
]) {
  test(`a demotion blocks a new ${action} command even after a successful order action`, async () => {
    const { order, product, bind, say } = await discussion();
    await bind();
    await delivered(say("👌"));
    assert.equal(await f.statusOf(order), CONFIRMED);
    const before = await f.orderRow(order);
    client.calls.length = 0;
    client.member = nonAdmin;
    const command = say(text);
    await delivered(command);
    assert.deepEqual(answersTo(command), [refusal]);

    resetOrderTelegramHandler(strapi);
    client.member = (id) => ({ status: "creator", user: { id } });
    await delivered(command);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
    assert.deepEqual(answersTo(command), [refusal]);
    assert.deepEqual(reactions(), []);
    assert.deepEqual(client.calls.filter(({ method }) => method === "getChatMember").map(({ params }) => params),
      [{ chat_id: GROUP_ID, user_id: command.message.from.id }]);
  });
}

test("early cancellation is denied after a demotion and never reopens", async () => {
  const previous = await postedOrder();
  await delivered(previous.copy);
  const admin = fixture("admin-comment");
  Object.assign(admin.message, { message_thread_id: previous.thread, message_id: newId(), text: "👌" });
  await delivered(admin);
  const { order, bind, say } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  const call = client.call.bind(client);
  client.call = (method, params) => method === "getChatMember" ? nonAdmin(params.user_id) : call(method, params);
  await bind();
  await delivered(say("note"));
  client.call = call;
  resetOrderTelegramHandler(strapi);
  await delivered(cancel);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await readComment(cancel)).commandState.outcome, "denied");
  assert.deepEqual(replies(), [REPLIES.notAdmin]);
});

const editDuringAuthorization = async (original, ...edits) => {
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.call.bind(client);
  const transactionStates = [];
  let paused = false;
  client.call = async (method, params) => {
    transactionStates.push(strapi.db.inTransaction());
    if (method === "getChatMember" && !paused) {
      paused = true;
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const initial = delivered(original);
  await checking.promise;
  try {
    resetOrderTelegramHandler(strapi);
    for (const correction of edits) await delivered(correction);
  } finally {
    resume.resolve();
    await initial;
  }
  assert.equal(transactionStates.includes(true), false);
  client.call = call;
};

const metadataUpdate = ({ message }) => ({
  update_id: newId(),
  edited_message: { ...message, edit_date: message.date, has_protected_content: true },
});

for (const format of ["text", "caption"]) {
  test(`a queued numeric article in a ${format} survives metadata only and refuses a real edit`, async () => {
    const { product, order, say, bind } = await discussion();
    const message = `🛒 ${product.odId} ✖️ 2`;
    const original = say(message);
    const changed = say(message);
    const correction = edit(changed, `🛒 ${product.odId}`);
    if (format === "caption") [original, changed, correction].forEach(asCaption);
    const metadata = metadataUpdate(original);
    for (const event of [changed, correction, original, metadata, metadata]) await delivered(event);
    const queued = await forMessage(original).first();
    assert.equal(queued.kind, "addition");
    assert.equal(queued.positions, null);
    await bind({ offline: true });
    await recoverIncomingOrders(strapi, order.id);
    const receipt = (await readComment(original)).commandState.receipt;
    assert.ok(receipt);
    resetOrderTelegramHandler(strapi);
    for (const event of [original, changed, metadata, correction, original]) await delivered(event);
    const saved = await readComment(original);
    assert.equal(saved.text, message);
    assert.equal(saved.commandState.outcome, "items");
    assert.equal(saved.commandState.receipt, receipt);
    assert.equal((await readComment(changed)).commandState.outcome, "rejected");
    assert.deepEqual(answersTo(changed), [REPLIES.edited]);
    const journal = await strapi.db.query(ORDER_CHANGE_UID).findMany({ where: { order: { id: order.id } } });
    assert.deepEqual(journal.map(({ commentMessageId }) => Number(commentMessageId)), [original.message.message_id]);
    assert.deepEqual((await f.storedItems(order)).map(({ position, quantity }) => [position, quantity]), [[1, 2], [2, 2]]);
    assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
    assert.equal(reactions().length, 1);
    assert.deepEqual(await forMessage(original), []);
    assert.deepEqual(await forMessage(changed), []);
  });
}

for (const [kind, text] of [["items", "➖ 1 x1"], ["payment", "💳"], ["tracking", "📦 20450000003456"]]) {
  for (const timing of ["authorization", "backoff"]) {
    test(`unchanged metadata preserves ${kind} during ${timing}`, { timeout: 12000 }, async (t) => {
      const { product, order, say, bind } = await discussion();
      await bind();
      const ttn = String(20450000000000 + newId());
      const original = say(kind === "tracking" ? "📦 " + ttn : text);
      if (kind === "payment") asCaption(original);
      const metadata = metadataUpdate(original);
      if (timing === "authorization") {
        await editDuringAuthorization(original, metadata, metadata);
      } else {
        await interruptCommand(t, original);
        metadata.edited_message.edit_date += 1;
        await delivered(metadata);
        await resumeCommand(order, original);
      }
      const saved = await readComment(original);
      assert.equal(saved.commandState.outcome, kind);
      assert.deepEqual(await forMessage(original), []);
      resetOrderTelegramHandler(strapi);
      for (const update of [metadata, original, metadata, original]) await delivered(update);
      const replayed = await readComment(original);
      assert.equal(replayed.commandState.outcome, kind);
      assert.equal(replayed.commandState.receipt, saved.commandState.receipt);
      assert.deepEqual(replayed.commandState.decision, saved.commandState.decision);
      assert.equal(Boolean((await f.orderRow(order)).paid), kind === "payment");
      assert.equal((await f.storedItems(order))[0].quantity, kind === "items" ? 1 : 2);
      assert.deepEqual(await f.stock(product), Array(4).fill(kind === "items" ? 5 : 4));
      const { shipments } = await readTracking(f.db, order.id);
      assert.deepEqual(shipments.map(({ ttn }) => ttn), kind === "tracking" ? [ttn] : []);
      assert.equal(reactions().length, kind === "tracking" ? 0 : 1);
      assert.equal(answersTo(original).length, kind === "payment" ? 0 : 1);
      assert.doesNotMatch(JSON.stringify([saved, replayed, replies()]), new RegExp(ttn));
    });
  }

  test(`returning to the original ${kind} after a real edit cannot revive it`, async () => {
    const { order, say, bind } = await discussion();
    const original = say(text);
    const change = edit(original, kind === "tracking" ? "📦 20450000003457" : "stop");
    const back = metadataUpdate(original);
    for (const event of [original, change, back, back]) await delivered(event);
    await bind({ offline: true });
    const before = await f.orderRow(order);
    await recoverIncomingOrders(strapi, order.id);
    for (const event of [original, change, back]) await delivered(event);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
    assert.equal((await readComment(original)).commandState.outcome, "rejected");
    assert.deepEqual(replies(), [kind === "payment" ? PAYMENT_REPLIES.edited : REPLIES.edited]);
    assert.doesNotMatch(JSON.stringify([await readComment(original), replies()]), /2045000000345/);
  });
}

test("matching text without proof of the same submitted command still needs a fresh message", async () => {
  const { order, say, bind } = await discussion();
  const early = say("💳");
  await delivered(metadataUpdate(early));
  await delivered(early);
  const otherAuthor = say("💳");
  const otherPhoto = asCaption(say("💳"));
  const otherSource = say("💳");
  const otherTime = say("💳");
  const newFormat = say("📦 20450000003458");
  for (const [original, changes] of [
    [otherAuthor, { from: { id: 502, first_name: "Member" } }],
    [otherPhoto, { photo: [{ file_id: "another" }] }],
    [otherSource, { text: undefined, caption: "💳", photo: [{ file_id: "photo" }] }],
    [otherTime, { date: otherTime.message.date - 1 }],
    [newFormat, { text: "📦 2045 0000 0034 58" }],
  ]) {
    await delivered(original);
    const update = metadataUpdate(original);
    Object.assign(update.edited_message, changes);
    await delivered(update);
  }
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  for (const original of [early, otherAuthor, otherPhoto, otherSource, otherTime, newFormat]) {
    await delivered(original);
    assert.equal((await readComment(original)).commandState.outcome, "rejected");
    assert.equal(answersTo(original).length, 1);
  }
  assert.equal(Boolean((await f.orderRow(order)).paid), false);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(reactions(), []);
});

test("unchanged metadata in an unlinked discussion preserves the original sender and checks current rights", async () => {
  const { order, say, bind } = await discussion();
  const payment = asCaption(say("💳"));
  const remove = say("➖ 1 x1");
  remove.message.from.id = 502;
  for (const command of [payment, remove]) {
    await delivered(command);
    await delivered(metadataUpdate(command));
  }
  client.member = (id) => id === 501 ? nonAdmin(id) : { status: "administrator", user: { id } };
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  client.member = (id) => ({ status: "administrator", user: { id } });
  await delivered(payment);
  assert.equal(Boolean((await f.orderRow(order)).paid), false);
  assert.deepEqual(answersTo(payment), [PAYMENT_REPLIES.notAdmin]);
  assert.equal((await f.storedItems(order))[0].quantity, 1);
  assert.deepEqual(reactions().map(({ params }) => params.message_id), [remove.message.message_id]);
});

test("unchanged metadata cannot move a pending cancellation past a newer decision", async (t) => {
  const { order, say, bind, product } = await discussion();
  await bind();
  const original = say("🚫");
  await interruptCommand(t, original);
  await delivered(say("👌"));
  const metadata = metadataUpdate(original);
  metadata.edited_message.edit_date += 1;
  await delivered(metadata);
  await resumeCommand(order, original);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(answersTo(original), [REPLIES.stale]);
});

test("matching text without proof cannot validate a pending cancellation", async () => {
  const { order, product, say, bind } = await discussion();
  const early = say("🚫");
  const otherAuthor = say("🚫");
  const changed = metadataUpdate(otherAuthor);
  changed.edited_message.from = { id: 502, first_name: "Member" };
  for (const event of [metadataUpdate(early), early, otherAuthor, changed]) await delivered(event);
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  for (const original of [early, otherAuthor]) {
    await delivered(original);
    assert.deepEqual(answersTo(original), [REPLIES.edited]);
  }
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions(), []);
});

test("unchanged metadata keeps the committed status receipt and fences a delayed same-second edit", async () => {
  const { order, say, bind } = await discussion();
  await bind();
  const original = say("👌");
  await delivered(original);
  const receipt = (await readComment(original)).commandState;
  const delayed = edit(original, "❌");
  const metadata = metadataUpdate(original);
  for (const event of [metadata, delayed, original, metadata]) await delivered(event);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal(reactions().length, 1);
  const saved = (await readComment(original)).commandState;
  assert.equal(saved.receipt, receipt.receipt);
  assert.deepEqual(saved.decision, receipt.decision);
  await delivered(edit(original, "📦"));
  assert.equal(await f.statusOf(order), SHIPPED);
});

for (const late of [true, false]) {
  test(`unchanged metadata during authorization fences an older status edit ${late ? "after" : "before"} commit`, async () => {
    const { order, say, bind, product } = await discussion();
    await bind();
    const original = say("👌");
    const delayed = edit(original, "🚫");
    const metadata = metadataUpdate(original);
    await editDuringAuthorization(original, metadata, ...(late ? [] : [delayed]));
    await recoverIncomingOrders(strapi, order.id);
    await delivered(delayed);
    assert.equal(await f.statusOf(order), CONFIRMED);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal(reactions().length, 1);
    assert.equal((await readComment(original)).commandState.decision.updateId, original.update_id);
  });
}

for (const [name, first, replacement] of [
  ["supplier cancellation", "🚫", "waiting"], ["shipping", "📦", "📦 не відправлено"],
  ["caption", "✅", "later"], ["undated edit", "🚫", "waiting"],
  ["payment", "💳", "💸"], ["decrement", "➖ 1 x1", "➖ 1 x2"],
  ["supplier removal", "🚫 1", "waiting"], ["addition", null, "do not add"],
  ["registration", "📦 20450000003141", "📦 20450000003142"],
  ["status to payment", "🚫", "💳"], ["status to item", "🚫", "➖ 1"], ["status to parcel", "🚫", "📦 20450000003143"],
]) {
  test(`an edit during the original rights check prevents a stale ${name}`, { timeout: 12000 }, async () => {
    const { product, order, bind, say } = await discussion({ twoLines: true });
    await bind();
    const original = say(first ?? `➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${product.compositeId}`);
    const correction = edit(original, replacement);
    if (name === "undated edit") delete correction.edited_message.edit_date;
    if (name === "caption") {
      for (const message of [original.message, correction.edited_message]) {
        message.photo = [{ file_id: "photo" }];
        message.caption = message.text;
        delete message.text;
      }
    }
    const before = await f.orderRow(order);
    await editDuringAuthorization(original, correction);
    resetOrderTelegramHandler(strapi);
    for (const update of [original, correction, original]) await delivered(update);
    await recoverIncomingOrders(strapi, order.id);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
    assert.deepEqual(await forMessage(original), []);
    const comment = await readComment(original);
    assert.equal(comment.commandState.outcome, "rejected");
    assert.equal(comment.commandState.updateId, correction.update_id);
    assert.equal(comment.statusSet, null);
    assert.deepEqual(reactions(), []);
    assert.deepEqual(replies(), [first === "💳" ? PAYMENT_REPLIES.edited : REPLIES.edited]);
    assert.doesNotMatch(JSON.stringify([comment, replies()]), /2045000000314/);
  });
}

for (const timing of ["authorization", "backoff"]) {
  for (const [replacement, status] of [["👌", CONFIRMED], ["📦", SHIPPED], ["📦 ready", PROCESSING]]) {
    test(`only the latest status correction takes effect during ${timing} (${replacement})`, { timeout: 12000 }, async (t) => {
      const { product, order, bind, say } = await discussion();
      await bind();
      const original = say("🚫");
      const obsolete = edit(original, "❌");
      const correction = edit(original, replacement);
      if (timing === "authorization") await editDuringAuthorization(original, correction, obsolete);
      else {
        await interruptCommand(t, original);
        await delivered(correction);
        await delivered(obsolete);
        await resumeCommand(order, original);
      }
      resetOrderTelegramHandler(strapi);
      for (const event of [obsolete, original, correction, original]) await delivered(event);
      assert.equal(await f.statusOf(order), status);
      assert.equal(await f.isReserved(order), true);
      assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
      assert.equal((await readComment(original)).text, replacement);
      assert.equal(reactions().length, status === PROCESSING ? 0 : 1);
      assert.deepEqual(replies(), status === PROCESSING ? [REPLIES.edited] : []);
      assert.deepEqual(await forMessage(original), []);
    });
  }
}

for (const timing of ["authorization", "backoff"]) {
  for (const [interruption, first, last, reversed, description] of [
    ["call back", "🚫", "🚫", false, "a note replaces a supplier cancellation"],
    ["💳", "❌", "❌", false, "a payment replaces a cancellation"],
    ["call back", "📦", "📦", true, "a delayed note interrupts a caption"],
    ["💳", "🚫", "🚫", true, "a delayed payment interrupts a supplier cancellation"],
    ["➖ 1", "👌", "🚫", false, "a removal precedes another status"],
    ["📦 20450000003991", "📦", "❌", true, "a delayed waybill interrupts a correction"],
  ]) {
    test(`a pending status stays inert after ${description} during ${timing}`, {
      timeout: 12000,
    }, async (t) => {
      const { product, order, bind, say } = await discussion();
      await bind();
      const original = say(first);
      const change = edit(original, interruption);
      const back = edit(original, last);
      for (const update of [change, back]) update.edited_message.edit_date += 1;
      if (first === "📦") {
        for (const update of [original, change, back]) asCaption(update);
      }
      const revisions = reversed ? [back, change] : [change, back];
      const before = await f.orderRow(order);
      if (timing === "authorization") {
        await editDuringAuthorization(original, ...revisions);
      } else {
        await interruptCommand(t, original);
        for (const revision of revisions) {
          resetOrderTelegramHandler(strapi);
          await delivered(revision);
        }
      }
      await resumeCommand(order, original);
      resetOrderTelegramHandler(strapi);
      for (const update of [original, back, change, original]) await delivered(update);
      assert.deepEqual(await f.orderRow(order), before);
      assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
      assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
      assert.equal(await trackingReceipt(original), undefined);
      assert.deepEqual(await forMessage(original), []);
      const saved = await readComment(original);
      assert.equal(saved.text, last);
      assert.equal(saved.commandState.updateId, back.update_id);
      assert.equal(saved.commandState.outcome, "rejected");
      assert.equal(saved.statusSet, null);
      assert.deepEqual(reactions(), []);
      assert.deepEqual(replies(), [REPLIES.edited]);
      assert.doesNotMatch(JSON.stringify([saved, replies()]), /20450000003991|call back/);
    });
  }
}

for (const loss of ["already saved", "purged after admission", "retired before recovery"]) {
  test(`a late status cannot skip a nonstatus edit that was ${loss}`, async (t) => {
    const { product, order, bind, say } = await discussion();
    const original = say("👌");
    const interruption = edit(original, "call back");
    const correction = edit(original, "🚫");
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    if (loss === "already saved") await bind();
    if (loss === "retired before recovery") await delivered(original);
    await delivered(correction);
    await delivered(interruption);
    if (loss !== "retired before recovery") await delivered(original);
    if (loss !== "already saved") {
      const prior = () => forMessage(original).where({ update_id: interruption.update_id });
      assert.equal(await prior().update({ expires_at: 0 }), 1);
      await pruneIncoming(strapi);
      if (loss === "purged after admission") {
        await prior().update({ expires_at: 0 });
        await pruneIncoming(strapi);
        assert.deepEqual(await prior(), []);
      }
      await bind({ offline: true });
    }
    resetOrderTelegramHandler(strapi);
    await recoverIncomingOrders(strapi, order.id);
    await delivered(original);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal((await readComment(original)).text, "🚫");
    assert.deepEqual(reactions(), []);
    assert.deepEqual(replies(), [REPLIES.edited]);
  });
}

test("an interrupted pending completion cannot delay a separate refund", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const original = say("✅");
  await interruptCommand(t, original);
  await delivered(edit(original, "wait"));
  await delivered(metadataUpdate(original));
  const refund = say("💸 10");
  await delivered(refund);
  assert.deepEqual(answersTo(refund), [PAYMENT_REPLIES.notPaid]);
  await resumeCommand(order, original);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(answersTo(original), [REPLIES.edited]);
});

test("a delayed note during authorization still interrupts a later status saved without an update id", {
  timeout: 12000,
}, async () => {
  const { order, product, say, bind } = await discussion();
  await bind();
  const original = say("👌");
  const note = edit(original, "call back");
  const latest = edit(original, "🚫");
  note.edited_message.edit_date += 1;
  latest.edited_message.edit_date += 2;
  delete latest.update_id;
  await delivered(latest);
  await editDuringAuthorization(original, note);
  await resumeCommand(order, original);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal((await readComment(original)).text, "🚫");
  assert.deepEqual(replies(), [REPLIES.edited]);
  assert.deepEqual(reactions(), []);
});

test("a same-second correction without update ids can supersede one received before the original", async () => {
  const { order, product, say, bind } = await discussion();
  const original = say("🚫");
  const obsolete = edit(original, "❌");
  const latest = edit(original, "📦");
  for (const update of [obsolete, original, latest]) {
    delete update.update_id;
    await delivered(update);
  }
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  for (const update of [original, obsolete, latest]) await delivered(update);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal(reactions().length, 1);
  assert.deepEqual(replies(), []);
});

test("a new note during authorization supersedes an active status correction even on replay", { timeout: 12000 }, async () => {
  const { order, product, say, bind } = await discussion();
  await bind();
  const original = say("👌");
  await delivered(original);
  const correction = edit(original, "🚫");
  const latest = edit(original, "wait");
  delete correction.update_id;
  delete latest.update_id;
  resetOrderTelegramHandler(strapi);
  await editDuringAuthorization(correction, latest);
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await readComment(original)).text, "wait");
  resetOrderTelegramHandler(strapi);
  for (const update of [correction, original, latest]) await delivered(update);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal(reactions().length, 1);
  assert.deepEqual(replies(), []);
});

test("an edit during the original rights check cannot consume a tracking proposal", { timeout: 12000 }, async () => {
  const { order, bind, say } = await discussion();
  await bind();
  await delivered(say("📦 20450000003144"));
  const removal = say("📦➖ 1");
  await delivered(removal);
  const { token } = await trackingReceipt(removal);
  const line = confirmationFor(removal);
  const approval = say(line);
  const correction = edit(approval, "hold");
  await editDuringAuthorization(approval, correction);
  await delivered(approval);
  await delivered(correction);
  assert.equal((await trackingReceipt(removal)).token, token);
  assert.equal(await trackingReceipt(approval), undefined);
  assert.deepEqual(answersTo(approval), [REPLIES.edited]);
  assert.equal((await readTracking(f.db, order.id)).shipments.length, 1);
  await delivered(say(line));
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
});

test("a late original waits for an already claimed status edit before saving its comment", {
  timeout: 12000,
}, async (t) => {
  const { product, order, bind, say } = await discussion();
  await bind();
  const original = say("👌");
  const correction = edit(original, "❌");
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let second;
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_UID],
    async beforeFindOne({ params }) {
      if (params.where.id !== order.id) return;
      unsubscribe();
      const call = client.call.bind(client);
      client.call = async (method, params) => {
        if (method === "getChatMember") {
          checking.resolve();
          await resume.promise;
        }
        return call(method, params);
      };
      resetOrderTelegramHandler(strapi);
      second = delivered(original);
      await Promise.race([second, checking.promise]);
      client.call = call;
    },
  });
  t.after(unsubscribe);
  try {
    await delivered(correction);
  } finally {
    resume.resolve();
    await second;
  }
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal((await readComment(original)).text, "❌");
  await delivered(original);
  await delivered(correction);
  assert.deepEqual(await f.stock(product), [6, 6, 6, 6]);
  assert.equal(reactions().length, 1);
  assert.deepEqual(await forMessage(original), []);
});

test("one write failure reply follows a failed permissions lookup across repeated deliveries", async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const original = say("👌");
  await delivered(original);
  const correction = edit(original, "❌");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("unreachable"));
  assert.equal((await post(correction)).status, 500);
  client.failures.clear();
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_COMMENT_UID],
    beforeUpdate({ params }) {
      if (params.data.statusSet === CANCELLED) throw new Error("write failure");
    },
  });
  t.after(unsubscribe);
  for (let i = 0; i < 2; i++) {
    resetOrderTelegramHandler(strapi);
    assert.equal((await post(correction)).status, 500);
  }
  assert.deepEqual(replies(), [REPLIES.failed]);
  assert.equal(await f.statusOf(order), CONFIRMED);
  unsubscribe();
  await delivered(correction);
  assert.equal(await f.statusOf(order), CANCELLED);
});

const pending = () => f.db("order_incoming");
const forMessage = (update) => pending().where({ message_id: update.message.message_id });

// Use the old envelope format on a real, unbound inbox row, independent of today's parser.
const enqueueLegacy = async ({ messageId: channel }, update, kind, tracking, syntax) => {
  await delivered(update);
  const message = update.message ?? update.edited_message;
  const job = () => pending().where({ message_id: message.message_id, update_id: update.update_id });
  const { event_key } = await job().first();
  const described = describeMessage(message, GROUP_ID, CHANNEL_ID);
  if (tracking) described.text = "[tracking]";
  const event = { described, channel, thread: message.message_thread_id, updateId: update.update_id,
    isEdit: Boolean(update.edited_message), tracking, syntax };
  const secret = strapi.config.get("admin.secrets.encryptionKey") || strapi.config.get("server.app.keys")[0];
  const key = hkdfSync("sha256", secret, "", "order-telegram-incoming-v1", 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(event_key));
  const body = Buffer.concat([cipher.update(JSON.stringify(event)), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  assert.equal(await job().update({ payload, kind }), 1);
};

for (const [kind, label, text] of [
  ["note", "delivery cost", "↩️ 180"], ["note", "delivery reversal", "↩️↩️"],
  ["note", "refund choice", "💸💳 00000000000000000001"],
  ["note", "cart text", "🛒 ARTICLE"], ["note", "cart caption", "🛒 ARTICLE"],
  ["payment", "payment", "💳↩️"], ["payment", "refund", "💸↩️"],
  ["items", "client removal", "➖ 1 ✖️ 1"], ["items", "supplier removal", "🚫 1 ✖ 1"],
  ["items", "link", "➕ https://hookahstore.com.ua/uk/coal/coconut/brand/LINK ✖️ 2"],
]) {
  test(`legacy admission of ${label} cannot gain a new effect on recovery or replay`, async () => {
    const flow = await discussion();
    const { product, order, bind, say } = flow;
    const original = say(text.replace("ARTICLE", product.odId).replace("LINK", product.compositeId));
    if (label === "cart caption") asCaption(original);
    await enqueueLegacy(flow, original, kind);
    await bind({ offline: true });
    if (label === "delivery reversal") await f.orders().where({ id: order.id }).update({ delivery_loss: 180 });
    if (kind === "payment") await f.orders().where({ id: order.id }).update({ paid: true, refund: "full" });
    const before = await f.orderRow(order);
    resetOrderTelegramHandler(strapi);
    await recoverIncomingOrders(strapi, order.id);
    assert.deepEqual(await forMessage(original), []);
    if (label === "refund choice") assert.equal((await readComment(original)).text, "[tracking]");
    assert.deepEqual(await f.orderRow(order), before);
    for (const update of [original, metadataUpdate(original), original]) await delivered(update);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal((await readComment(original)).commandState.outcome, undefined);
    assert.deepEqual(client.calls, []);
  });
}

test("earlier strict captions remain notes while current loss commands recover independently", async () => {
  const flow = await discussion();
  const { product, order, bind, say } = flow;
  const caption = asCaption(say("↩️ 180"));
  const saved = say("↩️↩️");
  const cart = say("🛒 " + product.odId);
  await enqueueLegacy(flow, caption, "note", undefined, 2);
  await enqueueLegacy(flow, cart, "addition", undefined, 2);
  await bind({ offline: true });
  await saveComment(strapi, order.id, describeMessage(saved.message, GROUP_ID, CHANNEL_ID), { syntax: 2 });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi, order.id);
  assert.equal((await f.orderRow(order)).delivery_loss, null);
  assert.deepEqual(await f.stock(product), [3, 3, 3, 3]);
  const current = asCaption(say("↩️ 250"));
  await delivered(current);
  for (const update of [caption, metadataUpdate(saved), saved, caption]) await delivered(update);
  assert.equal((await f.orderRow(order)).delivery_loss, 250);
  assert.deepEqual(answersTo(saved), []);
  assert.deepEqual(answersTo(caption), []);
  await delivered(say("↩️↩️"));
  assert.equal((await f.orderRow(order)).delivery_loss, null);
});

test("legacy admission of a parcel shortcut cannot resume a paused shipment or replace a pending status", async () => {
  const flow = await discussion();
  const { order, bind, say } = flow;
  const ttn = String(20450000000000 + newId());
  const register = say("📦 " + ttn);
  await enqueueLegacy(flow, say("📦"), "status");
  await enqueueLegacy(flow, register, "tracking", { type: "tracking", kind: "add", slot: 1, total: 1, ttn });
  await enqueueLegacy(flow, say("👌"), "status");
  const resume = say("📦▶️");
  await enqueueLegacy(flow, resume, "status");
  const original = say("👌");
  await enqueueLegacy(flow, original, "status");
  await enqueueLegacy(flow, edit(original, "📦▶️"), "status");
  await enqueueLegacy(flow, edit(original, "❌"), "status");
  await bind({ offline: true });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await readComment(original)).commandState.outcome, "rejected");
  assert.equal((await readComment(register)).text, "[tracking]");
  assert.equal((await readTracking(f.db, order.id)).shipments[0].ttn, ttn);
  assert.equal(await trackingReceipt(resume), undefined);
  await delivered(resume);
  assert.equal(await trackingReceipt(resume), undefined);
  assert.deepEqual(answersTo(resume), []);
  const current = say("📦▶️");
  await delivered(current);
  assert.ok((await trackingReceipt(current)).proposal);
});

test("a saved legacy note stays inert on the first replay and after a metadata edit", async () => {
  const { product, order, bind, say } = await discussion();
  await bind();
  const before = await f.orderRow(order);
  for (const editFirst of [false, true]) {
    const note = say("🛒 " + product.odId);
    await saveComment(strapi, order.id, describeMessage(note.message, GROUP_ID, CHANNEL_ID));
    if (editFirst) await delivered(metadataUpdate(note));
    resetOrderTelegramHandler(strapi);
    await delivered(note);
    assert.deepEqual(await f.orderRow(order), before);
    await delivered(note);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.deepEqual(client.calls, []);
  }
});

test("a saved legacy note awaiting replay cannot block a later addition", async () => {
  const { order, product, say, bind } = await discussion();
  const note = say("🛒 " + product.odId);
  await delivered(note);
  await bind({ offline: true });
  await saveComment(strapi, order.id, describeMessage(note.message, GROUP_ID, CHANNEL_ID));
  await forMessage(note).update({ ready_at: Date.now() + 60000 });
  const fresh = say("🛒 " + product.odId + " ✖️ 2");
  await delivered(fresh);
  assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
  await resumeCommand(order, note);
  assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
  assert.deepEqual(answersTo(note), []);
});

test("a masked legacy tracking attempt cannot become a shortcut after a retry", async () => {
  const flow = await discussion();
  const { order, bind, say } = flow;
  const attempt = say("📦🔁 1/1 20450000003641");
  await enqueueLegacy(flow, attempt, "tracking", { type: "tracking", kind: "invalid" });
  const saved = say("📦🔁 1/1 20450000003642");
  await bind({ offline: true });
  const message = describeMessage(saved.message, GROUP_ID, CHANNEL_ID);
  await saveComment(strapi, order.id, { ...message, text: "[tracking]" });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi, order.id);
  for (const update of [saved, attempt, saved, attempt]) await delivered(update);
  assert.equal(await trackingReceipt(saved), undefined);
  assert.equal((await trackingReceipt(attempt)).proposal, null);
  assert.equal((await readComment(attempt)).text, "[tracking]");
  assert.deepEqual(answersTo(saved), []);
  assert.deepEqual(answersTo(attempt), [trackingReplies.invalid]);
});

test("legacy links and fresh cart captions recover once across interrupted authorization", async (t) => {
  for (const legacy of [true, false]) {
    const flow = await discussion();
    const { product, order, bind, say } = flow;
    const command = legacy ? say("➕ https://hookahstore.com.ua/uk/coal/coconut/brand/" + product.compositeId + " x2")
      : asCaption(say("🛒 " + product.odId + " ✖️ 2"));
    if (legacy) {
      await enqueueLegacy(flow, command, "addition");
      await bind({ offline: true });
    } else await bind();
    await interruptCommand(t, command);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    await resumeCommand(order, command);
    const receipt = (await readComment(command)).commandState.receipt;
    assert.ok(receipt);
    await delivered(command);
    assert.equal((await readComment(command)).commandState.receipt, receipt);
    assert.deepEqual(await f.stock(product), [2, 2, 2, 2]);
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), [2, 2]);
  }
});

const rejectOrderWrites = async (order, work) => {
  await f.db.raw(`create function reject_order_write() returns trigger language plpgsql as
    $$ begin raise exception 'write rejected'; end $$`);
  await f.db.raw(`create constraint trigger reject_order_write after update on orders
    deferrable initially deferred for each row when (new.id = ${order.id}) execute function reject_order_write()`);
  try {
    await work();
  } finally {
    await f.db.raw("drop trigger reject_order_write on orders");
    await f.db.raw("drop function reject_order_write()");
  }
};

const retryComment = async (order, update) => {
  assert.equal(await forMessage(update).whereNotNull("payload").update({ ready_at: 0 }), 1);
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi, order.id);
  await strapi.db.settleTransactionHooks();
};

const deferredWrites = { skip: dialect !== "postgres" && "requires deferred triggers" };
for (const [action, command, quantities, stock] of [
  ["removal", "➖ 1 x1", [1], 5], ["addition", "➕", [2, 1], 3], ["status", "👌", [2], 4], ["payment", "💳", [2], 4],
]) {
  test(`a delayed ${action} warns once before automatic recovery and applies once`, deferredWrites, async (t) => {
    const { order, product, bind, say } = await discussion();
    await bind();
    const update = say(action === "addition" ? `➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${product.compositeId}` : command);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    await rejectOrderWrites(order, async () => {
      for (let i = 0; i < 2; i++) {
        resetOrderTelegramHandler(strapi);
        assert.equal((await post(update)).status, 500);
      }
    });
    assert.deepEqual(reactions(), []);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    const [warning] = answersTo(update);
    assert.equal(answersTo(update).length, 1);
    assert.match(warning, /автоматич/iu);
    assert.match(warning, /не надсилай/iu);
    assert.match(warning, /зачекай.*перевір/iu);
    assert.doesNotMatch(warning, /не змінено|не записано|не виконано/iu);

    await retryComment(order, update);
    const repliesAfterRecovery = answersTo(update);
    await delivered(update);
    assert.deepEqual(answersTo(update), repliesAfterRecovery);
    assert.equal(reactions().length, 1);
    assert.deepEqual(await forMessage(update), []);
    assert.equal(await f.statusOf(order), action === "status" ? CONFIRMED : PROCESSING);
    assert.equal(Boolean((await f.orderRow(order)).paid), action === "payment");
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), quantities);
    assert.deepEqual(await f.stock(product), [stock, stock, stock, stock]);
    if (action === "removal") {
      await delivered(say(command));
      assert.equal(await f.statusOf(order), CANCELLED);
      assert.deepEqual(await f.stock(product), [6, 6, 6, 6]);
    }
  });
}

for (const [removals, expansion, positions, quantities, stock] of [
  [["➖ 1"], "another product", [1], [2, 1], [4, 5]],
  [["🚫 1"], "another product", [1], [2, 1], [4, 5]],
  [["➖ 1"], "the same product", [1], [2, 1], [3]],
  [["🚫 1"], "the same product", [1], [2, 1], [3]],
  [["➖ 1"], "a restoration", [1], [2, 2], [4, 4]],
  [["🚫 1"], "a restoration", [1], [2, 2], [4, 4]],
  [["➖ 1 x1", "➖ 1 x1"], "another product", [1], [1, 1], [5, 5]],
  [["🚫 1 x1", "🚫 1 x1"], "another product", [1], [1, 1], [0, 5]],
  [["➖ 1, 2"], "another product", [1, 2], [2, 2, 1], [4, 4, 5]],
  [["🚫 1"], "another product", null, [2, 1], [4, 5]],
]) {
  const assignment = positions ? `position${positions.length > 1 ? "s" : ""} ${positions.join(", ")}` : "no positions";
  test(`a parcel with ${assignment} supersedes ${removals.join(" then ")} before ${expansion}`, deferredWrites, async (t) => {
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    const run = async (retryFirst) => {
      const restore = expansion === "a restoration";
      const { order, bind, say } = await discussion({ twoLines: restore || positions?.length === 2 });
      await bind();
      const products = (await f.storedItems(order)).map(({ compositeId }) => compositeId);
      if (restore) await delivered(say("➖ 2"));
      if (expansion === "another product") products.push((await f.catalog.coal(6)).compositeId);
      const updates = removals.map(say);
      const parcel = say(`📦 ${20460000000000 + newId()}${positions ? ": " + positions.join(", ") : ""}`);
      const add = say(restore ? "➕ 2" : `➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${products.at(-1)}`);
      const assignments = async () => (await readTracking(f.db, order.id)).shipments.map((row) => row.positions);

      await rejectOrderWrites(order, async () => assert.equal((await post(updates[0])).status, 500));
      assert.equal(await forMessage(updates[0]).update({ ready_at: Date.now() + 60000 }), 1);
      for (const update of updates.slice(1)) await delivered(update);
      await delivered(parcel);
      assert.deepEqual(await assignments(), [positions]);
      assert.deepEqual(await forMessage(parcel), []);
      assert.deepEqual(await f.stock(products[0]), [4, 4, 4, 4]);
      if (retryFirst) await retryComment(order, updates[0]);
      await delivered(add);
      if (!retryFirst) await retryComment(order, updates[0]);

      const state = async () => ({
        lines: (await f.storedItems(order)).map(({ position, quantity }) => [position, quantity]),
        stock: await Promise.all(products.map(f.stock)),
        status: await f.statusOf(order),
        assignments: await assignments(),
        queued: await pending().where({ order_id: order.id }).pluck("id"),
        removal: (await readComment(updates.at(-1))).commandState.outcome,
        addition: (await readComment(add)).commandState.outcome,
      });
      const result = await state();
      const answers = replies();
      for (const update of [...updates, parcel, add]) await delivered(update);
      assert.deepEqual(await state(), result);
      assert.deepEqual(replies(), answers);
      return result;
    };
    const immediate = await run(true);
    assert.deepEqual(immediate, {
      lines: quantities.map((quantity, index) => [index + 1, quantity]),
      stock: stock.map((units) => Array(4).fill(units)),
      status: PROCESSING, assignments: [positions], queued: [], removal: "stale", addition: "items",
    });
    assert.deepEqual(await run(false), immediate);
  });
}

for (const [name, removal, mark, status, options = {}] of [
  ["payment", "➖ 1", "💳", PROCESSING, { paid: true }],
  ["shipment without a parcel", "🚫 1", "📦", SHIPPED, { restore: true }],
  ["completion", "➖ 1", "✅", DONE, { restore: true }],
  ["confirmation", "🚫 1", "👌", CONFIRMED],
  ["repeated confirmation", "➖ 1", "👌", CONFIRMED, { before: ["👌"] }],
  ["payment reset", "🚫 1", "💳 ні", PROCESSING, { before: ["💳"], paid: false }],
  ["refund", "➖ 1", "💸", PROCESSING, { before: ["💳"], paid: true, refund: "full" }],
  ["refund reset", "🚫 1", "💸 ні", PROCESSING, { before: ["💳", "💸"], paid: true, restore: true }],
  ["edit of an older status", "➖ 1", "📦", SHIPPED, { before: ["👌"], editStatus: true }],
  ["manual status change", "🚫 1", null, CONFIRMED],
  ["manual return to processing", "➖ 1 x1", null, PROCESSING, { cumulative: true }],
  ["removal of the other line", "➖ 1", "➖ 2", PROCESSING, { restore: true, removeLater: true }],
]) {
  test(`an expansion after ${name} preserves the superseded cancellation on retry`, deferredWrites, async (t) => {
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    const { before = [], paid = null, refund = null, restore, editStatus, cumulative, removeLater } = options;
    const run = async (retryFirst) => {
      const { order, bind, say } = await discussion({ twoLines: restore });
      await bind();
      const [firstLine, other = await f.catalog.coal(6)] = await f.storedItems(order);
      if (restore && !removeLater) await delivered(say("➖ 2"));
      const initial = before.map(say);
      for (const update of initial) await delivered(update);
      const first = say(removal);
      await rejectOrderWrites(order, async () => assert.equal((await post(first)).status, 500));
      assert.equal(await forMessage(first).update({ ready_at: Date.now() + 60000 }), 1);
      const last = cumulative ? say(removal) : first;
      if (cumulative) await delivered(last);
      const decision = editStatus ? edit(initial[0], mark) : mark && say(mark);
      if (decision) await delivered(decision);
      else {
        if (status === PROCESSING) await f.updateOrder(order, { orderStatus: CONFIRMED });
        await f.updateOrder(order, { orderStatus: status });
        assert.equal((await f.orderRow(order)).status_comment_id, null);
      }
      const current = await f.orderRow(order);
      assert.deepEqual([current.status, current.paid, current.refund], [status, paid, refund]);
      assert.deepEqual(await f.stock(firstLine.compositeId), [4, 4, 4, 4]);
      if (retryFirst) await retryComment(order, first);
      const add = say(restore ? "➕ 2" : `➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${other.compositeId}`);
      await delivered(add);
      if (!retryFirst) await retryComment(order, first);

      const state = async () => {
        const row = await f.orderRow(order);
        return {
          lines: (await f.storedItems(order)).map(({ position, quantity }) => [position, quantity]),
          stock: [await f.stock(firstLine.compositeId), await f.stock(other.compositeId)],
          marks: [row.status, row.paid, row.refund],
          removal: (await readComment(last)).commandState.outcome,
          expansion: (await readComment(add)).commandState.outcome,
          queued: await pending().where({ order_id: order.id }).pluck("id"),
        };
      };
      const result = await state();
      const answers = replies();
      resetOrderTelegramHandler(strapi);
      for (const update of new Set([add, decision, last, first].filter(Boolean))) await delivered(update);
      assert.deepEqual(await state(), result);
      assert.deepEqual(replies(), answers);
      return result;
    };
    const immediate = await run(true);
    assert.deepEqual(immediate, {
      lines: [[1, cumulative ? 1 : 2], [2, restore ? 2 : 1]],
      stock: [Array(4).fill(cumulative ? 5 : 4), Array(4).fill(restore ? 4 : 5)],
      marks: [status, paid, refund], removal: "stale", expansion: "items", queued: [],
    });
    assert.deepEqual(await run(false), immediate);
  });
}

test("a failed write asks for verification only after retirement, even if the reply is lost", deferredWrites, async (t) => {
  const { order, product, bind, say } = await discussion();
  await bind();
  const update = say("➖ 1 x1");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const atReply = [];
  const call = client.call;
  client.call = async function (method, params) {
    if (method === "sendMessage") {
      atReply.push({ locked: strapi.db.inTransaction(), retired: (await forMessage(update).first()).payload === null });
    }
    return call.call(this, method, params);
  };
  await rejectOrderWrites(order, async () => {
    assert.equal((await post(update)).status, 500);
    client.failures.set("sendMessage", new Error("private reply details"));
    for (let retry = 1; retry <= 7; retry++) {
      assert.equal(answersTo(update).length, 1);
      await retryComment(order, update);
    }
  });
  client.failures.clear();
  await delivered(update);
  await recoverIncomingOrders(strapi, order.id);
  assert.deepEqual(atReply, [{ locked: false, retired: false }, { locked: false, retired: true }]);
  const [, terminal] = answersTo(update);
  assert.match(terminal, /спроби.*перевір/iu);
  assert.doesNotMatch(terminal, /повторю|не змінено|не виконано/iu);
  assert.doesNotMatch(JSON.stringify(logs.logged), /private reply details/);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions(), []);
});

for (const changed of [false, true]) {
  test(`an interrupted final attempt ${changed ? "skips a replaced" : "notifies the original"} discussion once`, deferredWrites, async (t) => {
    const { order, bind, say, messageId } = await discussion();
    await bind();
    const update = say("💳");
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    await rejectOrderWrites(order, async () => assert.equal((await post(update)).status, 500));
    await forMessage(update).update({ attempts: 8 });
    if (changed) await f.db("order_posts").where({ channel_message_id: messageId }).update({ thread_message_id: newId() });
    await retryComment(order, update);
    await recoverIncomingOrders(strapi, order.id);
    assert.equal((await forMessage(update).first()).payload, null);
    assert.equal(answersTo(update).length, changed ? 1 : 2);
    assert.equal(Boolean((await f.orderRow(order)).paid), false);
  });
}

test("a shipping command keeps delivery errors private through a failed final write", deferredWrites, async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const update = say("📦");
  client.failures.set("sendMessage", new Error("private note"));
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await rejectOrderWrites(order, async () => {
    assert.equal((await post(update)).status, 500);
    await forMessage(update).update({ attempts: 7 });
    await retryComment(order, update);
  });
  assert.equal((await forMessage(update).first()).payload, null);
  assert.deepEqual(answersTo(update), [REPLIES.failed, REPLIES.exhausted]);
  assert.doesNotMatch(JSON.stringify(logs.logged), /private note/);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("an invalid membership response leaves the order command retryable until a current role is known", async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const confirm = say("👌");
  const member = client.member;
  for (const invalid of [
    null, { status: "unknown" }, { status: "unknown", user: { id: confirm.message.from.id } },
    { status: "administrator", user: { id: 502 } }, { status: "member", user: { id: 502 } },
  ]) {
    client.member = () => invalid;
    assert.equal((await post(confirm)).status, 500);
    assert.equal(Boolean((await forMessage(confirm).first()).denied), false);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(replies(), []);
    assert.deepEqual(reactions(), []);
  }
  client.member = member;
  await resumeCommand(order, confirm);
  await delivered(confirm);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal(reactions().length, 1);
  assert.deepEqual(await forMessage(confirm), []);
});

for (const status of ["administrator", "member"]) {
  test(`the ${status} role without a user leaves the order pending and does not block a new command`, async (t) => {
    const { order, product, bind, say } = await discussion();
    await bind();
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    const remove = say("➖ 1 x1");
    remove.message.from.first_name = "private-actor";
    const member = client.member;
    client.member = () => ({ status });
    const response = await post(remove);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "FAILED" });
    assert.equal(Boolean((await forMessage(remove).first()).denied), false);
    assert.equal((await f.storedItems(order))[0].quantity, 2);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.deepEqual(replies(), []);
    assert.deepEqual(reactions(), []);
    assert.match(JSON.stringify(logs.logged), /membership could not be verified/);
    assert.doesNotMatch(JSON.stringify(logs.logged), /private-actor|test-token|➖/);

    client.member = member;
    const other = await discussion();
    await other.bind();
    await delivered(other.say("👌"));
    assert.equal(await f.statusOf(other.order), CONFIRMED);
    await resumeCommand(order, remove);
    assert.equal((await f.storedItems(order))[0].quantity, 1);
    assert.deepEqual(await forMessage(remove), []);
    resetOrderTelegramHandler(strapi);
    await delivered(remove);
    assert.equal((await f.storedItems(order))[0].quantity, 1);
    assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
    assert.deepEqual(await forMessage(remove), []);
    assert.equal(reactions().filter(({ params }) => params.message_id === remove.message.message_id).length, 1);
    assert.equal(client.calls.filter(({ method }) => method === "getChatMember").length, 3);
  });
}

test("incoming work stays private until recovery and retains only the original actor and command", async () => {
  const { order, bind, say } = await discussion();
  const code = "20450000003751";
  const parcel = say(`📦 ${code}`);
  parcel.message.reply_to_message = { message_id: newId(), text: "unrelated-secret" };
  const ignored = [say("wrong thread"), say("wrong group"), say("bot")];
  ignored[0].message.message_thread_id = newId();
  ignored[1].message.chat.id = newId();
  ignored[2].message.from.is_bot = true;
  await Promise.all(ignored.map(delivered));
  await delivered(parcel);
  for (const event of ignored) assert.equal(await forMessage(event).first(), undefined);
  const stored = await forMessage(parcel).first();
  assert.ok(stored.payload);
  assert.doesNotMatch(JSON.stringify(stored), /20450000003751|unrelated-secret|test-token|Олег/);
  const uid = "api::order-incoming.order-incoming";
  const model = strapi.contentType(uid);
  assert.equal(model.pluginOptions["content-manager"].visible, false);
  assert.equal(model.pluginOptions["content-type-builder"].visible, false);
  assert.equal(model.attributes.payload.private, true);
  const displayed = strapi.plugin("content-manager").service("content-types").findDisplayedContentTypes();
  assert.ok(displayed.some((type) => type.uid === ORDER_COMMENT_UID));
  assert.ok(!displayed.some((type) => type.uid === uid));
  assert.equal(strapi.plugin("graphql").service("extension").shadowCRUD(uid).isDisabled(), true);
  const api = await strapi.service("admin::api-token-content-api").create({
    name: "incoming-read", description: "", type: "read-only", lifespan: null,
  });
  const auth = { authorization: `Bearer ${api.accessKey}` };
  assert.equal((await fetch(app.url + "/api/order-incomings", { headers: auth })).status, 404);
  const request = await adminClient(strapi, app.url);
  const response = await request("GET", `/content-manager/collection-types/${uid}`);
  assert.ok([403, 404].includes(response.status), `Content Manager returned ${response.status}`);
  assert.ok(!JSON.stringify(response.body).includes(stored.payload));

  await bind({ offline: true });
  for (const config of [{ botToken: "" }, { botToken: "99999:other" }, { groupId: "123" }, { channelId: "456" }]) {
    strapi.config.set("order-telegram", { ...CONFIG, ...config });
    await recoverIncomingOrders(strapi);
    assert.equal(await readComment(parcel), null);
  }
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "123456:rotated" });
  resetOrderTelegramHandler(strapi);
  await Promise.all([recoverIncomingOrders(strapi, order.id), recoverIncomingOrders(strapi)]);
  const comment = await readComment(parcel);
  assert.equal(comment.text, "[tracking]");
  assert.equal(Number(comment.authorId), 501);
  assert.equal((await f.db("order_tracking_shipments").where({ order_id: order.id }).first()).ttn, code);
  assert.doesNotMatch(JSON.stringify([comment, replies()]), /20450000003751|unrelated-secret/);
  assert.equal(await forMessage(parcel).first(), undefined);
  await delivered(parcel);
  assert.equal(replies().length, 1);
});

test("a pending note survives a restart and the recovery worker stops cleanly", async () => {
  const { bind, say, thread } = await discussion();
  const note = say("contact customer later");
  delete note.message.text;
  note.message.caption = "contact customer later";
  note.message.photo = [{ file_id: "private-picture" }];
  await delivered(note);
  await bind({ offline: true });
  resetOrderTelegramHandler(strapi);
  const worker = startIncomingOrders(strapi);
  try {
    assert.equal(startIncomingOrders(strapi), worker);
    await worker.tick();
    const comment = await readComment(note);
    assert.equal(comment.text, "contact customer later");
    assert.equal(comment.media, "photo");
    assert.ok(comment.link.endsWith(`?thread=${thread}`));
    assert.equal(new Date(comment.sentAt).getTime(), note.message.date * 1000);
    assert.equal(await forMessage(note).first(), undefined);
  } finally {
    await stopIncomingOrders(strapi);
  }
  const afterStop = await discussion();
  const other = afterStop.say("later");
  await delivered(other);
  await afterStop.bind({ offline: true });
  await worker.tick();
  assert.equal(await readComment(other), null);
  await recoverIncomingOrders(strapi, afterStop.order.id);
  assert.equal((await readComment(other)).text, "later");
});

test("a rejected inbox commit cannot acknowledge an early comment or leak the payload", {
  skip: dialect !== "postgres" && "requires deferred triggers",
}, async (t) => {
  const { bind, order, say } = await discussion();
  const cancel = say("❌");
  cancel.message.from.first_name = "rejected-incoming-body";
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  assert.equal(await f.db.schema.hasTable("order_incoming"), true);
  await f.db.raw(`create function reject_incoming() returns trigger language plpgsql as
    $$ begin raise exception 'rejected-incoming-body %', NEW.payload; end $$`);
  await f.db.raw(`create constraint trigger reject_incoming after insert on order_incoming
    deferrable initially deferred for each row execute function reject_incoming()`);
  try {
    assert.equal((await post(cancel)).status, 500);
    assert.equal(await forMessage(cancel).first(), undefined);
    assert.doesNotMatch(JSON.stringify(logs.logged), /rejected-incoming-body|test-token|payload/);
  } finally {
    await f.db.raw("drop trigger reject_incoming on order_incoming");
    await f.db.raw("drop function reject_incoming()");
  }
  await delivered(cancel);
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("an abandoned lease fences the old permission result and recovery keeps the denial final", async () => {
  const { bind, order, product, say } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  await bind({ offline: true });
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = (next, args) => next === "getChatMember" ? nonAdmin(args.user_id) : call(next, args);
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const slow = recoverIncomingOrders(strapi, order.id);
  await checking.promise;
  try {
    assert.equal(await forMessage(cancel).whereNotNull("owner").update({ ready_at: 0 }), 1);
    resetOrderTelegramHandler(strapi);
    await recoverIncomingOrders(strapi, order.id);
    assert.equal((await readComment(cancel)).commandState.outcome, "denied");
  } finally {
    resume.resolve();
    await slow;
    client.call = call;
  }
  await delivered(cancel);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(replies(), [REPLIES.notAdmin]);
});

test("restart retries the corrected status and lets an independent note through", async (t) => {
  const { bind, order, say } = await discussion();
  const original = say("👌");
  const correction = edit(original, "📦");
  await delivered(original);
  await delivered(correction);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("unreachable"));
  await recoverIncomingOrders(strapi, order.id);
  const note = say("check address");
  await delivered(note);
  assert.equal((await readComment(note)).text, "check address");
  assert.equal((await readComment(original)).text, "📦");
  assert.equal(await f.statusOf(order), PROCESSING);
  client.failures.clear();
  resetOrderTelegramHandler(strapi);
  await forMessage(original).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(reactions().length, 1);
  assert.deepEqual(await forMessage(original), []);
});

test("an item edit in the unbound queue refuses both quantities through retries", async (t) => {
  const { bind, order, product, say } = await discussion();
  const remove = say("➖ 1 x1");
  const correction = edit(remove, "➖ 1 x2");
  await delivered(remove);
  await delivered(correction);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("temporary"));
  await recoverIncomingOrders(strapi, order.id);
  await forMessage(remove).where({ is_edit: false }).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  client.failures.clear();
  resetOrderTelegramHandler(strapi);
  await forMessage(remove).where({ is_edit: false }).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal((await f.storedItems(order))[0].quantity, 2);
  assert.equal((await readComment(remove)).text, "➖ 1 x2");
  await delivered(remove);
  await delivered(correction);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions(), []);
  assert.deepEqual(replies(), [REPLIES.edited]);
  assert.equal((await readComment(remove)).commandState.outcome, "rejected");
  assert.deepEqual(await forMessage(remove), []);
});

test("a bound tracking edit in backoff refuses both parcel registrations", async (t) => {
  const { bind, order, say } = await discussion();
  await bind();
  const original = say("📦 20450000003752");
  const correction = edit(original, "📦 20450000003753");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("temporary"));
  assert.equal((await post(original)).status, 500);
  client.failures.clear();
  await delivered(correction);
  assert.doesNotMatch(JSON.stringify(await forMessage(original)), /2045000000375[23]/);
  resetOrderTelegramHandler(strapi);
  await delivered(original);
  await delivered(correction);
  await delivered(original);
  assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }).pluck("ttn"), []);
  assert.equal((await readComment(original)).commandState.outcome, "rejected");
  assert.deepEqual(replies(), [REPLIES.edited]);
  assert.doesNotMatch(JSON.stringify([logs.logged, await readComment(original), replies()]), /2045000000375[23]/);
  assert.deepEqual(await forMessage(original), []);
});

test("exhaustion and expiry discard private work with a bounded redacted signal", async (t) => {
  const { order, bind, say } = await discussion();
  const expired = say("❌");
  expired.message.from.first_name = "expired-private";
  const failed = say("❌");
  failed.message.from.first_name = "exhausted-private";
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await delivered(expired);
  await delivered(failed);
  await forMessage(expired).update({ expires_at: 0 });
  await recoverIncomingOrders(strapi);
  assert.equal((await forMessage(expired).first()).payload, null);
  await bind({ offline: true });
  client.failures.set("getChatMember", new Error("private-auth-message"));
  for (let i = 0; i < 12; i++) {
    await forMessage(failed).update({ ready_at: 0 });
    await recoverIncomingOrders(strapi, order.id);
  }
  assert.equal((await forMessage(failed).first()).payload, null);
  client.failures.clear();
  await delivered(expired);
  await delivered(failed);
  assert.equal(await f.statusOf(order), PROCESSING);
  const signals = logs.logged.filter(([entry]) => /expired|exhausted/.test(entry));
  assert.equal(signals.length, 2);
  assert.ok(signals.some(([entry]) => entry.includes(`Order ${order.id}`) && entry.includes("exhausted")));
  assert.doesNotMatch(JSON.stringify(logs.logged), /private|test-token|❌/);
  await pending().whereNull("payload").update({ expires_at: 0 });
  await recoverIncomingOrders(strapi);
  assert.equal(await forMessage(expired).first(), undefined);
  assert.equal(await forMessage(failed).first(), undefined);
});

const waitForLock = async (table, count = 1) => {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const rows = await f.db("pg_stat_activity").whereRaw("datname = current_database()")
      .where({ wait_event_type: "Lock" }).whereILike("query", `%${table}%`);
    if (rows.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Expected ${count} requests waiting for ${table}`);
};

test("an edit waiting for a payment leaves the post available to the locked order", {
  skip: dialect !== "postgres" && "requires row locks",
}, async (t) => {
  const { order, bind, say, thread } = await discussion();
  await bind();
  const command = say("💳");
  const correction = edit(command, "check again");
  await interruptCommand(t, command);
  const decision = await f.db.transaction();
  const work = [];
  try {
    await f.orders().transacting(decision).where({ id: order.id }).forUpdate().first("id");
    work.push(post(command));
    await waitForLock("orders");
    resetOrderTelegramHandler(strapi);
    work.push(post(correction));
    await waitForLock("order_incoming");
    assert.ok(await decision("order_posts").where({ thread_message_id: thread }).forUpdate().noWait().first("id"));
  } finally {
    await decision.rollback();
    for (const response of await Promise.all(work)) assert.equal(response.status, 200);
  }
  await delivered(command);
  assert.equal(Boolean((await f.orderRow(order)).paid), true);
  assert.equal((await readComment(command)).text, "check again");
  assert.equal(reactions().length, 1);
  assert.deepEqual(await forMessage(command), []);
});

test("registration and admission on the same post serialize in either lock order", {
  skip: dialect !== "postgres" && "requires row locks",
}, async () => {
  for (const registrationFirst of [true, false]) {
    const { order, bind, say, thread } = await discussion();
    const command = say("👌");
    const gate = await f.db.transaction();
    const work = [];
    const accept = () => delivered(command);
    try {
      await gate("order_posts").where({ thread_message_id: thread }).forUpdate().first();
      work.push(registrationFirst ? bind() : accept());
      await waitForLock("order_posts");
      work.push(registrationFirst ? accept() : bind());
      await waitForLock("order_posts", 2);
    } finally {
      await gate.rollback();
      await Promise.all(work);
    }
    if (registrationFirst) assert.equal(await f.statusOf(order), CONFIRMED);
    await recoverIncomingOrders(strapi, order.id);
    assert.equal(await f.statusOf(order), CONFIRMED);
    assert.equal(await forMessage(command).first(), undefined);
    assert.equal(reactions().filter(({ params }) => params.message_id === command.message.message_id).length, 1);
  }
});

test("a bound restore waits for an early decrement claimed by another worker", { timeout: 12000 }, async () => {
  const { order, product, say, bind } = await discussion();
  const remove = say("➖ 1 x1");
  const restore = say("➕ 1 x1");
  await delivered(remove);
  await bind({ offline: true });
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const worker = recoverIncomingOrders(strapi, order.id);
  await checking.promise;
  try {
    resetOrderTelegramHandler(strapi);
    await delivered(restore);
    assert.equal(await readComment(restore), null);
  } finally {
    resume.resolve();
    await worker;
  }
  assert.equal((await f.storedItems(order))[0].quantity, 2);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions().map(({ params }) => params.message_id),
    [remove.message.message_id, restore.message.message_id]);
});

test("a failed receipt cannot turn a terminal refusal into a cancellation after promotion", async (t) => {
  const { order, say, bind } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const call = client.call.bind(client);
  client.call = (method, params) => method === "getChatMember" ? nonAdmin(params.user_id) : call(method, params);
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_COMMENT_UID],
    beforeUpdate({ params }) {
      if (params.data.commandState?.outcome === "denied") throw new Error("receipt unavailable");
    },
  });
  try {
    await recoverIncomingOrders(strapi, order.id);
    assert.equal((await forMessage(cancel).first()).denied, storedBoolean(true));
  } finally {
    unsubscribe();
    client.call = call;
  }
  resetOrderTelegramHandler(strapi);
  await delivered(metadataUpdate(cancel));
  await delivered(cancel);
  await delivered(cancel);
  assert.equal((await readComment(cancel)).commandState.outcome, "denied");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(reactions(), []);
});

test("a rejected command commit keeps the early payload and the original status version for recovery", {
  skip: dialect !== "postgres" && "requires deferred triggers",
}, async (t) => {
  const { order, product, say, bind } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await f.db.raw(`create function reject_early_decision() returns trigger language plpgsql as
    $$ begin raise exception 'cannot commit'; end $$`);
  await f.db.raw(`create constraint trigger reject_early_decision after delete on order_incoming
    deferrable initially deferred for each row execute function reject_early_decision()`);
  try {
    await recoverIncomingOrders(strapi, order.id);
  } finally {
    await f.db.raw("drop trigger reject_early_decision on order_incoming");
    await f.db.raw("drop function reject_early_decision()");
  }
  assert.ok((await forMessage(cancel).first()).payload);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(reactions(), []);
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await forMessage(cancel).update({ ready_at: 0 });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi);
  await delivered(cancel);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(replies(), [REPLIES.failed, REPLIES.stale]);
  assert.deepEqual(reactions(), []);
});

test("an unreadable early payload does not block recovery for another order", async (t) => {
  const bad = await discussion();
  const command = bad.say("❌");
  await delivered(command);
  await bad.bind({ offline: true });
  await forMessage(command).update({ payload: "unreadable-private-payload" });
  const good = await discussion();
  await delivered(good.say("👌"));
  await good.bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await recoverIncomingOrders(strapi);
  assert.equal(await f.statusOf(good.order), CONFIRMED);
  assert.equal(await f.statusOf(bad.order), PROCESSING);
  assert.doesNotMatch(JSON.stringify(logs.logged), /unreadable-private-payload/);
  assert.ok(logs.logged.length);
});

test("a failed comment insert does not put private text into webhook logs", {
  skip: dialect !== "postgres" && "requires trigger",
}, async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const note = say("call-private-4343487");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  await f.db.raw(`create function reject_note() returns trigger language plpgsql as
    $$ begin raise exception 'cannot store %', NEW.text; end $$`);
  await f.db.raw("create trigger reject_note before insert on order_comments for each row execute function reject_note()");
  try {
    assert.equal((await post(note)).status, 500);
    assert.doesNotMatch(JSON.stringify(logs.logged), /call-private-4343487/);
  } finally {
    await f.db.raw("drop trigger reject_note on order_comments");
    await f.db.raw("drop function reject_note()");
  }
  await forMessage(note).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal((await readComment(note)).text, note.message.text);
});

test("a manual decision made after early receipt survives binding while fresh commands still work", async () => {
  const { order, product, bind, say } = await discussion();
  const early = say("❌");
  await delivered(early);
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  await delivered(early);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(replies(), [REPLIES.stale]);
  await delivered(say("❌"));
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(product), [6, 6, 6, 6]);
});

test("a changed discussion cannot replay the old comment or block the replacement", async (t) => {
  const { order, thread, bind, say } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const replacement = newId();
  await f.db("order_posts").where({ thread_message_id: thread }).update({ thread_message_id: replacement });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await readComment(cancel), null);
  const current = say("👌");
  current.message.message_thread_id = replacement;
  await delivered(current);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(reactions().map(({ params }) => params.message_id), [current.message.message_id]);
});

test("a comment id from a different order cannot run the first order's command or change its note", async () => {
  const a = await discussion();
  const b = await discussion();
  const original = a.say("👌");
  const cancel = b.say("❌");
  cancel.message.message_id = original.message.message_id;
  await a.bind();
  await delivered(original);
  await delivered(cancel);
  await delivered(edit(cancel, "📦"));
  await b.bind();
  await recoverIncomingOrders(strapi, b.order.id);
  assert.equal(await f.statusOf(a.order), CONFIRMED);
  assert.equal(await f.statusOf(b.order), PROCESSING);
  assert.equal((await readComment(original)).text, "👌");
  assert.equal(reactions().length, 1);
});

test("a restore on the same position waits for a failed early removal without blocking a note", async (t) => {
  const { order, product, say, bind } = await discussion();
  const remove = say("➖ 1 x1");
  const restore = say("➕ 1 x1");
  await delivered(remove);
  await bind({ offline: true });
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("temporary"));
  await recoverIncomingOrders(strapi, order.id);
  client.failures.clear();
  await delivered(restore);
  const note = say("independent");
  await delivered(note);
  assert.equal((await readComment(note)).text, "independent");
  assert.equal(await readComment(restore), null);
  await forMessage(remove).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal((await f.storedItems(order))[0].quantity, 2);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions().map(({ params }) => params.message_id),
    [remove.message.message_id, restore.message.message_id]);
});

const failFirstMembershipCheck = () => {
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      throw new Error("temporary");
    }
    return call(method, params);
  };
};

const interruptCommand = async (t, ...updates) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  for (const update of updates) {
    resetOrderTelegramHandler(strapi);
    failFirstMembershipCheck();
    assert.equal((await post(update)).status, 500);
  }
  return logs;
};

const resumeCommand = async (order, update) => {
  resetOrderTelegramHandler(strapi);
  await forMessage(update).where({ is_edit: false }).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
};

for (const [name, first, last] of [
  ["item", "➖ 1 x1", "➖ 1 x2"],
  ["payment", "💳", "💸"],
  ["tracking", "📦 20450000003762", "📦 20450000003763"],
]) {
  test(`a previously saved edit of a late ${name} command earns one private refusal`, async (t) => {
    const { order, product, say, bind } = await discussion();
    await bind();
    const before = await f.orderRow(order);
    const original = say(first);
    const correction = edit(original, last);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    await delivered(correction);
    assert.deepEqual(client.calls, []);
    if (name === "tracking") client.failures.set("sendMessage", new Error("private 20450000003762"));
    await Promise.all([delivered(original), delivered(original)]);
    resetOrderTelegramHandler(strapi);
    await delivered(original);
    await delivered(correction);
    await recoverIncomingOrders(strapi, order.id);
    assert.deepEqual(await f.orderRow(order), before);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
    assert.deepEqual(reactions(), []);
    assert.equal(replies().length, 1);
    assert.match(replies()[0], /новим повідомленням/);
    const message = client.calls.find(({ method }) => method === "sendMessage");
    assert.deepEqual(message.params.reply_parameters, { message_id: original.message.message_id });
    const comment = await readComment(original);
    assert.equal(comment.commandState.settled, true);
    assert.equal(comment.commandState.outcome, "rejected");
    assert.equal(comment.text, name === "tracking" ? "[tracking]" : last);
    assert.doesNotMatch(JSON.stringify([logs.logged, comment, replies()]), /2045000000376[23]|private/);
    assert.deepEqual(await forMessage(original), []);
  });
}

test("an edit admitted before the item original while unbound prevents both quantities", async () => {
  const { order, product, say, bind } = await discussion();
  const original = say("➖ 1 x1");
  await delivered(edit(original, "➖ 1 x2"));
  await delivered(original);
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  await delivered(original);
  assert.equal((await f.storedItems(order))[0].quantity, 2);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.deepEqual(reactions(), []);
  assert.equal(replies().length, 1);
  assert.equal((await readComment(original)).commandState.outcome, "rejected");
});

for (const [loss, late, prune] of [
  ["live", false, false], ["expired", false, false], ["retired", false, true],
  ["expired before admission", true, false], ["retired before admission", true, true], ["purged after admission", true, true],
]) {
  for (const [kind, command] of [
    ["supplier removal", "🚫 1"], ["decrement", "➖ 1 x1"], ["addition"], ["payment", "💳"], ["tracking"], ["status", "🚫"],
  ]) {
    test(`a prior correction prevents a stale ${kind} when the edit is ${loss}`, async (t) => {
      const { order, product, say, bind } = await discussion({ twoLines: true });
      const items = await f.storedItems(order);
      const number = String(20450000000000 + newId());
      const add = `➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${product.compositeId}`;
      const original = say(command ?? (kind === "tracking" ? `📦 ${number}` : add));
      const correction = edit(original, "revised");
      correction.edited_message.edit_date += 1;
      const logs = captureErrorLogs(strapi);
      t.after(logs.restore);
      const prior = () => forMessage(original).where({ is_edit: true });
      await delivered(correction);
      if (!late) await delivered(original);
      if (loss !== "live") {
        assert.equal(await prior().update({ expires_at: 0 }), 1);
        if (prune) {
          await pruneIncoming(strapi);
          const row = await prior().first();
          assert.deepEqual([row.payload, row.positions, row.expected, row.owner], [null, null, null, null]);
        }
      }
      if (late) await delivered(original);
      if (loss === "purged after admission") {
        await prior().update({ expires_at: 0 });
        await pruneIncoming(strapi);
        assert.deepEqual(await prior(), []);
      }
      assert.doesNotMatch(JSON.stringify(await forMessage(original)), new RegExp(number + "|revised"));
      await bind();
      resetOrderTelegramHandler(strapi);
      await recoverIncomingOrders(strapi, order.id);
      resetOrderTelegramHandler(strapi);
      for (const update of [original, correction, original]) await delivered(update);
      await pruneIncoming(strapi);
      for (const item of items) assert.deepEqual(await f.stock(item.compositeId), [4, 4, 4, 4]);
      assert.deepEqual(await f.storedItems(order), items);
      const saved = await f.orderRow(order);
      assert.deepEqual([saved.status, Boolean(saved.paid), saved.refund], [PROCESSING, false, null]);
      assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
      assert.deepEqual(reactions(), []);
      assert.deepEqual(replies(), [kind === "payment" ? PAYMENT_REPLIES.edited : REPLIES.edited]);
      const comment = await readComment(original);
      assert.equal(comment.commandState.settled, true);
      assert.equal(comment.commandState.outcome, "rejected");
      assert.doesNotMatch(JSON.stringify([comment, logs.logged, replies()]), new RegExp(number));
      assert.deepEqual(await forMessage(original).whereNotNull("payload"), []);
    });
  }
}

for (const bound of [true, false]) {
  for (const [initial, replacement, shipped, tracking] of [
    ["🚫", "📦", true], ["🚫", "ready", false], ["✅", "📦", true], ["🚫", "📦 ready", false],
    ["✅", "💳", false], ["✅", "➖ 1", false], ["✅", "📦 20450000003766", false, true],
  ]) {
    const revision = tracking ? "tracking" : replacement;
    test(`a ${bound ? "bound" : "queued"} status edited first from ${initial} to ${revision} skips the obsolete command`, async (t) => {
      const { order, product, say, bind } = await discussion();
      if (bound) await bind();
      const original = say(initial);
      const correction = edit(original, replacement);
      correction.edited_message.edit_date += 1;
      const logs = captureErrorLogs(strapi);
      t.after(logs.restore);
      if (tracking) client.failures.set("sendMessage", new Error("private 20450000003766"));
      await delivered(correction);
      resetOrderTelegramHandler(strapi);
      await Promise.all([delivered(original), delivered(original)]);
      if (!bound) {
        assert.doesNotMatch(JSON.stringify(await forMessage(original)), /20450000003766/);
        await bind();
        await recoverIncomingOrders(strapi, order.id);
      }
      resetOrderTelegramHandler(strapi);
      for (const update of [original, correction, original]) await delivered(update);
      assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
      assert.equal(await f.statusOf(order), shipped ? SHIPPED : PROCESSING);
      assert.equal((await f.storedItems(order))[0].quantity, 2);
      assert.equal(Boolean((await f.orderRow(order)).paid), false);
      assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
      assert.equal(reactions().length, shipped ? 1 : 0);
      assert.deepEqual(replies(), shipped ? [] : [REPLIES.edited]);
      const comment = await readComment(original);
      assert.equal(comment.commandState.settled, true);
      assert.equal(comment.commandState.outcome, shipped ? "changed" : "rejected");
      assert.equal(comment.commandState.updateId, correction.update_id);
      assert.doesNotMatch(JSON.stringify([comment, replies(), logs.logged]), /20450000003766|private/);
      assert.deepEqual(await forMessage(original), []);
    });
  }
}

for (const [replacement, shipped] of [["📦", true], ["call back", false]]) {
  test(`multiple edits before a queued status use only the last revision (${replacement})`, async () => {
    const { order, product, say, bind } = await discussion();
    const original = say("👌");
    const obsolete = edit(original, "🚫");
    const latest = edit(original, replacement);
    for (const update of [latest, obsolete, original]) await delivered(update);
    await bind();
    await recoverIncomingOrders(strapi, order.id);
    resetOrderTelegramHandler(strapi);
    for (const update of [obsolete, original, latest]) await delivered(update);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal(await f.statusOf(order), shipped ? SHIPPED : PROCESSING);
    assert.equal((await readComment(original)).text, replacement);
    assert.equal(reactions().length, shipped ? 1 : 0);
    assert.deepEqual(replies(), shipped ? [] : [REPLIES.edited]);
    assert.deepEqual(await forMessage(original), []);
  });
}

const failNextOrderRead = (t, order) => {
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_UID],
    beforeFindOne({ params }) {
      if (params.where.id !== order.id) return;
      unsubscribe();
      throw new Error("temporary read failure");
    },
  });
  t.after(unsubscribe);
};

test("an earlier correction in backoff blocks a late status until it is stored", async (t) => {
  const { order, product, say, bind } = await discussion();
  await bind();
  const original = say("🚫");
  const correction = edit(original, "📦");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextOrderRead(t, order);
  assert.equal((await post(correction)).status, 500);
  resetOrderTelegramHandler(strapi);
  await delivered(original);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(reactions(), []);
  await forMessage(original).where({ is_edit: true }).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal(reactions().length, 1);
  assert.deepEqual(await forMessage(original), []);
});

for (const loss of ["expiry", "retry exhaustion"]) {
  test(`an earlier status correction lost to ${loss} cannot revive a superseded cancellation`, async (t) => {
    const { order, product, say, bind } = await discussion();
    const original = say(loss === "expiry" ? "🚫" : "👌");
    const correction = edit(original, "🚫");
    const latest = edit(original, "ready");
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    if (loss !== "expiry") await delivered(correction);
    await delivered(latest);
    await delivered(original);
    await forMessage(original).where({ update_id: latest.update_id })
      .update(loss === "expiry" ? { expires_at: 0 } : { attempts: 8 });
    await bind();
    await recoverIncomingOrders(strapi);
    resetOrderTelegramHandler(strapi);
    await delivered(original);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(reactions(), []);
    assert.deepEqual(replies(), [REPLIES.edited]);
    assert.equal((await readComment(original)).commandState.outcome, "rejected");
  });
}

test("a corrected status still respects a manual decision between the edit and its late original", async () => {
  const { order, product, say, bind } = await discussion();
  const original = say("👌");
  await delivered(edit(original, "🚫"));
  await f.updateOrder(order, { orderStatus: SHIPPED });
  await delivered(original);
  await bind();
  await recoverIncomingOrders(strapi, order.id);
  resetOrderTelegramHandler(strapi);
  await delivered(original);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(reactions(), []);
  assert.deepEqual(replies(), [REPLIES.stale]);
});

for (const expired of [false, true]) {
  test(`same-second edits without update ids require the ${expired ? "expired" : "stored"} correction`, async (t) => {
    const { order, product, say, bind } = await discussion();
    const original = say("👌");
    const obsolete = edit(original, "🚫");
    const latest = edit(original, "📦");
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    for (const update of [obsolete, latest, original]) {
      delete update.update_id;
      await delivered(update);
    }
    if (expired) {
      const last = await forMessage(original).where({ is_edit: true }).orderBy("id", "desc").first("id");
      await forMessage(original).where({ id: last.id }).update({ expires_at: 0 });
    }
    await bind();
    await recoverIncomingOrders(strapi);
    resetOrderTelegramHandler(strapi);
    for (const update of [original, obsolete, latest]) await delivered(update);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.equal(await f.statusOf(order), expired ? PROCESSING : SHIPPED);
    assert.equal(reactions().length, expired ? 0 : 1);
    assert.deepEqual(replies(), expired ? [REPLIES.edited] : []);
    for (const row of await forMessage(original)) {
      assert.deepEqual([row.payload, row.expected, row.positions], [null, null, null]);
    }
  });
}

test("a late status awaiting permission uses the saved correction for dependent commands", async (t) => {
  const { order, product, say, bind } = await discussion();
  const original = say("🚫");
  await delivered(edit(original, "✅"));
  await bind();
  await interruptCommand(t, original);
  const refund = say("💸 10");
  await delivered(refund);
  assert.equal(await readComment(refund), null);
  await resumeCommand(order, original);
  const saved = await f.orderRow(order);
  assert.equal(saved.status, DONE);
  assert.equal(saved.refund_amount, 10);
  assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
});

for (const [kind, initial, replacement, refusal, exhaust] of [
  ["payment", "💳", "💸", PAYMENT_REPLIES.edited],
  ["status", "🚫", "ready", REPLIES.edited],
  ["item", "➖ 1 x1", "revised", REPLIES.edited, true],
  ["tracking", "📦 20450000008902", "revised", REPLIES.edited, true],
]) {
  test(`the refusal of an edited ${kind} waits for a successful commit across restarts`, {
    skip: dialect !== "postgres" && "requires a deferred constraint",
  }, async (t) => {
    const { order, product, say, bind } = await discussion();
    if (!exhaust) await bind();
    const original = say(initial);
    const correction = edit(original, replacement);
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    await delivered(correction);
    if (exhaust) {
      await forMessage(original).update({ attempts: 8 });
      await bind();
      await recoverIncomingOrders(strapi, order.id);
      assert.equal((await forMessage(original).first()).payload, null);
      assert.equal(await readComment(original), null);
    }
    await f.db.raw(`create function reject_refusal() returns trigger language plpgsql as
      $$ begin raise exception 'private failure'; end $$`);
    await f.db.raw(`create constraint trigger reject_refusal after update on order_comments
      deferrable initially deferred for each row execute function reject_refusal()`);
    try {
      assert.equal((await post(original)).status, 500);
      assert.deepEqual(replies(), []);
      assert.deepEqual(reactions(), []);
      assert.ok((await forMessage(original).where({ is_edit: false }).first()).payload);
      assert.ok(!(await readComment(original)).commandState.settled);
    } finally {
      await f.db.raw("drop trigger reject_refusal on order_comments");
      await f.db.raw("drop function reject_refusal()");
    }
    await resumeCommand(order, original);
    await delivered(original);
    await delivered(correction);
    assert.equal(Boolean((await f.orderRow(order)).paid), false);
    assert.equal((await readComment(original)).commandState.outcome, "rejected");
    assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }), []);
    assert.deepEqual(reactions(), []);
    assert.deepEqual(replies(), [refusal]);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
    assert.doesNotMatch(JSON.stringify([logs.logged, replies(), await readComment(original)]), /private failure|20450000008902/);
  });
}

test("an edited refund waiting for payment cannot run either amount on its first attempt", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const paid = say("💳");
  const refund = say("💸 10");
  const correction = edit(refund, "💸 20");
  await interruptCommand(t, paid);
  await delivered(refund);
  await delivered(correction);
  assert.equal(await readComment(refund), null);
  await resumeCommand(order, paid);
  resetOrderTelegramHandler(strapi);
  for (const update of [refund, correction, paid]) await delivered(update);
  const saved = await f.orderRow(order);
  assert.deepEqual([saved.paid, saved.refund, saved.refund_amount], [storedBoolean(true), null, null]);
  assert.deepEqual(reactions().map(({ params }) => params.message_id), [paid.message.message_id]);
  assert.deepEqual(replies(), [PAYMENT_REPLIES.edited]);
  assert.equal((await readComment(refund)).commandState.settled, true);
  assert.equal((await readComment(refund)).commandState.outcome, "rejected");
});

test("a payment edit during authorization sends no reply for a rolled-back refusal", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const paid = say("💳");
  const correction = edit(paid, "💸");
  await interruptCommand(t, paid);
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      assert.equal(strapi.db.inTransaction(), false);
      resetOrderTelegramHandler(strapi);
      await delivered(correction);
    }
    return call(method, params);
  };
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_COMMENT_UID],
    beforeUpdate({ params }) {
      if (params.data.commandState?.outcome === "rejected") throw new Error("interrupted refusal");
    },
  });
  try {
    assert.equal((await post(paid)).status, 500);
    assert.deepEqual(replies(), []);
    assert.deepEqual(reactions(), []);
  } finally {
    unsubscribe();
  }
  await resumeCommand(order, paid);
  await delivered(paid);
  assert.equal(Boolean((await f.orderRow(order)).paid), false);
  assert.deepEqual(replies(), [PAYMENT_REPLIES.edited]);
  assert.deepEqual(reactions(), []);
});

for (const allowed of [true, false]) {
  test(`a refund waits for a delayed completion until permission is ${allowed ? "confirmed" : "denied"}`, async (t) => {
    const { order, say, bind } = await discussion();
    await bind();
    const done = say("✅");
    const refund = say("💸 10");
    refund.message.from.id = 503;
    await interruptCommand(t, done);
    await delivered(refund);
    assert.equal(await readComment(refund), null);
    const call = client.call.bind(client);
    client.call = (method, params) => !allowed && method === "getChatMember" && params.user_id === done.message.from.id
      ? nonAdmin(params.user_id) : call(method, params);
    await resumeCommand(order, done);
    client.call = call;
    await delivered(done);
    await delivered(refund);
    const saved = await f.orderRow(order);
    assert.equal(saved.status, allowed ? DONE : PROCESSING);
    assert.equal(saved.refund_amount, allowed ? 10 : null);
    assert.equal((await readComment(refund)).commandState.outcome, allowed ? "payment" : "rejected");
    if (!allowed) assert.deepEqual(replies(), [REPLIES.notAdmin, PAYMENT_REPLIES.notPaid]);
  });
}

for (const resetEarly of [true, false]) {
  test(`a full refund and a reset ${resetEarly ? "before" : "after"} recovery preserve the underlying payment`, async (t) => {
    const { order, say, bind } = await discussion();
    await bind();
    const paid = say("💳");
    await interruptCommand(t, paid);
    await delivered(say("💸"));
    if (resetEarly) await delivered(say("💸 ні"));
    await resumeCommand(order, paid);
    if (!resetEarly) {
      assert.equal((await f.orderRow(order)).refund, "full");
      await delivered(say("💸 ні"));
    }
    const saved = await f.orderRow(order);
    assert.deepEqual([saved.paid, saved.refund, saved.refund_amount], [storedBoolean(true), null, null]);
  });
}

test("a payment replay repairs a stale post when a legacy note has no edit timestamp", async (t) => {
  const { order, thread, say, bind } = await discussion();
  await bind();
  const paid = say("💳");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("editMessageText", new Error("post unavailable"));
  await delivered(paid);
  client.failures.clear();
  await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { messageId: paid.message.message_id }, data: { text: "bank transfer", editedAt: null, commandState: null },
  });
  const header = () => f.db("order_posts").where({ thread_message_id: thread }).first("header");
  assert.ok(!(await header()).header?.includes(PAYMENT_HEADER.paid));
  client.calls.length = 0;
  resetOrderTelegramHandler(strapi);
  await delivered(paid);
  assert.ok((await header()).header.includes(PAYMENT_HEADER.paid));
  assert.equal(Boolean((await f.orderRow(order)).paid), true);
  assert.equal((await readComment(paid)).text, "bank transfer");
  assert.deepEqual([...replies(), ...reactions()], []);
});

test("a superseded payment cannot delay a later refund", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const payment = say("💳");
  await interruptCommand(t, payment);
  await delivered(say("💳 ні"));
  const refund = say("💸");
  await delivered(refund);
  assert.equal((await f.orderRow(order)).refund, "full");
  assert.equal((await readComment(refund)).commandState.outcome, "payment");
  await resumeCommand(order, payment);
  assert.equal((await readComment(payment)).commandState.outcome, "stale");
  const saved = await f.orderRow(order);
  assert.deepEqual([saved.paid, saved.refund], [storedBoolean(false), "full"]);
});

test("a denied payment reset cannot release a refund before payment", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const payment = say("💳");
  await interruptCommand(t, payment);
  const reset = say("💳 ні");
  reset.message.from.id = 502;
  const call = client.call.bind(client);
  client.call = (method, params) => method === "getChatMember" && params.user_id === 502
    ? nonAdmin(params.user_id) : call(method, params);
  await delivered(reset);
  assert.equal((await readComment(reset)).commandState.outcome, "denied");
  const refund = say("💸 10");
  await delivered(refund);
  assert.equal(await readComment(refund), null);
  await resumeCommand(order, payment);
  const saved = await f.orderRow(order);
  assert.deepEqual([saved.paid, saved.refund, saved.refund_amount], [storedBoolean(true), "partial", 10]);
});

test("a missing active status cannot match a neighboring bigint comment id", {
  skip: dialect !== "postgres" && "requires lossless bigint reads",
}, async () => {
  const { order, say, bind } = await discussion();
  await bind();
  const confirmed = say("👌");
  await delivered(confirmed);
  await f.db("order_comments").where({ message_id: confirmed.message.message_id }).update({ message_id: "9007199254740992" });
  await f.orders().where({ id: order.id }).update({ status_comment_id: "9007199254740993" });
  const shipped = say("📦");
  shipped.message.date += 1;
  await delivered(shipped);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(answersTo(shipped), [REPLIES.stale]);
});

for (const superseded of [true, false]) {
  test(`an item command ${superseded ? "skips a superseded" : "waits for a newer"} delayed status`, async (t) => {
    const { order, say, bind } = await discussion();
    await bind();
    const reopen = say("👌");
    if (!superseded) reopen.message.date += 1;
    await interruptCommand(t, reopen);
    await delivered(say("❌"));
    const remove = say("➖ 1 x1");
    remove.message.date += 2;
    await delivered(remove);
    assert.deepEqual(replies(), superseded ? [REPLIES.orderCancelled] : []);
    await resumeCommand(order, reopen);
    assert.equal((await readComment(reopen)).commandState.outcome, superseded ? "stale" : "changed");
    assert.equal(await f.statusOf(order), superseded ? CANCELLED : CONFIRMED);
    assert.equal((await f.storedItems(order))[0].quantity, superseded ? 2 : 1);
  });
}

test("a removal waits for reopening without blocking an independent payment or note", async (t) => {
  const { order, product, say, bind } = await discussion();
  await bind();
  await delivered(say("❌"));
  const reopen = say("🔄");
  const remove = say("➖ 1 x1");
  await interruptCommand(t, reopen);
  await delivered(remove);
  const note = say("independent");
  await delivered(note);
  await delivered(say("💳"));
  assert.equal((await readComment(note)).text, "independent");
  assert.equal((await f.orderRow(order)).paid, true);
  assert.equal(await readComment(remove), null);
  await resumeCommand(order, reopen);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await f.storedItems(order))[0].quantity, 1);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
});

test("a delayed shipping note cannot reopen a cancelled order or delay an item refusal", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say("❌"));
  const note = say("📦 ok");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failNextOrderRead(t, order);
  assert.equal((await post(note)).status, 500);
  await delivered(say("➖ 1 x1"));
  assert.deepEqual(replies(), [REPLIES.orderCancelled]);
  await resumeCommand(order, note);
  assert.deepEqual(answersTo(note), []);
  assert.equal((await readComment(note)).statusSet, null);
  assert.equal(await f.statusOf(order), CANCELLED);
});

test("a parcel waits for an edit that reopens the active cancelled status", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const cancel = say("❌");
  await delivered(cancel);
  const reopen = edit(cancel, "🔄");
  await interruptCommand(t, reopen);
  const parcel = say("📦 20450000003765: 1");
  await delivered(parcel);
  assert.equal(await readComment(parcel), null);
  await forMessage(cancel).where({ is_edit: true }).update({ ready_at: 0 });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi, order.id);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }).pluck("ttn"), ["20450000003765"]);
});

for (const early of [true, false]) {
  test(`a partial refund waits for a failed ${early ? "early" : "bound"} payment across workers`, async (t) => {
    const { order, say, bind } = await discussion();
    const paid = say("💳");
    const refund = say("💸 10");
    const logs = captureErrorLogs(strapi);
    t.after(logs.restore);
    failFirstMembershipCheck();
    if (early) {
      await delivered(paid);
      await delivered(refund);
      await bind();
      await recoverIncomingOrders(strapi, order.id);
    } else {
      await bind();
      assert.equal((await post(paid)).status, 500);
    }
    resetOrderTelegramHandler(strapi);
    await delivered(refund);
    const note = say("call back");
    await delivered(note);
    assert.equal((await readComment(note)).text, "call back");
    assert.equal(await readComment(refund), null);
    assert.deepEqual(replies(), []);
    if (early) {
      await forMessage(paid).update({ ready_at: 0 });
      await recoverIncomingOrders(strapi, order.id);
    } else {
      await delivered(paid);
    }
    assert.deepEqual(reactions().map(({ params }) => params.message_id),
      [paid.message.message_id, refund.message.message_id]);
    await delivered(paid);
    await delivered(refund);
    const row = await f.orderRow(order);
    assert.equal(Boolean(row.paid), true);
    assert.equal(row.refund, "partial");
    assert.equal(row.refund_amount, 10);
    assert.equal(replies().length, 1);
    assert.equal(reactions().length, 2);
  });
}

const trackingReceipt = (update) => f.db("order_tracking_commands").where({ message_id: update.message.message_id }).first();

for (const action of ["verify", "total", "resume"]) {
  for (const delayed of [false, true]) {
    test(`parcel ${action} answers once after ${delayed ? "delayed" : "immediate"} registration`, async (t) => {
      const { order, say, bind } = await discussion();
      await bind();
      const number = String(20450000000000 + newId());
      const add = say(`📦 1/2 ${number}`);
      const input = { verify: `🔍 1 ${number}`, total: "🔢 3", resume: "▶️" }[action];
      const change = say(`📦 ${input}`);
      const logs = delayed ? await interruptCommand(t, add) : null;
      if (!delayed) await delivered(add);
      await delivered(change);
      await delivered(change);
      if (delayed) {
        assert.deepEqual(answersTo(change), []);
        assert.equal(await trackingReceipt(change), undefined);
        assert.equal(await readComment(change), null);
        assert.doesNotMatch(JSON.stringify(await forMessage(change)), new RegExp(number));
        await resumeCommand(order, add);
      }
      const { token, proposal } = await trackingReceipt(change);
      const expected = action === "total" ? trackingReplies.confirm(trackingReplies.total(2, 3, [], false), token)
        : action === "verify" ? trackingReplies.blocked : trackingReplies.running;
      assert.deepEqual(answersTo(change), [expected]);
      resetOrderTelegramHandler(strapi);
      for (const update of [add, change]) await delivered(update);
      assert.deepEqual(answersTo(add), [trackingReplies.progress(1, 2)]);
      assert.deepEqual(answersTo(change), [expected]);
      assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id })
        .select("slot", "ttn", "confirmed_for"), [{ slot: 1, ttn: number, confirmed_for: null }]);
      const tracking = () => f.db("order_tracking").where({ order_id: order.id }).first("total", "version");
      assert.deepEqual(await tracking(), { total: 2, version: 1 });
      if (action === "total") {
        assert.match(token, /^[a-f0-9]{12}$/);
        await delivered(say(confirmationFor(change)));
        assert.deepEqual(await tracking(), { total: 3, version: 2 });
      } else assert.deepEqual([token, proposal], [null, null]);
      assert.doesNotMatch(JSON.stringify([logs?.logged, replies(), await readComment(change)]), new RegExp(number));
    });
  }
}

test("a pending parcel registration leaves other slots, orders and payments independent", async (t) => {
  const { order, say, bind } = await discussion();
  const other = await discussion();
  await bind();
  await other.bind();
  const add = say("📦 1/2 20450000009101");
  await interruptCommand(t, add);
  const total = say("📦 total 3");
  await delivered(total);
  await delivered(say("📦 2/2 20450000009102"));
  const verify = say("📦 verify 2 20450000009102");
  await delivered(verify);
  assert.deepEqual(answersTo(verify), [trackingReplies.blocked]);
  const resume = other.say("📦 resume");
  await delivered(resume);
  assert.deepEqual(answersTo(resume), [trackingReplies.absent]);
  await delivered(say("💳"));
  assert.equal(Boolean((await f.orderRow(order)).paid), true);
  assert.equal(await trackingReceipt(total), undefined);
  await resumeCommand(order, add);
  const { token } = await trackingReceipt(total);
  await delivered(say(`📦 confirm ${token}`));
  assert.equal((await f.db("order_tracking").where({ order_id: order.id }).first()).total, 3);
  assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id }).orderBy("slot").pluck("slot"), [1, 2]);
});

test("parcel recovery checks rights again before proposing a new total", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const add = say("📦 1/2 20450000009103");
  const total = say("📦 total 3");
  await interruptCommand(t, add);
  await delivered(total);
  const call = client.call.bind(client);
  let granted = false;
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      if (granted) return nonAdmin(params.user_id);
      granted = true;
    }
    return call(method, params);
  };
  await resumeCommand(order, add);
  client.call = call;
  await delivered(total);
  assert.deepEqual(answersTo(add), [trackingReplies.progress(1, 2)]);
  assert.deepEqual(answersTo(total), [trackingReplies.denied]);
  assert.equal((await trackingReceipt(total)).token, null);
});

test("parcel recovery waits for the registration commit before evaluating a dependent command", {
  skip: dialect !== "postgres" && "requires a deferred constraint",
}, async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const add = say("📦 1/2 20450000009104");
  const resume = say("📦 resume");
  const logs = await interruptCommand(t, add);
  await delivered(resume);
  await f.db.raw(`create function reject_shipment() returns trigger language plpgsql as
    $$ begin raise exception 'failed %', NEW.ttn; end $$`);
  await f.db.raw(`create constraint trigger reject_shipment after insert on order_tracking_shipments
    deferrable initially deferred for each row execute function reject_shipment()`);
  try {
    await resumeCommand(order, add);
    assert.equal(await trackingReceipt(add), undefined);
    assert.equal(await trackingReceipt(resume), undefined);
    assert.deepEqual(replies(), []);
  } finally {
    await f.db.raw("drop trigger reject_shipment on order_tracking_shipments");
    await f.db.raw("drop function reject_shipment()");
  }
  await resumeCommand(order, add);
  assert.deepEqual(replies(), [trackingReplies.progress(1, 2), trackingReplies.running]);
  assert.doesNotMatch(JSON.stringify(logs.logged), /20450000009104/);
});

test("a stalled parcel confirmation cannot remove a shipment after a later registration", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say("📦 1/2 20450000009105"));
  const remove = say("📦 remove 1");
  await delivered(remove);
  const { token } = await trackingReceipt(remove);
  const confirm = say(`📦 confirm ${token}`);
  await interruptCommand(t, confirm);
  await delivered(say("📦 2/2 20450000009106"));
  assert.deepEqual(answersTo(confirm), []);
  await resumeCommand(order, confirm);
  await delivered(confirm);
  assert.deepEqual(answersTo(confirm), [trackingReplies.stale]);
  assert.deepEqual(await f.db("order_tracking_shipments").where({ order_id: order.id })
    .orderBy("slot").pluck("ttn"), ["20450000009105", "20450000009106"]);
});

for (const action of ["remove", "replace"]) {
  for (const delayed of [false, true]) {
    test(`parcel ${action} confirms the right slot after ${delayed ? "delayed" : "immediate"} registration`, async (t) => {
      const { order, say, bind } = await discussion();
      await bind();
      const numbers = Array.from({ length: 4 }, () => String(20450000000000 + newId()));
      const [first, other, replacement, rival] = numbers;
      const add = say(`📦 1/2 ${first}`);
      const second = say(`📦 2/2 ${other}`);
      const change = say(action === "remove" ? "📦➖ 1" : `📦🔁 1/2 ${replacement}`);
      const competing = say(`📦 1/2 ${rival}`);
      const shipments = () => f.db("order_tracking_shipments").where({ order_id: order.id }).orderBy("slot").pluck("ttn");
      const logs = delayed ? await interruptCommand(t, add) : null;
      if (!delayed) await delivered(add);
      await delivered(second);
      assert.deepEqual(await shipments(), delayed ? [other] : [first, other]);
      await delivered(change);
      await delivered(competing);
      if (delayed) {
        assert.deepEqual(answersTo(change), []);
        assert.deepEqual(await shipments(), [other]);
        assert.doesNotMatch(JSON.stringify(await forMessage(change)), new RegExp(numbers.join("|")));
        await resumeCommand(order, add);
      }
      assert.deepEqual(await shipments(), [first, other]);
      const { token } = await trackingReceipt(change);
      assert.match(token, /^[a-f0-9]{12}$/);
      const summary = action === "remove" ? trackingReplies.remove(1, first.slice(-4))
        : trackingReplies.replace(1, first.slice(-4), replacement.slice(-4));
      assert.deepEqual(answersTo(change), [trackingReplies.confirm(summary, token)]);
      const line = confirmationFor(change);
      const confirm = asCaption(say(line));
      await delivered(confirm);
      resetOrderTelegramHandler(strapi);
      for (const event of [add, change, competing, confirm]) await delivered(event);
      assert.deepEqual(await shipments(), action === "remove" ? [other] : [replacement, other]);
      assert.equal(answersTo(change).length, 1);
      assert.equal(answersTo(confirm).length, 1);
      const saved = await readComment(confirm);
      assert.equal(saved.text, "[tracking]");
      assert.ok(saved.summary.endsWith("[tracking]"));
      const diagnostics = JSON.stringify([logs?.logged, saved, answersTo(confirm), await trackingReceipt(confirm)]);
      for (const secret of [token, line.slice(-15)]) assert.ok(!diagnostics.includes(secret));
      assert.doesNotMatch(JSON.stringify([logs?.logged, replies(), await readComment(change)]), new RegExp(numbers.join("|")));
    });
  }
}

for (const timing of ["older parcel", "rejected parcel", "addition before parcel", "partial removal"]) {
  test(`an independent addition still precedes recovery of a removal (${timing})`, async (t) => {
    const { order, say, bind, product } = await discussion();
    await bind();
    const extra = await f.catalog.coal(6);
    const partial = timing === "partial removal";
    const register = () => delivered(say(`📦 ${20460000000000 + newId()}: ${timing === "rejected parcel" ? 2 : 1}`));
    if (timing === "older parcel") await register();
    const remove = say(partial ? "➖ 1 x1" : "➖ 1");
    await interruptCommand(t, remove);
    if (partial || timing === "rejected parcel") await register();
    const add = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${extra.compositeId}`);
    await delivered(add);
    assert.equal((await readComment(add))?.commandState.outcome, "items");
    assert.deepEqual(await f.stock(extra), [5, 5, 5, 5]);
    if (timing === "addition before parcel") await register();
    await retryComment(order, remove);
    assert.deepEqual((await f.storedItems(order)).map(({ position, quantity }) => [position, quantity]),
      partial ? [[1, 1], [2, 1]] : [[2, 1]]);
    assert.deepEqual(await f.stock(product), Array(4).fill(partial ? 5 : 6));
    assert.equal((await readTracking(f.db, order.id)).shipments.length, partial || timing === "older parcel" ? 1 : 0);
    assert.deepEqual(await pending().where({ order_id: order.id }), []);
  });
}

test("notes, a rename and unsuccessful payment decisions cannot delay an independent addition", deferredWrites, async (t) => {
  const { order, product, bind, say } = await discussion();
  await bind();
  const older = say("👌");
  const paid = say("💳");
  await delivered(older);
  await delivered(paid);
  const remove = say("➖ 1");
  await interruptCommand(t, remove);
  await delivered(edit(older, "call back"));
  await delivered(edit(paid, "received"));
  await f.updateOrder(order, { name: "Customer" });
  const denied = say("💳 ні");
  denied.message.from.id = 502;
  const member = client.member;
  client.member = (id) => id === 502 ? nonAdmin(id) : member(id);
  await delivered(denied);
  assert.equal((await readComment(denied)).commandState.outcome, "denied");
  const invalid = say("💳 50");
  await delivered(invalid);
  assert.equal((await readComment(invalid)).commandState.outcome, "rejected");
  const aborted = say("💳 ні");
  await rejectOrderWrites(order, async () => assert.equal((await post(aborted)).status, 500));
  const extra = await f.catalog.coal(6);
  const add = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${extra.compositeId}`);
  await delivered(add);
  assert.equal((await readComment(add))?.commandState.outcome, "items");
  assert.deepEqual(await f.stock(extra), [5, 5, 5, 5]);
  await retryComment(order, remove);
  assert.deepEqual(await f.stock(product), [6, 6, 6, 6]);
  await retryComment(order, aborted);
  assert.equal((await f.orderRow(order)).paid, false);
  assert.deepEqual(await pending().where({ order_id: order.id }), []);
});

for (const partial of [true, false]) {
  const timing = partial ? "after a payment during a partial removal" : "before a status change";
  test(`an addition ${timing} proceeds without waiting for a retry`, async (t) => {
    const { order, say, bind, product } = await discussion();
    await bind();
    const other = await f.catalog.coal(6);
    const remove = say(partial ? "➖ 1 x1" : "➖ 1");
    await interruptCommand(t, remove);
    if (partial) await delivered(say("💳"));
    const add = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${other.compositeId}`);
    await delivered(add);
    assert.equal((await readComment(add))?.commandState.outcome, "items");
    if (!partial) await delivered(say("📦"));
    await retryComment(order, remove);
    assert.equal((await readComment(remove)).commandState.outcome, "items");
    assert.deepEqual(await f.stock(product), Array(4).fill(partial ? 5 : 6));
    assert.deepEqual(await f.stock(other), [5, 5, 5, 5]);
    assert.deepEqual(await pending().where({ order_id: order.id }), []);
  });
}

test("a new position waits for a failed addition while an existing position can change", async (t) => {
  const { order, product, say, bind } = await discussion();
  const another = await f.catalog.coal(5);
  const add = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${another.compositeId} x2`);
  const remove = say("➖ 2 x1");
  const independent = say("➖ 1 x1");
  await delivered(add);
  await delivered(remove);
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failFirstMembershipCheck();
  await bind();
  resetOrderTelegramHandler(strapi);
  await delivered(remove);
  await delivered(independent);
  assert.equal((await f.storedItems(order))[0].quantity, 1);
  assert.equal(await readComment(remove), null);
  await forMessage(add).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  await delivered(add);
  await delivered(remove);
  assert.deepEqual((await f.storedItems(order)).map(({ position, quantity }) => [position, quantity]), [[1, 1], [2, 1]]);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.deepEqual(await f.stock(another), [4, 4, 4, 4]);
  assert.deepEqual(reactions().map(({ params }) => params.message_id),
    [independent.message.message_id, add.message.message_id, remove.message.message_id]);
});

test("later additions and parcel positions cannot take the slot of a pending addition", async (t) => {
  const { order, product, say, bind } = await discussion();
  const another = await f.catalog.coal(5);
  const add = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${another.compositeId}`);
  const parcel = say("📦 20450000003754: 2");
  const next = say(`➕ https://hookahstore.com.ua/uk/coal/coconut/brand/${product.compositeId}`);
  await bind();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  failFirstMembershipCheck();
  assert.equal((await post(add)).status, 500);
  await delivered(parcel);
  await delivered(next);
  assert.equal((await f.storedItems(order)).length, 1);
  assert.equal(await readComment(parcel), null);
  const stored = await forMessage(parcel).first();
  assert.equal(stored.positions, null);
  assert.doesNotMatch(JSON.stringify(stored), /20450000003754/);
  resetOrderTelegramHandler(strapi);
  await delivered(add);
  assert.deepEqual((await f.storedItems(order)).map(({ compositeId }) => compositeId),
    [product.compositeId, another.compositeId, product.compositeId]);
  const shipment = await f.db("order_tracking_shipments").where({ order_id: order.id }).first();
  assert.equal(shipment.ttn, "20450000003754");
  assert.deepEqual(typeof shipment.positions === "string" ? JSON.parse(shipment.positions) : shipment.positions, [2]);
  assert.doesNotMatch(JSON.stringify([logs.logged, await readComment(parcel), replies()]), /20450000003754/);
});

test("shutdown waits for a binding wake and leaves subsequent work for the next worker", { timeout: 12000 }, async () => {
  const worker = startIncomingOrders(strapi);
  await worker.tick();
  const { order, bind, say } = await discussion();
  const confirm = say("👌");
  const correction = edit(confirm, "📦");
  await delivered(confirm);
  await delivered(correction);
  const later = say("independent");
  await delivered(later);
  await bind({ offline: true });
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const wake = recoverIncomingOrders(strapi, order.id);
  await checking.promise;
  let stopped = false;
  const stop = stopIncomingOrders(strapi).then(() => { stopped = true; });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
  } finally {
    resume.resolve();
    await Promise.all([wake, stop]);
  }
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await forMessage(confirm), []);
  assert.equal(await readComment(later), null);
  await recoverIncomingOrders(strapi);
  assert.equal((await readComment(later)).text, "independent");
});

test("a burst of redeliveries cannot consume or postpone scheduled payment recovery", async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const paid = say("💳");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  client.failures.set("getChatMember", new Error("temporary"));
  assert.equal((await post(paid)).status, 500);
  const first = await forMessage(paid).first();
  for (let i = 0; i < 9; i++) {
    resetOrderTelegramHandler(strapi);
    const response = await post(paid);
    assert.ok([200, 500].includes(response.status));
  }
  const queued = await forMessage(paid).first();
  assert.ok(queued.payload);
  assert.equal(queued.expires_at, first.expires_at);
  assert.equal(queued.ready_at, first.ready_at);
  const checks = client.calls.filter(({ method }) => method === "getChatMember").length;
  assert.ok(checks > 1 && checks < 10);
  for (let i = 0; i < 6; i++) await resumeCommand(order, paid);
  client.failures.clear();
  await resumeCommand(order, paid);
  assert.equal((await f.orderRow(order)).paid, true);
  assert.deepEqual(await forMessage(paid), []);
  assert.equal(reactions().length, 1);
  assert.doesNotMatch(JSON.stringify(logs.logged), /exhausted|expired/);
});

test("a full batch of failing single commands rotates behind an unvisited order", async (t) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const ids = [];
  client.failures.set("getChatMember", new Error("temporary"));
  for (let i = 0; i < 21; i++) {
    const { order, bind, say } = await discussion();
    await bind();
    const paid = say("💳");
    if (i === 20) paid.message.from.id = 503;
    assert.equal((await post(paid)).status, 500);
    ids.push(order.id);
  }
  const queued = () => pending().whereIn("order_id", ids);
  await queued().update({ ready_at: 0, updated_at: new Date(0) });
  client.failures.clear();
  const call = client.call.bind(client);
  client.call = (method, params) => {
    if (method === "getChatMember" && params.user_id === 501) throw new Error("temporary");
    return call(method, params);
  };
  await recoverIncomingOrders(strapi);
  assert.deepEqual(reactions(), []);
  await queued().update({ ready_at: 0 });
  resetOrderTelegramHandler(strapi);
  await recoverIncomingOrders(strapi);
  assert.equal((await f.orderRow({ id: ids.at(-1) })).paid, true);
  assert.equal(reactions().length, 1);
  client.call = call;
  await queued().update({ ready_at: 0 });
  await recoverIncomingOrders(strapi);
  assert.deepEqual(await queued(), []);
  assert.equal(reactions().length, 21);
});

test("a full batch of blocked refunds lets other orders progress and eventually resumes", async (t) => {
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const blocked = [];
  for (let n = 0; n < 20; n++) {
    const { order, bind, say } = await discussion();
    await bind();
    const paid = say("💳");
    failFirstMembershipCheck();
    assert.equal((await post(paid)).status, 500);
    await forMessage(paid).update({ ready_at: Date.now() + 300_000 });
    await delivered(say("💸 10"));
    blocked.push(order.id);
  }
  const { order, bind, say } = await discussion();
  await bind();
  const paid = say("💳");
  failFirstMembershipCheck();
  assert.equal((await post(paid)).status, 500);
  await forMessage(paid).update({ ready_at: 0 });
  const waiting = () => pending().whereIn("order_id", blocked).whereNotNull("payload");
  for (let i = 0; i < 2; i++) {
    resetOrderTelegramHandler(strapi);
    await recoverIncomingOrders(strapi);
  }
  assert.equal((await waiting()).length, 40);
  assert.equal((await f.orderRow(order)).paid, true);
  assert.equal(reactions().length, 1);
  await waiting().update({ ready_at: 0 });
  await recoverIncomingOrders(strapi);
  await recoverIncomingOrders(strapi);
  assert.deepEqual(await waiting(), []);
  const recovered = await f.orders().whereIn("id", blocked).select("paid", "refund_amount");
  assert.ok(recovered.every((row) => row.paid && row.refund_amount === 10));
  assert.equal(reactions().length, 41);
});

for (const demoted of [false, true]) {
  test(`parcel resume waits for a backward status before ${demoted ? "refusing a demoted actor" : "offering confirmation"}`, async (t) => {
    const { order, say, bind } = await discussion();
    await bind();
    await delivered(say("📦"));
    const code = String(20450000000000 + newId());
    await delivered(say(`📦 1/2 ${code}`));
    const back = say("👌");
    const resume = say("📦 resume");
    resume.message.from.id = 555;
    await interruptCommand(t, back);
    await delivered(resume);
    await delivered(resume);
    const verify = say(`📦 verify 1 ${code}`);
    await delivered(verify);
    assert.deepEqual(answersTo(verify), [trackingReplies.blocked]);
    assert.equal(await trackingReceipt(resume), undefined);
    assert.deepEqual(answersTo(resume), []);
    const call = client.call.bind(client);
    client.call = (method, params) => demoted && method === "getChatMember" && params.user_id === 555
      ? nonAdmin(params.user_id) : call(method, params);
    await resumeCommand(order, back);
    assert.equal(await f.statusOf(order), CONFIRMED);
    client.call = call;
    await delivered(resume);
    const { token } = await trackingReceipt(resume);
    assert.deepEqual(answersTo(resume), [demoted ? trackingReplies.denied : trackingReplies.confirm(trackingReplies.resume, token)]);
    if (!demoted) {
      assert.match(token, /^[a-f0-9]{12}$/);
      const confirm = say(`📦 confirm ${token}`);
      confirm.message.from.id = 555;
      await delivered(confirm);
      const again = say("📦 resume");
      await delivered(again);
      assert.deepEqual(answersTo(again), [trackingReplies.running]);
    }
  });
}

for (const [denied, afterShipment, afterRollback, refusal] of [
  [null, SHIPPED, CONFIRMED, null],
  ["resume", SHIPPED, CONFIRMED, trackingReplies.denied],
  ["shipment", PROCESSING, CONFIRMED, trackingReplies.running],
  ["rollback", SHIPPED, SHIPPED, trackingReplies.running],
]) {
  test(`parcel resume after two delayed statuses with ${denied ? denied + " denied on replay" : "both approved"}`, async (t) => {
    const { order, say, bind } = await discussion();
    await bind();
    const code = String(20450000000000 + newId());
    const add = say(`📦 ${code}`);
    await delivered(add);
    const ship = say("📦");
    const back = say("👌");
    back.message.from.id = 502;
    const resume = say("📦 resume");
    resume.message.from.id = 555;
    const logs = await interruptCommand(t, ship, back);
    await delivered(resume);
    await delivered(resume);
    assert.deepEqual(answersTo(resume), []);
    assert.equal(await trackingReceipt(resume), undefined);
    const call = client.call.bind(client);
    const revoked = { shipment: ship, rollback: back, resume }[denied]?.message.from.id;
    client.call = (method, params) => method === "getChatMember" && params.user_id === revoked
      ? nonAdmin(params.user_id) : call(method, params);
    await resumeCommand(order, ship);
    assert.equal(await f.statusOf(order), afterShipment);
    assert.deepEqual(answersTo(resume), denied === "shipment" ? [trackingReplies.running] : []);
    await resumeCommand(order, back);
    assert.equal(await f.statusOf(order), afterRollback);
    const { token, proposal } = await trackingReceipt(resume);
    client.call = call;
    resetOrderTelegramHandler(strapi);
    for (const update of [add, ship, back, resume]) await delivered(update);
    assert.deepEqual(answersTo(resume), [refusal ?? trackingReplies.confirm(trackingReplies.resume, token)]);
    assert.ok(!JSON.stringify([logs.logged, replies()]).includes(code));
    if (denied) assert.deepEqual([token, proposal], [null, null]);
    else {
      assert.match(token, /^[a-f0-9]{12}$/);
      const confirm = say(`📦 confirm ${token}`);
      confirm.message.from.id = resume.message.from.id;
      await delivered(confirm);
      await delivered(confirm);
      assert.deepEqual(answersTo(confirm), [trackingReplies.resumed]);
    }
    const tracking = await f.db("order_tracking").where({ order_id: order.id }).first("version", "status_stamp");
    assert.equal(tracking.version, denied ? 1 : 2);
    assert.equal(tracking.status_stamp === null, denied === "resume");
    assert.deepEqual(await pending().where({ order_id: order.id }), []);
  });
}

test("parcel resume after a saved shipping edit waits through a rollback and a final advance", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say(`📦 ${20450000000000 + newId()}`));
  const ship = say("👌");
  await delivered(edit(ship, "📦"));
  const back = say("👌");
  const forward = say("📦");
  await interruptCommand(t, ship, back, forward);
  const resume = say("📦 resume");
  await delivered(resume);
  assert.equal(await trackingReceipt(resume), undefined);
  await resumeCommand(order, ship);
  assert.equal(await f.statusOf(order), SHIPPED);
  await resumeCommand(order, back);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal(await trackingReceipt(resume), undefined);
  await resumeCommand(order, forward);
  assert.equal(await f.statusOf(order), SHIPPED);
  const { token } = await trackingReceipt(resume);
  assert.match(token, /^[a-f0-9]{12}$/);
  assert.deepEqual(answersTo(resume), [trackingReplies.confirm(trackingReplies.resume, token)]);
  const confirm = say(`📦 confirm ${token}`);
  await delivered(confirm);
  assert.deepEqual(answersTo(confirm), [trackingReplies.resumed]);
});

test("parcel resume skips a superseded shipment and a later shipping note saved while closed", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const ship = say("📦");
  await delivered(say("❌"));
  const note = say("📦 ready");
  note.message.date += 1;
  const forward = say("👌");
  forward.message.date += 2;
  await interruptCommand(t, ship);
  failNextOrderRead(t, order);
  assert.equal((await post(note)).status, 500);
  await interruptCommand(t, forward);
  await delivered(say("🔄"));
  await delivered(say(`📦 ${20450000000000 + newId()}`));
  const resume = say("📦 resume");
  resume.message.date += 3;
  await delivered(resume);
  assert.deepEqual(answersTo(resume), [trackingReplies.running]);
  await resumeCommand(order, ship);
  await resumeCommand(order, note);
  await resumeCommand(order, forward);
  assert.deepEqual(answersTo(ship), [REPLIES.stale]);
  assert.deepEqual(answersTo(note), []);
  assert.equal(await f.statusOf(order), CONFIRMED);
});

test("parcel resume ignores a denied shipment whose duplicate is awaiting a retry", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say(`📦 ${20450000000000 + newId()}`));
  const ship = say("📦");
  ship.message.from.id = 502;
  const call = client.call.bind(client);
  client.call = (method, params) => method === "getChatMember" ? nonAdmin(params.user_id) : call(method, params);
  await delivered(ship);
  client.call = call;
  assert.equal((await readComment(ship)).commandState.outcome, "denied");
  const forward = say("👌");
  await interruptCommand(t, forward);
  failNextOrderRead(t, order);
  assert.equal((await post(ship)).status, 500);
  const resume = say("📦 resume");
  await delivered(resume);
  assert.deepEqual(answersTo(resume), [trackingReplies.running]);
  await resumeCommand(order, ship);
  await resumeCommand(order, forward);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.deepEqual(answersTo(ship), [REPLIES.notAdmin]);
});

test("parcel resume need not wait for two forward statuses that keep tracking active", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say(`📦 ${20450000000000 + newId()}`));
  const forward = say("👌");
  const ship = say("📦");
  await interruptCommand(t, forward, ship);
  const resume = say("📦 resume");
  await delivered(resume);
  assert.deepEqual(answersTo(resume), [trackingReplies.running]);
  await resumeCommand(order, forward);
  await resumeCommand(order, ship);
  assert.equal(await f.statusOf(order), SHIPPED);
  const again = say("📦 resume");
  await delivered(again);
  assert.deepEqual(answersTo(again), [trackingReplies.running]);
});

test("parcel resume need not wait for a forward status that keeps tracking active", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  await delivered(say("📦 1/2 20450000009977"));
  const forward = say("👌");
  await interruptCommand(t, forward);
  const resume = say("📦 resume");
  await delivered(resume);
  assert.deepEqual(answersTo(resume), [trackingReplies.running]);
  await resumeCommand(order, forward);
  assert.equal(await f.statusOf(order), CONFIRMED);
});

test("binding commits the revision with the post and wakes an early command only after the outer commit", async () => {
  const { bind, order, say, product } = await discussion();
  const decrement = say("➖ 1 x1");
  await delivered(decrement);
  await delivered(decrement);
  const call = client.call.bind(client);
  const locked = [];
  client.call = (method, params) => {
    locked.push(strapi.db.inTransaction());
    return call(method, params);
  };
  await strapi.db.transaction(() => strapi.db.savepoint(async () => {
    await bind();
    if (dialect === "postgres") assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
    await strapi.db.transaction(async ({ trx }) => {
      const saved = await trx("order_refreshes").where({ order_id: order.id }).first();
      assert.equal(Number(saved?.channel_id), CHANNEL_ID);
    });
    assert.deepEqual(locked, []);
  }));
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.equal(await forMessage(decrement).first(), undefined);
  assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
  await delivered(decrement);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.equal(reactions().length, 1);
  assert.ok(locked.length && !locked.some(Boolean));
});

test("a rejected outer commit leaves both the discussion and the command unbound", {
  skip: dialect !== "postgres" && "requires a deferred trigger",
}, async () => {
  const { order, bind, say, thread } = await discussion();
  const cancel = say("❌");
  await delivered(cancel);
  await f.db.raw(`create function reject_registration() returns trigger language plpgsql as
    $$ begin raise exception 'registration rejected'; end $$`);
  await f.db.raw(`create constraint trigger reject_registration after insert on order_refreshes
    deferrable initially deferred for each row execute function reject_registration()`);
  let transaction;
  try {
    await strapi.db.transaction(async ({ trx }) => {
      transaction = trx;
      await strapi.db.savepoint(bind);
    });
    await assert.rejects(transaction.executionPromise, /registration rejected/);
    await strapi.db.settleTransactionHooks();
    assert.equal((await f.db("order_posts").where({ thread_message_id: thread }).first()).part, null);
    assert.equal((await forMessage(cancel).first()).order_id, null);
    assert.equal((await f.orderRow(order)).posted_at, null);
    assert.deepEqual(client.calls, []);
  } finally {
    await f.db.raw("drop trigger reject_registration on order_refreshes");
    await f.db.raw("drop function reject_registration()");
  }
  await bind();
  await strapi.db.settleTransactionHooks();
  assert.equal(await f.statusOf(order), CANCELLED);
});

for (const route of ["direct", "legacy", "partial", "forward"]) {
  test(`the ${route} registration wakes the queued correction without a later webhook`, async () => {
    const { order, say, messageId, bind } = await discussion();
    const original = say("👌");
    await delivered(original);
    await delivered(edit(original, "📦"));
    const text = `🔄 ${PROCESSING}\n№ ${order.id}`;
    if (route === "direct") await bind();
    else if (route === "legacy") {
      const { markOrderPosted } = require("../src/api/order/utils/order-notification");
      await markOrderPosted(strapi, order.id, [{ messageId, text }]);
    } else {
      const { claimDelivery, recordPart } = require("../src/order-telegram/delivery");
      const owner = "registration-test";
      const parts = route === "forward" ? [{ text }] : [{ text: text + " (1/2)" }, { text: text + " (2/2)" }];
      const { delivery } = await claimDelivery(strapi, order.id, { owner, parts });
      if (route === "forward") {
        const copy = fixture("automatic-copy");
        copy.message.message_id = original.message.message_thread_id;
        copy.message.forward_origin.message_id = messageId;
        copy.message.text = text;
        await delivered(copy);
      } else {
        const sent = { owner, id: delivery.id, outcome: "sent", messageId };
        await recordPart(strapi, order.id, { ...sent, part: 1, more: true });
        await strapi.db.settleTransactionHooks();
        assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
        assert.equal(await readComment(original), null);
        assert.equal((await forMessage(original)).length, 2);
        await recordPart(strapi, order.id, { ...sent, part: 2, messageId: newId() });
      }
    }
    await strapi.db.settleTransactionHooks();
    assert.equal(await f.statusOf(order), SHIPPED);
    assert.equal((await readComment(original)).text, "📦");
    assert.equal((await f.db("order_posts").where({ channel_message_id: messageId }).first()).header.startsWith("📦"), true);
    assert.equal(reactions().length, 1);
    await delivered(original);
    assert.equal(reactions().length, 1);
  });
}

test("the webhook deadline releases HTTP while a saved command still has one outcome", { timeout: 15000 }, async (t) => {
  const { order, product, say, bind } = await discussion();
  await bind();
  const remove = say("➖ 1 x1");
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const reacted = Promise.withResolvers();
  const call = client.call.bind(client);
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      checking.resolve();
      await resume.promise;
    }
    if (method === "setMessageReaction") reacted.resolve();
    return call(method, params);
  };
  const started = Date.now();
  const response = post(remove);
  await checking.promise;
  try {
    assert.equal((await response).status, 500);
    assert.ok(Date.now() - started >= 7900);
    assert.ok((await forMessage(remove).first()).payload);
    assert.deepEqual(await f.stock(product), [4, 4, 4, 4]);
  } finally {
    resume.resolve();
  }
  await reacted.promise;
  await delivered(remove);
  await delivered(remove);
  assert.equal(reactions().length, 1);
  assert.equal((await f.storedItems(order))[0].quantity, 1);
  assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
  assert.doesNotMatch(JSON.stringify(logs.logged), /➖|test-token/);
});

test("a Telegram rejection cannot quote the order in webhook logs", async (t) => {
  const { bind, say } = await discussion();
  await bind();
  const logs = captureErrorLogs(strapi);
  t.after(logs.restore);
  const { TelegramError } = require("../src/telegram/client");
  client.failures.set("getChatMember", new TelegramError("private-order 20450000009405", 429, 12));
  const command = say("👌");
  assert.equal((await post(command)).status, 500);
  assert.doesNotMatch(JSON.stringify(logs.logged), /private-order|20450000009405/);
  assert.match(JSON.stringify(logs.logged), /429/);
  client.failures.clear();
  await delivered(command);
});

test("ambiguous discussions stop before admission and identify only the thread in logs", async (t) => {
  const { thread, say } = await discussion();
  const other = await discussion();
  await f.db("order_posts").where({ thread_message_id: other.thread }).update({ thread_message_id: thread });
  const warnings = [];
  t.mock.method(strapi.log, "warn", (message) => warnings.push(message));
  const command = say("❌");
  command.message.from.first_name = "private comment";
  await delivered(command);
  assert.equal(await forMessage(command).first(), undefined);
  assert.equal(await readComment(command), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], new RegExp(String(thread)));
  assert.doesNotMatch(warnings[0], /private|test-token|❌/);
});

test("first admission distinguishes waiting for registration from a duplicate", async () => {
  const { bind, say } = await discussion();
  const note = say("call later");
  assert.equal(await handlerOf(strapi).handle(note), "queued");
  assert.equal(await handlerOf(strapi).handle(note), "duplicate");
  await bind();
  await strapi.db.settleTransactionHooks();
  assert.equal((await readComment(note)).text, note.message.text);
});

for (const legacy of [true, false]) {
  test(`recovery of a complete copy wakes its note and paid header for the ${legacy ? "legacy" : "current"} sender`, async () => {
    const { order, say, messageId, text } = await discussion();
    const note = say("Call later");
    await delivered(note);
    strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
    await registerOrderPosts(strapi, order.id, [{ messageId, text: text.replace("👤 Client", `№ ${order.id}\n👤 Client`) }]);
    await strapi.db.settleTransactionHooks();
    assert.equal(await readComment(note), null);
    await f.orders().where({ id: order.id }).update({ paid: true, notified_at: null, posted_at: null });
    strapi.config.set("order-telegram", { ...CONFIG });
    if (legacy) {
      const { claimOrderNotification } = require("../src/api/order/utils/order-notification");
      assert.equal((await claimOrderNotification(strapi, order.id)).notified, true);
    } else {
      const { claimDelivery } = require("../src/order-telegram/delivery");
      assert.equal((await claimDelivery(strapi, order.id, { owner: "sender" })).delivery.state, "done");
    }
    await strapi.db.settleTransactionHooks();
    assert.equal((await readComment(note)).text, note.message.text);
    const edits = client.calls.filter(({ method, params }) => method === "editMessageText" && params.message_id === messageId);
    assert.equal(edits.length, 1);
    assert.ok(edits[0].params.text.includes(PAYMENT_HEADER.paid));
  });
}

test("full shutdown gives a stuck worker five seconds and refuses late binding wakes", async (t) => {
  const started = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const warnings = [];
  let calls = 0;
  const instance = {
    db: strapi.db, server: strapi.server, config: strapi.config,
    log: { warn: (message) => warnings.push(message) },
    orderTelegramHandler: { recover: async () => {
      calls++;
      started.resolve();
      await resumed.promise;
    } },
  };
  const worker = startIncomingOrders(instance);
  await started.promise;
  const tick = worker.tick();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stopping = stopOrderTelegram(instance);
  t.mock.timers.tick(4999);
  assert.deepEqual(warnings, []);
  t.mock.timers.tick(1);
  await stopping;
  assert.deepEqual(warnings, ["Order comment recovery still running at shutdown"]);
  resumed.resolve();
  await tick;
  await recoverIncomingOrders(instance, 42);
  assert.equal(calls, 1);
});

test("the first bound command waiting for an earlier payment is queued, its replay is a duplicate", async (t) => {
  const { order, bind, say } = await discussion();
  await bind();
  const paid = say("💳");
  const refund = say("💸 10");
  await interruptCommand(t, paid);
  assert.equal(await handlerOf(strapi).handle(refund), "queued");
  assert.equal(await handlerOf(strapi).handle(refund), "duplicate");
  assert.equal(await readComment(refund), null);
  await forMessage(paid).update({ ready_at: 0 });
  await recoverIncomingOrders(strapi, order.id);
  assert.equal((await f.orderRow(order)).refund_amount, 10);
  assert.deepEqual(reactions().map(({ params }) => params.message_id), [paid.message.message_id, refund.message.message_id]);
});

const trackedDiscussion = async ({ paused = false, split = false, positioned = false } = {}) => {
  const { order, say, bind } = await discussion({ twoLines: true });
  await bind();
  const first = String(20450000000000 + newId());
  const second = String(20450000000000 + newId());
  const add = say(`📦 ${split ? "1/2 " : ""}${first}${positioned ? ": 1" : ""}`);
  await delivered(add);
  const tracking = () => f.db("order_tracking").where({ order_id: order.id }).first();
  const shipments = () => f.db("order_tracking_shipments").where({ order_id: order.id }).orderBy("slot");
  const registered = async () => (await shipments().pluck("ttn"))
    .map((number) => number === first ? "first" : number === second ? "second" : "unexpected");
  if (paused) {
    await delivered(say("📦"));
    await delivered(say("👌"));
    assert.equal((await tracking()).status_stamp, null);
  }
  const propose = async (text) => {
    const question = say(`📦 ${text}`);
    await delivered(question);
    const { token } = await trackingReceipt(question);
    assert.ok(token);
    return { question, token };
  };
  return { order, say, add, first, second, tracking, shipments, registered, propose };
};

test("compact shipment shortcuts still require a separate confirmation from the proposing admin", async () => {
  const { say, second, registered, tracking } = await trackedDiscussion();
  const request = asCaption(say(`📦🔁1/1 ${second}`));
  await delivered(request);
  assert.equal(answersTo(request).length, 1);
  const approval = confirmationFor(request).replace(" ", "");
  const other = say(approval);
  other.message.from.id = 502;
  await delivered(other);
  assert.deepEqual(answersTo(other), [trackingReplies.stale]);
  const notes = [say(approval + " later"), asCaption(say(approval.slice(0, -10) + " " + approval.slice(-10)))];
  for (const note of notes) {
    await delivered(note);
    assert.deepEqual(answersTo(note), []);
  }
  assert.deepEqual(await registered(), ["first"]);
  const confirm = say(approval);
  await delivered(confirm);
  await delivered(confirm);
  assert.deepEqual(await registered(), ["second"]);
  assert.equal((await tracking()).version, 2);
  assert.equal(answersTo(confirm).length, 1);
  assert.equal((await trackingReceipt(request)).token, null);
  for (const update of [request, other, ...notes, confirm]) {
    const saved = await readComment(update);
    assert.equal(saved.text, "[tracking]");
    assert.ok(saved.summary.endsWith("[tracking]"));
  }
});

for (const [name, action, prior, status, answer, active] of [
  ["completion", "remove", "✅", DONE, "closed", false],
  ["forward status", "remove", "👌", CONFIRMED, "stale", true],
  ["cancellation", "replace", "❌", CANCELLED, "stale", false],
  ["shipment", "total", "📦", SHIPPED, "stale", true],
  ["rollback while paused", "resume", "🔄", PROCESSING, "stale", false],
  ["advance while paused", "resume", "📦", SHIPPED, "stale", false],
  ["another registration", "remove", null, PROCESSING, "stale", true],
  ["customer removal", "remove", "➖ 1, 2", CANCELLED, "stale", false],
  ["supplier removal", "remove", "🚫 1, 2", CANCELLED, "stale", false],
  ["all remaining units", "resume", "➖ 1 x2, 2 x2", CANCELLED, "stale", false],
  ["a customer removing both lines", "resume request", "➖ 1, 2", CANCELLED, "closed", false],
  ["a supplier removing both lines", "resume request", "🚫 1, 2", CANCELLED, "closed", false],
]) {
  for (const delayed of [false, true]) {
    test(`parcel approval for ${action} respects ${name} ${delayed ? "after a retry" : "without a retry"}`, async (t) => {
      const split = prior === null;
      const { order, say, add, first, second, tracking, registered, propose } =
        await trackedDiscussion({ paused: ["resume", "resume request"].includes(action), split });
      const input = { remove: "remove 1", replace: `replace 1/1 ${second}`, total: "total 2", resume: "resume" };
      const { token, question } = action === "resume request" ? {} : await propose(input[action]);
      const before = say(prior ?? `📦 2/2 ${second}`);
      before.message.from.id = 502;
      const decision = say(token ? `📦 confirm ${token}` : "📦 resume");
      const logs = delayed ? await interruptCommand(t, before) : null;
      if (!delayed) await delivered(before);
      await delivered(decision);
      await delivered(decision);
      const early = answersTo(decision).length;
      const queued = await forMessage(decision).first();
      if (delayed) await resumeCommand(order, before);
      resetOrderTelegramHandler(strapi);
      for (const update of [add, question, before, decision].filter(Boolean)) await delivered(update);
      const state = await tracking();
      assert.equal(await f.statusOf(order), status);
      assert.deepEqual(await registered(), split ? ["first", "second"] : ["first"]);
      assert.equal(state.total, split ? 2 : 1);
      assert.equal(state.version, split ? 2 : 1);
      assert.equal(Boolean(state.status_stamp), active);
      assert.equal(answersTo(decision).length, 1);
      assert.ok(answersTo(decision)[0] === trackingReplies[answer]);
      assert.equal(early, delayed ? 0 : 1);
      assert.equal(Boolean(queued?.payload), delayed);
      assert.ok(!(await trackingReceipt(decision)).token);
      assert.equal(await pending().where({ order_id: order.id }).first("id"), undefined);
      const diagnostics = JSON.stringify([logs?.logged, queued, await readComment(decision)]);
      for (const secret of [first, second, token].filter(Boolean)) assert.ok(!diagnostics.includes(secret));
    });
  }
}

for (const [name, text, remaining] of [
  ["an unchanged status", "🔄", [2, 2]],
  ["a partial quantity", "➖ 1 x1", [1, 2]],
  ["one unit of every line", "➖ 1 x1, 2 x1", [1, 1]],
  ["one complete line", "🚫 1", [2]],
]) {
  test(`parcel approval progresses during a retry of ${name}`, async (t) => {
    const { order, say, second, tracking, registered, propose } = await trackedDiscussion();
    const { token } = await propose(`replace 1/1 ${second}`);
    const before = say(text);
    await interruptCommand(t, before);
    const confirm = say(`📦 confirm ${token}`);
    await delivered(confirm);
    assert.deepEqual(await registered(), ["second"]);
    await resumeCommand(order, before);
    await delivered(confirm);
    assert.deepEqual(answersTo(confirm), [trackingReplies.progress(1, 1)]);
    assert.equal((await tracking()).version, 2);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), remaining);
  });
}

for (const [denied, expired, answer] of [[502, false, "cleared"], [501, false, "denied"], [502, true, "stale"]]) {
  test(`parcel approval checks ${expired ? "expiry" : denied === 502 ? "a refused status" : "a demotion"} on replay`, async (t) => {
    const { order, say, tracking, registered, propose } = await trackedDiscussion();
    const { token, question } = await propose("remove 1");
    const before = say("✅");
    before.message.from.id = 502;
    const line = confirmationFor(question);
    const confirm = say(line);
    const logs = await interruptCommand(t, before);
    await delivered(confirm);
    assert.deepEqual(answersTo(confirm), []);
    assert.equal(await trackingReceipt(confirm), undefined);
    const queued = await forMessage(confirm).first();
    assert.ok(queued?.payload);
    if (expired) {
      const proposal = JSON.parse((await trackingReceipt(question)).proposal);
      await f.db("order_tracking_commands").where({ message_id: question.message.message_id })
        .update({ proposal: JSON.stringify({ ...proposal, expires: Date.now() - 1 }) });
    }
    client.member = (id) => ({ status: id === denied ? "member" : "administrator", user: { id } });
    await resumeCommand(order, before);
    client.member = (id) => ({ status: "administrator", user: { id } });
    await delivered(before);
    await delivered(confirm);
    assert.equal(await f.statusOf(order), denied === 502 ? PROCESSING : DONE);
    assert.deepEqual(answersTo(confirm), [trackingReplies[answer]]);
    const diagnostics = JSON.stringify([queued, logs.logged, await readComment(confirm), answersTo(confirm)]);
    for (const secret of [token, line.slice(-15)]) assert.ok(!diagnostics.includes(secret));
    assert.deepEqual(await registered(), answer === "cleared" ? [] : ["first"]);
    assert.equal((await tracking()).version, answer === "cleared" ? 2 : 1);
  });
}

for (const [action, prior, outcome] of [
  ["remove", "👌", "cleared"],
  ["replace", "❌", "closed"],
  ["total", "✅", "closed"],
  ["verify", "👌", "confirmed"],
  ["positions", "👌", "changed"],
  ["remove", "registration", "changed"],
  ["total", "➖ 1, 2", "closed"],
]) {
  test(`parcel proposal for ${action} uses the stamp after ${prior}`, async (t) => {
    const split = prior === "registration";
    const { order, say, first, second, tracking, shipments } =
      await trackedDiscussion({ split, positioned: action === "positions" });
    if (action === "verify") {
      const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
      const carrier = { identity: "missing", recipientKey: recipientKey(row), checkedAt: Date.now() };
      await shipments().update({ carrier: JSON.stringify(carrier) });
    }
    const before = say(split ? `📦 2/2 ${second}` : prior);
    const command = {
      remove: "remove 1", replace: `replace 1/1 ${second}`, total: "total 2",
      verify: `verify 1 ${first}`, positions: `${first}: 2`,
    };
    const question = say(`📦 ${command[action]}`);
    await interruptCommand(t, before);
    await delivered(question);
    assert.equal(answersTo(question).length, 0);
    await resumeCommand(order, before);
    await delivered(question);
    assert.equal(answersTo(question).length, 1);
    const { token } = await trackingReceipt(question);
    if (outcome === "closed") {
      assert.ok(!token);
      assert.deepEqual(answersTo(question), [trackingReplies.closed]);
      assert.equal((await tracking()).version, 1);
      return;
    }
    assert.match(token, /^[a-f0-9]{12}$/);
    const line = confirmationFor(question);
    assert.equal(line, "📦👍 " + BigInt("0x" + token).toString().padStart(15, "0"));
    const confirm = say(line);
    await delivered(confirm);
    await delivered(confirm);
    const changed = split ? trackingReplies.progress(1, 2) : trackingReplies.progress(1, 1) + trackingReplies.withPositions([2]);
    assert.deepEqual(answersTo(confirm), [outcome === "changed" ? changed : trackingReplies[outcome]]);
    assert.equal((await tracking()).version, split ? 3 : 2);
  });
}

test("parcel approval accounts for a removed position and successive decrements of the remaining quantity", async (t) => {
  const { order, say, propose, tracking } = await trackedDiscussion();
  await delivered(say("➖ 1"));
  const { token } = await propose("remove 1");
  const first = say("➖ 2 x1");
  const last = say("🚫 2 x1");
  await interruptCommand(t, first);
  await delivered(last);
  const approval = say(`📦 confirm ${token}`);
  await delivered(approval);
  assert.equal(answersTo(approval).length, 0);
  await resumeCommand(order, first);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(answersTo(approval), [trackingReplies.stale]);
  assert.equal((await tracking()).version, 1);
});

test("parcel approval uses the saved correction and skips a superseded status", async (t) => {
  const { order, say, propose, tracking } = await trackedDiscussion();
  const { token } = await propose("remove 1");
  const original = say("🔄");
  await delivered(edit(original, "✅"));
  await interruptCommand(t, original);
  const confirm = say(`📦 confirm ${token}`);
  await delivered(confirm);
  assert.equal(answersTo(confirm).length, 0);
  await delivered(say("👌"));
  assert.deepEqual(answersTo(confirm), [trackingReplies.stale]);
  await resumeCommand(order, original);
  assert.deepEqual(answersTo(original), [REPLIES.stale]);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await tracking()).version, 1);
});

test("parcel approvals competing for the same version resolve in order while a separate registration progresses", async (t) => {
  const { order, say, propose, tracking } = await trackedDiscussion();
  const remove = await propose("remove 1");
  const total = await propose("total 2");
  const first = say(`📦 confirm ${remove.token}`);
  const second = say(`📦 confirm ${total.token}`);
  await interruptCommand(t, first);
  await delivered(second);
  const other = await trackedDiscussion();
  assert.equal((await other.tracking()).version, 1);
  assert.equal(answersTo(second).length, 0);
  await resumeCommand(order, first);
  assert.deepEqual(answersTo(first), [trackingReplies.cleared]);
  assert.deepEqual(answersTo(second), [trackingReplies.stale]);
  assert.equal((await tracking()).version, 2);
});

test("parcel approval waits for the last line while a new registration on a live position proceeds", async (t) => {
  const { order, say, second, registered, propose } = await trackedDiscussion({ split: true });
  const { token } = await propose("remove 1");
  const cancel = say("➖ 1, 2");
  await interruptCommand(t, cancel);
  const approval = say(`📦 confirm ${token}`);
  await delivered(approval);
  assert.equal(answersTo(approval).length, 0);
  const addition = say(`📦 2/2 ${second}: 2`);
  await delivered(addition);
  assert.deepEqual(await registered(), ["first", "second"]);
  await resumeCommand(order, cancel);
  assert.deepEqual(answersTo(cancel), [REPLIES.stale]);
  assert.deepEqual(answersTo(approval), [trackingReplies.stale]);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("parcel approval waits for a first position assignment submitted with replace", async (t) => {
  const { order, say, first, shipments, propose } = await trackedDiscussion();
  const { token } = await propose("remove 1");
  const assign = say(`📦 replace 1/1 ${first}: 1`);
  await interruptCommand(t, assign);
  const confirm = say(`📦 confirm ${token}`);
  await delivered(confirm);
  await resumeCommand(order, assign);
  assert.deepEqual(answersTo(confirm), [trackingReplies.stale]);
  assert.deepEqual(JSON.parse((await shipments().first()).positions), [1]);
});

test("parcel approval counts an earlier partial removal even across a newer status", async (t) => {
  const { order, say, propose } = await trackedDiscussion();
  const partial = say("➖ 1 x1, 2 x1");
  await interruptCommand(t, partial);
  await delivered(say("👌"));
  const { token } = await propose("remove 1");
  await delivered(say("➖ 1 x1, 2 x1"));
  const confirm = say(`📦 confirm ${token}`);
  await delivered(confirm);
  await resumeCommand(order, partial);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(answersTo(confirm), [trackingReplies.stale]);
});

test("parcel proposal skips an absent slot unrelated to a pending registration", async (t) => {
  const { order, say, bind } = await discussion();
  await bind();
  const add = say(`📦 1/2 ${20450000000000 + newId()}`);
  await interruptCommand(t, add);
  const remove = say("📦 remove 2");
  await delivered(remove);
  assert.deepEqual(answersTo(remove), [trackingReplies.absent]);
  await resumeCommand(order, add);
});

test("parcel verification without evidence waits for completion", async (t) => {
  const { order, say, first } = await trackedDiscussion();
  const done = say("✅");
  await interruptCommand(t, done);
  const verify = say(`📦 verify 1 ${first}`);
  await delivered(verify);
  await resumeCommand(order, done);
  assert.deepEqual(answersTo(verify), [trackingReplies.closed]);
});

for (const delayed of [false, true]) {
  const timing = delayed ? "delayed" : "immediate";
  const replayParcelAdd = async (t, order, before, add) => {
    if (delayed) await interruptCommand(t, before);
    else await delivered(before);
    await delivered(add);
    await delivered(add);
    const early = answersTo(add).length;
    if (delayed) await resumeCommand(order, before);
    assert.equal(await pending().where({ order_id: order.id }).first("id"), undefined);
    assert.equal(answersTo(add).length, 1);
    resetOrderTelegramHandler(strapi);
    await delivered(before);
    await delivered(add);
    assert.equal(answersTo(add).length, 1);
    return early;
  };

  for (const [name, prior, status, stock, positions] of [
    ["cancellation", () => "❌", CANCELLED, 6, null],
    ["last-line removal", () => "➖ 1, 2", CANCELLED, 6, null],
    ["completion", () => "✅", DONE, 4, null],
    ["assignment with replace", (number) => `📦 replace 1/1 ${number}: 1`, PROCESSING, 4, [1]],
    ["assignment with add", (number) => `📦 ${number}: 1`, PROCESSING, 4, [1]],
  ]) {
    test(`parcel add in an occupied slot respects ${timing} ${name}`, async (t) => {
      const { order, say, first, tracking, shipments, registered } = await trackedDiscussion();
      const items = await f.storedItems(order);
      const before = say(prior(first));
      before.message.from.id = 502;
      const assign = say(`📦 ${first}: 2`);
      const early = await replayParcelAdd(t, order, before, assign);

      assert.deepEqual(await registered(), ["first"]);
      assert.deepEqual({
        status: await f.statusOf(order),
        stock: await Promise.all(items.map(({ compositeId }) => f.stock(compositeId))),
        positions: JSON.parse((await shipments().first()).positions),
        version: (await tracking()).version,
      }, { status, stock: [Array(4).fill(stock), Array(4).fill(stock)], positions, version: positions ? 2 : 1 });
      assert.equal(early, delayed ? 0 : 1);
      const { token } = await trackingReceipt(assign);
      if (positions) {
        assert.ok(!(await trackingReceipt(before)).token);
        const summary = trackingReplies.changePositions(1, [1], [2]);
        assert.ok(token && answersTo(assign)[0] === trackingReplies.confirm(summary, token));
      } else {
        assert.ok(!token && answersTo(assign)[0] === trackingReplies.closed);
      }
    });
  }

  for (const [action, assigned] of [["remove", false], ["remove", true], ["replace", true]]) {
    const command = assigned ? "with positions" : "without positions";
    test(`parcel add ${command} after ${timing} ${action} confirmation in the same slot`, async (t) => {
      const { order, say, second, tracking, shipments, registered, propose } = await trackedDiscussion();
      const { token } = await propose(action === "remove" ? "remove 1" : `replace 1/1 ${second}`);
      const confirm = say(`📦 confirm ${token}`);
      const add = say(`📦 ${second}${assigned ? ": 2" : ""}`);
      add.message.from.id = 502;
      const early = await replayParcelAdd(t, order, confirm, add);

      assert.deepEqual(await registered(), ["second"]);
      assert.deepEqual(JSON.parse((await shipments().first()).positions), assigned ? [2] : null);
      assert.equal((await tracking()).version, 3);
      assert.equal(early, delayed ? 0 : 1);
      assert.equal(answersTo(confirm).length, 1);
      const progress = trackingReplies.progress(1, 1);
      assert.ok(answersTo(add)[0] === progress + (assigned ? trackingReplies.withPositions([2]) : ""));
    });
  }
}
