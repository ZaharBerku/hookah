import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { ORDER_UID, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { ORDER_COMMENT_UID } = require("../src/order-telegram/content-types.js");
const { registerOrderPosts } = require("../src/order-telegram/posts.js");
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
  return { order, thread, copy };
};

test("the webhook answers 503 while the bot is not configured", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
  const response = await post(fixture("plain-comment"));
  assert.equal(response.status, 503);
});

test("the webhook answers 401 to a wrong, missing or differently sized secret", async () => {
  for (const headers of [{ [HEADER]: "wrong-secret" }, {}, { [HEADER]: "x" }, { [HEADER]: `${SECRET}-longer` }]) {
    const response = await post(fixture("plain-comment"), headers);
    assert.equal(response.status, 401, JSON.stringify(headers));
  }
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

test("the admin link redirects to the order in the Content Manager", async () => {
  const coal = await f.catalog.coal();
  const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id }, select: ["documentId"] });
  const response = await fetch(`${app.url}/api/order-telegram/orders/${order.id}`, { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(
    response.headers.get("location"),
    `/admin/content-manager/collection-types/api::order.order/${row.documentId}`
  );
});

test("the admin link answers 404 for an unknown or invalid id", async () => {
  for (const id of ["999999999", "0", "-1", "abc", "1.5", "99999999999999999999"]) {
    const response = await fetch(`${app.url}/api/order-telegram/orders/${id}`, { redirect: "manual" });
    assert.equal(response.status, 404, id);
    assert.equal(response.headers.get("location"), null, id);
  }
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
