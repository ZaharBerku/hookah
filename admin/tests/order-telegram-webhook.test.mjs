import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { PROCESSING, SHIPPED, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { LOCK_WAIT } = require("../src/api/order/utils/order-stock.js");
const { ORDER_COMMENT_UID } = require("../src/order-telegram/content-types.js");
const { registerOrderPosts } = require("../src/order-telegram/posts.js");
const { REPLIES } = require("../src/order-telegram/texts.js");
const {
  bootOrderTelegram,
  bootOrderTelegramWhenListening,
  handlerOf,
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

const fakeClient = () => {
  const calls = [];
  return {
    calls,
    failures: new Map(),
    async call(method, params) {
      calls.push({ method, params });
      const failure = this.failures.get(method);
      if (failure) throw failure;
      if (method === "getChatMember") return { status: "administrator", user: { id: params.user_id } };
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

const unreservedShippingNote = async () => {
  const { order, thread, copy, coal } = await postedOrder();
  assert.equal((await post(copy)).status, 200);
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  const note = fixture("admin-reply");
  Object.assign(note.message, { message_id: newId(), message_thread_id: thread, text: "📦 ok" });
  return { order, coal, note };
};

const decision = async (note) => (await strapi.db.query(ORDER_COMMENT_UID).findOne({
  where: { messageId: note.message.message_id },
})).statusSet;

for (const [failure, expected] of [["a stock shortage", REPLIES.outOfStock], ["invalid items", REPLIES.failed]]) {
  test(`a shipping note with ${failure} rolls back and replies once without a 500`, async (t) => {
    const { order, coal, note } = await unreservedShippingNote();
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
    assert.doesNotMatch(JSON.stringify(logs.logged), /private reply details|not enough stock|order items|📦 ok/i);
  });
}

test("a busy shipping note retries through the webhook and ships only once", {
  skip: dialect !== "postgres" && "requires concurrent row locks",
}, async (t) => {
  const { order, coal, note } = await unreservedShippingNote();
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
  assert.deepEqual(logs.logged, [["Telegram update was not handled: Could not process a shipping note"]]);
  assert.equal((await post(note)).status, 200);
  assert.equal((await post(note)).status, 200);
  assert.equal(await decision(note), SHIPPED);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await f.isReserved(order), true);
  assert.equal(client.calls.filter(({ method }) => method === "setMessageReaction").length, 1);
  assert.equal(client.calls.filter(({ method }) => method === "sendMessage").length, 0);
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
        allowed_updates: ["message", "edited_message"],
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
