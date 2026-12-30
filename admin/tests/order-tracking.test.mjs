import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { createUpdateHandler } = require("../src/order-telegram/handler");
const { registerOrderPosts, recordThread } = require("../src/order-telegram/posts");
const { ORDER_COMMENT_UID } = require("../src/order-telegram/content-types");
const { loadActiveOrders } = require("../src/order-telegram/active-pages");
const { positionList, replies: trackingReplies } = require("../src/order-tracking/uk");
const { COMMANDS, ensureOrderTracking, readTracking, recipientKey, SHIPMENTS, TRACKING } = require("../src/order-tracking/store");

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

const postedOrder = async (existing, text = "order") => {
  const order = existing ?? await f.insertOrder({ status: PROCESSING, phone_number: "380000000000", name: "Test" });
  const channelMessageId = ++id;
  const thread = ++id;
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text }]);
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
  return replies().at(-1).match(/\n📦(👍 \d{15})$/u)[1];
};
const carrier = async (order, identity) => {
  const row = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  const key = recipientKey(row);
  await f.db(SHIPMENTS).where({ order_id: order.id }).update({
    carrier: JSON.stringify({ identity, recipientKey: key, checkedAt: time }),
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

test("shipment shortcut guidance separates registration, replacement, count and recipient checks", async () => {
  const order = await postedOrder();
  const first = number();
  const next = number();
  assert.equal(await send(order, "123"), "rejected");
  assert.match(replies().at(-1), /14.*📦.*1\/2/u);
  assert.equal(await send(order, `1/2 ${first}`), "tracking");
  assert.match(replies().at(-1), /Зареєстровано ТТН: 1\/2.*окреме 📦.*Відправлено/u);
  assert.equal(await send(order, `1/2 ${next}`), "rejected");
  assert.match(replies().at(-1), /📦🔁 1\/2 номер/u);
  assert.equal(await send(order, next), "rejected");
  assert.match(replies().at(-1), /📦🔢/u);
  assert.equal(await send(order, `🔍 2 ${first}`), "rejected");
  assert.equal(replies().at(-1), trackingReplies.absent);
  assert.equal(await send(order, `🔍 1 ${next}`), "rejected");
  assert.equal(replies().at(-1), trackingReplies.absent);
  assert.deepEqual((await state(order)).shipments.map(({ ttn }) => ttn), [first]);
  assert.doesNotMatch(JSON.stringify(replies()), new RegExp(first + "|" + next));
});

test("numeric confirmation preserves the stored token, admin, order, expiry and one-time use", async () => {
  const order = await postedOrder();
  assert.equal(await send(order, number()), "tracking");
  const proposal = message(order, "🔢 3");
  assert.equal(await handler.handle({ message: proposal }), "pending");
  const receipt = () => f.db(COMMANDS).where({ message_id: proposal.message_id }).first("token", "proposal");
  const pending = await receipt();
  assert.match(pending.token, /^[a-f0-9]{12}$/);
  const last = replies().at(-1).split("\n").at(-1);
  assert.equal(last, "📦👍 " + BigInt("0x" + pending.token).toString().padStart(15, "0"));
  const confirmation = { ...message(order, ""), text: last };
  const confirm = (message) => handler.handle({ message });
  assert.equal(await confirm({ ...message(order, "", 503), text: last }), "rejected");
  assert.equal(await confirm({ ...message(await postedOrder(), ""), text: last }), "rejected");
  for (const text of [last.slice(-15), "👍", last + " later", "📦👍", last + " 📦"]) {
    assert.equal(await confirm({ ...message(order, ""), text }), "note");
  }
  assert.deepEqual(await receipt(), pending);
  assert.equal((await state(order)).total, 1);
  time += 599999;
  assert.equal(await confirm(confirmation), "tracking");
  assert.deepEqual(await receipt(), { token: null, proposal: null });
  assert.equal(await makeHandler().handle({ message: confirmation }), "duplicate");
  assert.equal(await confirm({ ...message(order, ""), text: last }), "rejected");
  assert.equal(await send(order, "confirm " + pending.token), "rejected");
  assert.equal((await state(order)).total, 3);
  const expired = await propose(order, "➖ 1");
  time += 600000;
  assert.equal(await send(order, expired), "rejected");
  assert.equal((await state(order)).version, 2);
});

test("legacy confirmation codes issued before the shortcut still expire at ten minutes", async () => {
  const order = await postedOrder();
  assert.equal(await send(order, number()), "tracking");
  for (const [total, elapsed, outcome] of [[2, 599999, "tracking"], [3, 600000, "rejected"]]) {
    const original = message(order, "total " + total);
    assert.equal(await handler.handle({ message: original }), "pending");
    const { token } = await f.db(COMMANDS).where({ message_id: original.message_id }).first("token");
    assert.match(token, /^[a-f0-9]{12}$/);
    time += elapsed;
    assert.equal(await send(order, "confirm " + token), outcome);
    assert.equal(await send(order, "confirm " + token), "rejected");
    assert.equal((await state(order)).total, 2);
  }
});

const parcelOrder = async (lines = [{ quantity: 2 }, { quantity: 1 }], original = null) => {
  const items = lines.map((line, i) => ({ name: `Item ${i}`, price: 100, ...line }));
  const text = items.map((item, i) => [
    `${i + 1}️⃣ <b>Назва:</b> ${item.name}`,
    `<b>Кількість:</b> ${item.quantity}`,
    `<b>Ціна:</b> ${item.price} грн`,
    "<b>Знижка:</b> 0%",
  ].join("\n")).join("\n");
  return postedOrder(await f.insertOrder({
    status: PROCESSING, order: items, original_items: original && JSON.stringify(original),
  }), text);
};
const parcelPositions = async (order) => (await state(order)).shipments.map((entry) => entry.positions);

test("registration uses the line numbers shown before the first item change", async () => {
  const order = await parcelOrder([{ position: 4, quantity: 2 }, { position: 7, quantity: 1 }]);
  assert.equal(await send(order, `1/2 ${number()}: 4`), "rejected");
  assert.equal(await send(order, `1/2 ${number()}: 1-2`), "tracking");
  assert.deepEqual(await parcelPositions(order), [[1, 2]]);
  assert.equal(replies().at(-1), trackingReplies.progress(1, 2) + trackingReplies.withPositions([1, 2]));
  assert.equal(positionList([1, 2, 3, 4, 7]), "1–4, 7");
});

test("a malformed position list gets its own guidance only after a valid waybill", async () => {
  const order = await parcelOrder();
  for (const list of ["4-1", "100", "1,,2", ""]) {
    assert.equal(await send(order, `${number()}: ${list}`), "rejected");
    assert.match(replies().at(-1), /: 1-4, 7/);
  }
  assert.equal(await send(order, "123: 4-1"), "rejected");
  assert.equal(replies().at(-1), trackingReplies.invalid);
  assert.deepEqual(await parcelPositions(order), []);
});

test("missing and zero-quantity positions reject the whole list without renumbering remaining lines", async () => {
  const order = await parcelOrder([{ position: 2, quantity: 0 }, { position: 4, quantity: 1 }],
    Array.from({ length: 4 }, () => ({ quantity: 1 })));
  for (const bad of [9, 2, 1]) {
    assert.equal(await send(order, `1/2 ${number()}: 4, ${bad}`), "rejected");
    assert.deepEqual(await parcelPositions(order), []);
    assert.equal(replies().at(-1), trackingReplies.badPositions([bad]));
  }
  assert.equal(await send(order, `1/2 ${number()}: 4`), "tracking");
  assert.deepEqual(await parcelPositions(order), [[4]]);
});

test("another parcel cannot take an assigned position on registration or replacement", async () => {
  const order = await parcelOrder();
  assert.equal(await send(order, `1/2 ${number()}: 1`), "tracking");
  assert.equal(await send(order, `2/2 ${number()}: 1,2`), "rejected");
  assert.equal(replies().at(-1), trackingReplies.takenPositions([1]));
  assert.deepEqual(await parcelPositions(order), [[1]]);
  assert.equal(await send(order, `2/2 ${number()}: 2`), "tracking");
  assert.equal(await send(order, `replace 2/2 ${number()}: 1`), "rejected");
  assert.equal(replies().at(-1), trackingReplies.takenPositions([1]));
  assert.deepEqual(await parcelPositions(order), [[1], [2]]);
});

test("an existing waybill accepts its first list immediately and identical lists leave polling untouched", async () => {
  const order = await parcelOrder();
  const input = `1/2 ${number()}`;
  assert.equal(await send(order, input), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 2));
  assert.deepEqual(await parcelPositions(order), [null]);
  assert.equal(await send(order, input), "rejected");
  assert.equal(replies().at(-1), trackingReplies.used);
  await carrier(order, "missing");
  const before = await state(order);
  const tracking = () => f.db(TRACKING).where({ order_id: order.id });
  await tracking().update({ poll_at: 123 });
  assert.equal(await send(order, input + ": 2,1"), "tracking");
  const progress = trackingReplies.progress(1, 2) + trackingReplies.withPositions([1, 2]);
  assert.equal(replies().at(-1), progress);
  assert.deepEqual(await state(order), {
    ...before, version: 2, shipments: [{ ...before.shipments[0], positions: [1, 2] }],
  });
  assert.equal((await tracking().first()).poll_at, null);
  await tracking().update({ poll_at: 456 });
  assert.equal(await send(order, input + ": 1-2"), "tracking");
  assert.equal(replies().at(-1), progress);
  assert.deepEqual(await parcelPositions(order), [[1, 2]]);
  assert.equal((await state(order)).version, 2);
  assert.equal(Number((await tracking().first()).poll_at), 456);
});

test("changing positions requires confirmation and rechecks the current order lines", async () => {
  const order = await parcelOrder();
  const ttn = number();
  assert.equal(await send(order, ttn + ": 1"), "tracking");
  const approval = await propose(order, ttn + ": 2");
  const { token } = await f.db(COMMANDS).where({ order_id: order.id }).whereNotNull("token").first("token");
  assert.equal(replies().at(-1), trackingReplies.confirm(trackingReplies.changePositions(1, [1], [2]), token));
  assert.deepEqual(await parcelPositions(order), [[1]]);
  assert.equal(await send(order, approval), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 1) + trackingReplies.withPositions([2]));
  assert.deepEqual(await parcelPositions(order), [[2]]);
  const pending = await propose(order, ttn + ": 1");
  await f.orders().where({ id: order.id }).update({
    original_items: JSON.stringify(await f.storedItems(order)), order: JSON.stringify([{ position: 2, quantity: 1 }]),
  });
  assert.equal(await send(order, pending), "rejected");
  assert.equal(replies().at(-1), trackingReplies.badPositions([1]));
  assert.deepEqual(await parcelPositions(order), [[2]]);
});

test("replacement preserves positions unless the confirmed command supplies a new list", async () => {
  const order = await parcelOrder();
  assert.equal(await send(order, number() + ": 1"), "tracking");
  const keep = await propose(order, `replace 1/1 ${number()}`);
  assert.ok(replies().at(-1).includes(trackingReplies.withPositions([1])));
  assert.equal(await send(order, keep), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 1) + trackingReplies.withPositions([1]));
  assert.deepEqual(await parcelPositions(order), [[1]]);
  const next = number();
  const approval = await propose(order, `🔁 1/1 ${next}: 2`);
  assert.deepEqual(await parcelPositions(order), [[1]]);
  assert.equal(await send(order, approval), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 1) + trackingReplies.withPositions([2]));
  assert.deepEqual(await parcelPositions(order), [[2]]);
  assert.equal((await state(order)).shipments[0].ttn, next);
});

test("only mutations involving an order with a receipt queue a report, including replacement", async (t) => {
  const order = await parcelOrder();
  const ttn = number();
  const reports = [];
  const config = strapi.config.get("order-tracking");
  const sinks = strapi.orderReportSinks;
  t.after(() => {
    strapi.config.set("order-tracking", config);
    strapi.orderReportSinks = sinks;
  });
  strapi.config.set("order-tracking", { mode: "live", verified: true, apiKey: "local-test-key" });
  strapi.orderReportSinks = [{ name: "test", run: (_, id) => reports.push(id) }];
  assert.equal(await send(order, ttn + ": 1"), "tracking");
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(reports, []);

  const key = await carrier(order, "matched");
  await f.db(SHIPMENTS).where({ order_id: order.id }).update({ collected_for: key });
  const change = await propose(order, ttn + ": 2");
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(reports, []);
  assert.equal(await send(order, change), "tracking");
  await strapi.db.settleTransactionHooks();
  assert.equal((await state(order)).shipments[0].collectedFor, key);
  assert.deepEqual(reports, [order.id]);
  assert.equal(await send(order, ttn + ": 2"), "tracking");
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(reports, [order.id]);

  assert.equal(await send(order, await propose(order, `replace 1/1 ${number()}`)), "tracking");
  await strapi.db.settleTransactionHooks();
  assert.equal((await state(order)).shipments[0].collectedFor, null);
  assert.deepEqual(reports, [order.id, order.id]);
});

test("removing a slot or shrinking the total frees its positions", async () => {
  const order = await parcelOrder();
  assert.equal(await send(order, `1/3 ${number()}: 1`), "tracking");
  assert.equal(await send(order, `2/3 ${number()}: 2`), "tracking");
  assert.equal(await send(order, await propose(order, "remove 2")), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 3));
  assert.deepEqual(await parcelPositions(order), [[1]]);
  assert.equal(await send(order, `3/3 ${number()}: 2`), "tracking");
  assert.equal(await send(order, await propose(order, "total 2")), "tracking");
  assert.equal(replies().at(-1), trackingReplies.progress(1, 2));
  assert.deepEqual(await parcelPositions(order), [[1]]);
  assert.equal(await send(order, `2/2 ${number()}: 2`), "tracking");
  assert.deepEqual(await parcelPositions(order), [[1], [2]]);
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

test("removal keeps missing slots open until the last number is released and invalidates old approvals", async () => {
  const order = await postedOrder();
  const other = await postedOrder();
  const first = number();
  const last = number();
  assert.equal(await send(order, `1/3 ${first}`), "tracking");
  assert.equal(await send(order, `3/3 ${last}`), "tracking");
  assert.equal(await send(order, "remove 2"), "rejected");
  assert.equal(await send(order, "remove 1", 502), "denied");
  const before = await state(order);
  const stale = await propose(order, "remove 3");
  const approval = await propose(order, "remove 1");
  assert.ok(replies().at(-1).includes(first.slice(-4)));
  assert.equal(await send(other, first, 502), "denied");
  const denied = replies().at(-1);
  assert.equal(await send(other, number(), 502), "denied");
  assert.equal(replies().at(-1), denied);
  assert.equal(await send(other, first), "rejected");
  assert.match(replies().at(-1), /📦➖ 1/u);
  assert.equal(await send(order, approval, 503), "rejected");
  assert.equal(await send(other, approval), "rejected");
  assert.deepEqual(await state(order), before);
  const confirmation = { message: message(order, approval) };
  assert.equal(await handler.handle(confirmation), "tracking");
  assert.match(replies().at(-1), /1\/3/);
  assert.equal(await makeHandler().handle(confirmation), "duplicate");
  assert.equal(await send(order, approval), "rejected");
  assert.equal(await send(order, number()), "rejected");
  assert.deepEqual(await state(order), { version: 3, total: 3, shipments: [before.shipments[1]] });
  assert.equal(await send(other, first), "tracking");
  assert.equal(await send(order, await propose(order, "remove 3")), "tracking");
  assert.deepEqual(await state(order), { version: 4, total: 0, shipments: [] });
  assert.equal(await send(order, `3/4 ${number()}`), "tracking");
  assert.equal(await send(order, stale), "rejected");
  assert.equal((await state(order)).version, 5);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.doesNotMatch(JSON.stringify(replies()), new RegExp(first + "|" + last));
});

test("cancelled orders only release a link with fresh approval and leave order, stock and reports alone", async (t) => {
  const product = await f.catalog.coal();
  const order = await postedOrder(await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]));
  const ttn = number();
  assert.equal(await send(order, ttn), "tracking");
  const previous = await propose(order, "remove 1");
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await strapi.db.settleTransactionHooks();
  const row = await f.orderRow(order);
  const stock = await f.stock(product);
  const reports = [];
  const sinks = strapi.orderReportSinks;
  strapi.orderReportSinks = [{ name: "test", run: (_, orderId) => reports.push(orderId) }];
  t.after(() => { strapi.orderReportSinks = sinks; });
  await carrier(order, "missing");
  for (const input of [previous, number(), `replace 1/1 ${number()}`, "total 2", `verify 1 ${ttn}`]) {
    assert.equal(await send(order, input), "rejected", input);
  }
  const approval = await propose(order, "remove 1");
  assert.equal(await send(order, approval.replace("👍", "confrim")), "note");
  assert.equal((await state(order)).shipments[0].ttn, ttn);
  members[501] = "member";
  assert.equal(await send(order, approval), "denied");
  members[501] = "administrator";
  assert.equal(await send(order, approval), "tracking");
  assert.equal(await send(order, approval), "rejected");
  assert.deepEqual(await state(order), { version: 2, total: 0, shipments: [] });
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(await f.orderRow(order), row);
  assert.deepEqual(await f.stock(product), stock);
  assert.deepEqual(reports, []);
  assert.equal(await send(await postedOrder(), ttn), "tracking");
});

test("completion blocks both pending and new removals and keeps the number reserved", async () => {
  const order = await postedOrder();
  const ttn = number();
  assert.equal(await send(order, ttn), "tracking");
  const approval = await propose(order, "remove 1");
  await f.orders().where({ id: order.id }).update({ status: DONE });
  assert.equal(await send(order, approval), "rejected");
  assert.equal(await send(order, "remove 1"), "rejected");
  assert.equal(await send(await postedOrder(), ttn), "rejected");
  assert.match(replies().at(-1), /не виконане/);
  assert.equal((await state(order)).version, 1);
});

for (const [name, emoji, status] of [
  ["active", "👌", CONFIRMED], ["cancelled", "❌", CANCELLED], ["completed", "✅", DONE],
]) {
  test(`ambiguous parcel messages and edits leave ${name} orders, stock and tracking unchanged`, async () => {
    const product = await f.catalog.coal();
    const order = await postedOrder(await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]));
    assert.equal(await send(order, number()), "tracking");
    const original = { ...message(order, ""), text: emoji };
    assert.equal(await handler.handle({ message: original }), "changed");
    assert.equal(await f.statusOf(order), status);
    const row = await f.orderRow(order);
    assert.equal(Number(row.status_comment_id), original.message_id);
    const stock = await f.stock(product);
    const tracked = await state(order);
    const inputs = ["куьщму 1", "remve 1", "totl 2", "confrim 3fa9b1c2d4e5", "куігьу", "куыгьу"];
    inputs.push("ok", "👍", "відправлено 2 посилки", "📦 завтра");
    let editDate = original.date;
    for (const input of inputs) {
      const edited_message = { ...original, text: `📦️ ${input}`, edit_date: ++editDate };
      assert.equal(await handler.handle({ edited_message }), "note", input);
      assert.equal(await send(order, input), "note", input);
    }
    assert.deepEqual(await f.orderRow(order), row);
    assert.deepEqual(await f.stock(product), stock);
    assert.deepEqual(await state(order), tracked);
    assert.equal(await send(order, ""), "changed");
    assert.equal(await f.statusOf(order), SHIPPED);
  });
}

const reopen = async (order) => {
  time += 1000;
  assert.equal(await makeHandler().handle({ message: { ...message(order, ""), text: "🔄" } }), "changed");
  assert.equal(await f.statusOf(order), PROCESSING);
};

test("a shipping note stays readable and silent even after reopening", async () => {
  const order = await postedOrder();
  const note = { message: message(order, "ok") };
  await f.updateOrder(order, { orderStatus: DONE });
  assert.equal(await handler.handle(note), "note");
  await reopen(order);
  assert.equal(await makeHandler().handle(note), "note");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(replies(), []);
  const saved = await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { messageId: note.message.message_id } });
  assert.equal(saved.text, note.message.text);
  assert.match(saved.summary, /📦 ok/);
});

test("an older tracking rejection stays terminal while edits of the current status still work", async () => {
  const order = await postedOrder();
  const note = message(order, "ok");
  await f.db(COMMANDS).insert({ order_id: order.id, message_id: note.message_id });
  assert.equal(await handler.handle({ message: note }), "duplicate");
  assert.equal(await f.statusOf(order), PROCESSING);
  const original = { ...message(order, ""), text: "👌" };
  assert.equal(await handler.handle({ message: original }), "changed");
  const edit = { ...original, edit_date: original.date + 1, text: "📦" };
  time += 1000;
  assert.equal(await handler.handle({ edited_message: edit }), "changed");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await makeHandler().handle({ message: original }), "duplicate");
});

test("a cancellation during the admin check prevents shipping on the first and later deliveries", async () => {
  const product = await f.catalog.coal();
  const order = await postedOrder(await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]));
  assert.equal(await send(order, number()), "tracking");
  const tracked = await state(order);
  const call = client.call;
  let stock;
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      await f.updateOrder(order, { orderStatus: CANCELLED });
      stock = await f.stock(product);
    }
    return call(method, params);
  };
  const note = { message: message(order, "") };
  assert.equal(await makeHandler().handle(note), "stale");
  client.call = call;
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.deepEqual(await f.stock(product), stock);
  assert.deepEqual(await state(order), tracked);
  await reopen(order);
  assert.equal(await makeHandler().handle(note), "duplicate");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(replies().length, 2);
  assert.match(replies().at(-1), /новіше рішення/);
});

test("a slow handler cannot undo another handler's terminal rejection after reopening", async () => {
  const order = await postedOrder();
  const note = { message: message(order, "") };
  const call = client.call;
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      checking.resolve();
      await resume.promise;
    }
    return call(method, params);
  };
  const slow = handler.handle(note);
  await checking.promise;
  try {
    await f.updateOrder(order, { orderStatus: DONE });
    assert.equal(await makeHandler().handle(note), "stale");
    await reopen(order);
  } finally {
    resume.resolve();
  }
  assert.equal(await slow, "duplicate");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(replies().length, 1);
  assert.match(replies()[0], /новіше рішення/);
});

test("standalone shipping respects a newer decision, retries temporary failures and keeps denials terminal", async () => {
  const order = await postedOrder();
  await f.updateOrder(order, { orderStatus: DONE });
  const call = client.call;
  client.call = async (method, params) => {
    if (method === "getChatMember") {
      client.call = call;
      await reopen(order);
    }
    return call(method, params);
  };
  const closed = { message: message(order, "") };
  assert.equal(await handler.handle(closed), "stale");
  assert.equal(await makeHandler().handle(closed), "duplicate");
  const denied = { message: message(order, "", 502) };
  assert.equal(await handler.handle(denied), "denied");
  members[502] = "administrator";
  assert.equal(await makeHandler().handle(denied), "denied");
  const note = { message: message(order, "") };
  client.fail("getChatMember", new Error("temporary"));
  await assert.rejects(makeHandler().handle(note));
  client.fail("getChatMember", null);
  assert.equal(await f.statusOf(order), PROCESSING);
  const results = await Promise.all([makeHandler().handle(note), makeHandler().handle(note)]);
  assert.deepEqual(results.sort(), ["changed", "duplicate"]);
  assert.equal(await f.statusOf(order), SHIPPED);
  await f.updateOrder(order, { orderStatus: DONE });
  assert.equal(await makeHandler().handle(note), "duplicate");
  assert.equal(replies().length, 2);
});

test("anonymous confirmations belong to the originating chat, separate from users and other chats", async () => {
  const order = await postedOrder();
  const anonymous = (input, chat) => handler.handle({ message: {
    ...message(order, input), from: { id: 501, is_bot: true }, sender_chat: { id: chat },
  } });
  assert.equal(await anonymous(number(), config.groupId), "tracking");
  assert.equal(await anonymous("total 2", config.groupId), "pending");
  const approval = replies().at(-1).match(/\n📦(👍 \d{15})$/u)[1];
  assert.equal(await anonymous(approval, config.channelId), "rejected");
  assert.equal(await send(order, approval), "rejected");
  assert.equal(await anonymous(approval, config.groupId), "tracking");
  const named = await propose(order, "total 3");
  assert.equal(await anonymous(named, config.groupId), "rejected");
  assert.equal(await send(order, named), "tracking");
});

test("a legacy order stays listed but needs an active status before registration", async () => {
  const order = await postedOrder(await f.insertOrder({ status: null }));
  const ttn = number();
  assert.equal(await send(order, ttn), "rejected");
  assert.match(replies().at(-1), /статус.*👌/);
  assert.equal((await state(order)).total, 0);
  assert.ok((await loadActiveOrders(strapi, time)).some(({ id }) => id === order.id));
  assert.equal(await handler.handle({ message: { ...message(order, ""), text: "👌" } }), "changed");
  assert.equal(await send(order, ttn), "tracking");
});

test("shrinking away all registered slots clears the expected count and frees the number", async () => {
  const order = await postedOrder();
  const ttn = number();
  assert.equal(await send(order, "2/2 " + ttn), "tracking");
  assert.equal(await send(order, await propose(order, "total 1")), "tracking");
  assert.match(replies().at(-1), /немає ТТН/);
  assert.deepEqual(await state(order), { version: 2, total: 0, shipments: [] });
  assert.equal(await send(order, "3/3 " + ttn), "tracking");
});

test("free notes mask tracking numbers and proposal codes even in mixed input", async () => {
  const order = await postedOrder();
  for (const text of [
    "📦 20450000000001: 1 ще не відправлено", "📦 confirm tomorrow",
    "📦 note 2045 0000 0000 01", "📦 note 2045-0000-0000-0", "📦 20450000000001 later",
    "📦 2045 - 0000 - 0000 - 01 later", "📦 2045.0000.0000.01 later", "📦 20450O00000001 later",
    "📦 confirm abcd1234abcd later", "📦 confrim abcdefabcdef", "📦 👍 000071334852190 check",
    "see 📦 20450000000001", "✅\n📦 confirm 12ab1234abcd", "note 20450000000001", "20450000000001",
  ]) {
    const original = { ...message(order, ""), text };
    assert.equal(await handler.handle({ message: original }), "note", text);
    const saved = await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { messageId: original.message_id } });
    assert.equal(saved.text, "[tracking]");
    assert.ok(saved.summary.endsWith("[tracking]"));
    assert.equal(saved.statusSet, null);
    assert.equal(saved.commandState.outcome, undefined);
  }
  assert.equal(await send(order, "відправлено 2 посилки"), "note");
  assert.deepEqual(replies(), []);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await send(order, ""), "changed");
  assert.equal(await f.statusOf(order), SHIPPED);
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
  assert.deepEqual((await state(order)).shipments, [
    { slot: 1, ttn: next, carrier: null, confirmedFor: null, collectedFor: null, positions: null },
  ]);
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

test("a short labelled waybill with a position list never ships an order", async () => {
  const order = await postedOrder();
  assert.equal(await send(order, "ТТН 1234: 1-4"), "rejected");
  assert.equal(replies().at(-1), trackingReplies.invalid);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.ok(!client.calls.some(({ method }) => method === "setMessageReaction"));
});
