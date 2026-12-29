import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { TelegramError } = require("../src/telegram/client");
const { registerOrderPosts, recordThread } = require("../src/order-telegram/posts");
const { bootOrderTelegramWhenListening, handlerOf } = require("../src/order-telegram/webhook");
const { PAYMENT_HEADER } = require("../src/order-telegram/texts");

test("the HTTP listener starts both order workers once and drains persisted work without another update", async (t) => {
  const app = await startStrapi({
    name: "order_recovery",
    env: {
      NODE_ENV: "development", SUPPLIER_WATCH_SCHEDULER: "false", SUPPLIER_WATCH_COMMANDS: "false",
      ORDER_TELEGRAM_ACTIVE_INDEX: "false", ORDER_TELEGRAM_PIN_ORDERS: "false", ORDER_TRACKING_MODE: "off",
    },
  });
  const { strapi } = app;
  t.after(app.stop);
  const f = createOrderFixtures(strapi);
  const config = {
    botToken: "1234:test", channelId: "-1001", groupId: "-1002", webhookSecret: "test", publicUrl: "https://example.test",
  };
  const calls = [];
  let offline = true;
  strapi.orderTelegramClient = {
    async call(method, params) {
      calls.push({ method, params, locked: strapi.db.inTransaction() });
      if (offline && method === "getChatMember" && params.user_id === 1) throw new TelegramError("offline", 503);
      if (offline && method === "editMessageText") throw new TelegramError("rate limited", 429, 30);
      return method === "getChatMember" ? { status: "administrator", user: { id: params.user_id } } : true;
    },
  };
  strapi.config.set("order-telegram", config);
  const setup = async (id, text) => {
    const product = await f.catalog.coal(6);
    const order = await f.createOrder([{ compositeId: product.compositeId, quantity: 2 }]);
    await registerOrderPosts(strapi, order.id, [{ messageId: id, text: `🔄 ${PROCESSING}\nClient` }]);
    await recordThread(strapi, { channelMessageId: id, threadMessageId: id + 10 });
    await strapi.db.settleTransactionHooks();
    return { order, product, update: { update_id: id, message: {
      message_id: id + 20, message_thread_id: id + 10, from: { id, first_name: "Tester" }, chat: { id: -1002 },
      date: 1800000000, text,
    } } };
  };
  const first = await setup(1, "❌");
  const second = await setup(2, "💳");
  await assert.rejects(handlerOf(strapi).handle(first.update), { retryable: true });
  assert.equal(await handlerOf(strapi).handle(second.update), "payment");
  const pending = () => f.db("order_refreshes").where({ order_id: second.order.id });
  assert.ok((await pending().first()).lease_until > Date.now());
  assert.equal(await pending().whereNull("owner").update({ ready_at: 0, lease_until: 0 }), 1);
  assert.equal(await f.db("order_incoming").update({ ready_at: 0 }), 1);
  calls.length = 0;
  offline = false;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  strapi.server.mount();
  const server = strapi.server.httpServer;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && (await f.db("order_incoming").first() || await f.db("order_refreshes").first())) {
    await wait(10);
  }
  assert.deepEqual(await f.db("order_incoming"), []);
  assert.deepEqual(await f.db("order_refreshes"), []);
  bootOrderTelegramWhenListening(strapi);
  for (const { update } of [first, second]) await handlerOf(strapi).handle(update);
  assert.deepEqual(await f.stock(first.product), [6, 6, 6, 6]);
  assert.equal(Boolean((await f.orderRow(second.order)).paid), true);
  assert.equal(calls.filter(({ method }) => method === "setWebhook").length, 1);
  assert.equal(calls.filter(({ method }) => method === "setMessageReaction").length, 1);
  const paid = calls.filter(({ method, params }) => method === "editMessageText" && params.message_id === 2);
  assert.equal(paid.length, 1);
  assert.ok(paid[0].params.text.includes(PAYMENT_HEADER.paid));
  assert.equal((await f.db("order_posts").where({ channel_message_id: 2 }).first()).text, paid[0].params.text);
  assert.ok(calls.every(({ locked }) => !locked));
});
