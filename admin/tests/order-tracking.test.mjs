import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, DONE, ORDER_UID, PROCESSING, SHIPPED, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { createUpdateHandler } = require("../src/order-telegram/handler");
const { registerOrderPosts, recordThread } = require("../src/order-telegram/posts");
const { ORDER_COMMENT_UID } = require("../src/order-telegram/content-types");
const { ensureOrderTracking, readTracking, recipientKey, SHIPMENTS } = require("../src/order-tracking/store");

const config = { channelId: -100101, groupId: -100102 };
let app, strapi, f, client, handler, members, time;
let id = 1000;
const number = () => String(20450000000000 + ++id);
const makeHandler = () => createUpdateHandler(strapi, { config, client, now: () => new Date(time) });
before(async () => {
  app = await startStrapi({ name: "order_tracking", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());
beforeEach(() => {
  members = { 501: "administrator", 502: "member", 503: "creator" };
  client = fakeClient(members);
  handler = makeHandler();
  time = Date.now();
});

const postedOrder = async (status = PROCESSING) => {
  const order = await f.insertOrder({ status, phone_number: "380000000000", name: "Test" });
  const channelMessageId = ++id;
  const thread = ++id;
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text: "order" }]);
  await recordThread(strapi, { channelMessageId, threadMessageId: thread });
  return { ...order, thread };
};
const message = (order, input, user = 501) => ({
  message_id: ++id, message_thread_id: order.thread, chat: { id: config.groupId },
  from: { id: user, first_name: "Admin" }, text: `📦 ${input}`, date: 1797255000,
});
const send = (order, input, user) => handler.handle({ message: message(order, input, user) });
const state = (order) => readTracking(f.db, order.id);
const replies = () => client.calls.filter(({ method }) => method === "sendMessage").map(({ params }) => params.text);
const propose = async (order, input) => {
  assert.equal(await send(order, input), "pending");
  return replies().at(-1).match(/confirm [a-f0-9]{12}$/)[0];
};
const carrier = async (order, identity) => {
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  const key = recipientKey(row);
  await f.db(SHIPMENTS).where({ order_id: order.id }).update({
    carrier: JSON.stringify({ identity, recipientKey: key }),
  });
  return key;
};

test("tracks out of order without shipping or copying numbers to comments, replies or orders", async () => {
  const order = await postedOrder();
  const first = number();
  const second = number();
  const update = { message: message(order, `2/2 ${second}`) };
  assert.equal(await handler.handle(update), "tracking");
  assert.match(replies()[0], /1\/2/);
  await ensureOrderTracking(strapi);
  assert.equal(await makeHandler().handle(update), "duplicate");
  assert.equal(replies().length, 1);
  assert.equal(await handler.handle({
    edited_message: { ...update.message, text: second, edit_date: update.message.date + 1 },
  }), "note");
  for (const invalid of [`1/2 ${second}`, `2/2 ${first}`, first, "12345"]) {
    assert.equal(await send(order, invalid), "rejected");
  }
  assert.equal(await send(order, `1/2 ${first}`), "tracking");
  assert.match(replies().at(-1), /2\/2/);
  const tracked = await state(order);
  assert.equal(tracked.version, 2);
  assert.deepEqual(tracked.shipments.map((row) => row.ttn), [first, second]);
  assert.equal(await f.statusOf(order), PROCESSING);
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany({ where: { order: { id: order.id } } });
  assert.equal(comments.length, 6);
  assert.doesNotMatch(JSON.stringify([comments, replies(), await f.orderRow(order)]), new RegExp(first + "|" + second));
});

test("only current admins may register or confirm, and denied events cannot be retried after promotion", async () => {
  const order = await postedOrder();
  const denied = { message: message(order, number(), 502) };
  assert.equal(await handler.handle(denied), "denied");
  members[502] = "administrator";
  assert.equal(await makeHandler().handle(denied), "duplicate");
  assert.equal(await send(order, number()), "tracking");
  const approval = await propose(order, "total 3");
  assert.equal(await send(order, approval, 503), "rejected");
  assert.equal(await send(await postedOrder(), approval), "rejected");
  members[501] = "member";
  assert.equal(await send(order, approval), "denied");
  assert.equal((await state(order)).total, 1);
});

test("ignores edits, including late originals and edits of the active status comment", async () => {
  const order = await postedOrder();
  const original = message(order, number());
  const edit = { ...original, text: `📦 ${number()}`, edit_date: original.date + 1 };
  assert.equal(await handler.handle({ edited_message: edit }), "note");
  assert.equal(await handler.handle({ message: original }), "note");
  const status = message(order, "");
  assert.equal(await handler.handle({ message: status }), "changed");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await handler.handle({ edited_message: { ...edit, message_id: status.message_id } }), "note");
  assert.equal((await state(order)).version, 0);
});

test("ignores registration and confirmation on closed orders", async () => {
  for (const status of [DONE, CANCELLED]) {
    const order = await postedOrder();
    assert.equal(await send(order, number()), "tracking");
    const approval = await propose(order, "total 2");
    await f.orders().where({ id: order.id }).update({ status });
    assert.equal(await send(order, approval), "rejected");
    assert.equal(await send(order, number()), "rejected");
    assert.equal((await state(order)).version, 1);
    assert.equal(await f.statusOf(order), status);
  }
});

test("rechecks replacement ownership, version and expiry before changing a slot", async () => {
  const order = await postedOrder();
  const original = number();
  const next = number();
  assert.equal(await send(order, `1/2 ${original}`), "tracking");
  const replace = `replace 1/2 ${next}`;
  const stale = await propose(order, replace);
  assert.equal(await send(order, `2/2 ${number()}`), "tracking");
  assert.equal(await send(order, stale), "rejected");
  const expired = await propose(order, replace);
  time += 600000;
  assert.equal(await send(order, expired), "rejected");
  const taken = await propose(order, replace);
  assert.equal(await send(await postedOrder(), next), "tracking");
  assert.equal(await send(order, taken), "rejected");
  assert.equal((await state(order)).shipments[0].ttn, original);
  const shrink = await propose(order, "total 1");
  assert.equal((await state(order)).total, 2);
  assert.equal(await makeHandler().handle({ message: message(order, shrink) }), "tracking");
  assert.equal(await send(order, shrink), "rejected");
  assert.equal((await state(order)).shipments.length, 1);
  assert.equal(await send(order, await propose(order, "total 3")), "tracking");
  assert.equal((await state(order)).total, 3);
});

test("manual identity verification requires missing evidence for this recipient and resets on replacement", async () => {
  const order = await postedOrder();
  const original = number();
  const verify = `verify 1 ${original}`;
  assert.equal(await send(order, original), "tracking");
  assert.equal(await send(order, verify), "rejected");
  await carrier(order, "missing");
  assert.equal(await send(order, `verify 1 ${number()}`), "rejected");
  const unsafe = await propose(order, verify);
  await carrier(order, "mismatch");
  assert.equal(await send(order, unsafe), "rejected");
  assert.equal(await send(order, verify), "rejected");
  await carrier(order, "missing");
  const changed = await propose(order, verify);
  await f.orders().where({ id: order.id }).update({ name: "Other" });
  assert.equal(await send(order, changed), "rejected");
  assert.equal(await send(order, verify), "rejected");
  const key = await carrier(order, "missing");
  const safe = await propose(order, verify);
  assert.equal((await state(order)).shipments[0].confirmedFor, null);
  assert.equal(await send(order, safe), "tracking");
  assert.equal((await state(order)).shipments[0].confirmedFor, key);
  assert.equal(await send(order, verify), "rejected");
  const next = number();
  assert.equal(await send(order, await propose(order, `replace 1/1 ${next}`)), "tracking");
  assert.deepEqual((await state(order)).shipments, [{ slot: 1, ttn: next, carrier: null, confirmedFor: null }]);
});

test("two handlers cannot claim the same TTN or apply the same event twice", async () => {
  const a = await postedOrder();
  const b = await postedOrder();
  const ttn = number();
  const first = { message: message(a, ttn) };
  const outcomes = await Promise.all([
    handler.handle(first), makeHandler().handle(first), makeHandler().handle({ message: message(b, ttn) }),
  ]);
  assert.deepEqual(outcomes.sort(), ["duplicate", "rejected", "tracking"]);
  assert.equal(replies().length, 2);
  assert.equal((await state(a)).version + (await state(b)).version, 1);
});

test("the webhook retries a failed admin check without leaking private input", async () => {
  const order = await postedOrder();
  const ttn = number();
  const update = { message: message(order, ttn) };
  const logs = captureErrorLogs(strapi);
  const post = () => fetch(`${app.url}/api/order-telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-secret" },
    body: JSON.stringify(update),
  });
  const original = strapi.config.get("order-telegram");
  strapi.config.set("order-telegram", {
    ...config, webhookSecret: "test-secret", botToken: "test-token", publicUrl: app.url,
  });
  strapi.orderTelegramHandler = handler;
  try {
    client.fail("getChatMember", new Error(ttn));
    assert.equal((await post()).status, 500);
    assert.equal((await state(order)).version, 0);
    client.fail("getChatMember", null);
    client.fail("sendMessage", new Error(ttn));
    assert.equal((await post()).status, 200);
    assert.equal((await state(order)).version, 1);
    assert.equal((await post()).status, 200);
    assert.equal(replies().length, 1);
    assert.doesNotMatch(JSON.stringify(logs.logged), new RegExp(ttn));
  } finally {
    logs.restore();
    delete strapi.orderTelegramHandler;
    strapi.config.set("order-telegram", original);
  }
});
