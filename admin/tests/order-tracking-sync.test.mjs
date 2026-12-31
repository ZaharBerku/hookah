import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { queuedOrderReports } = require("../src/order-report/events");
const { reconcileOrders } = require("../src/order-report/reconcile");
const { createUpdateHandler } = require("../src/order-telegram/handler");
const { loadActiveOrders, buildActivePages } = require("../src/order-telegram/active-pages");
const { registerOrderPosts, recordThread, postsOf } = require("../src/order-telegram/posts");
const { collectedPositions } = require("../src/order-tracking/collected");
const { parseTracking } = require("../src/order-tracking/commands");
const { applyTracking } = require("../src/order-tracking/operations");
const { readTrackingProgress } = require("../src/order-tracking/progress");
const { parcelView } = require("../src/order-portal/parcels");
const { startTracking, stopTracking } = require("../src/order-tracking/scheduler");
const {
  TRACKING, SHIPMENTS, PUSH, COMMANDS, POLL_MS, SWEEP_MS, readTracking, recipientKey, expireProposals,
} = require("../src/order-tracking/store");
const { syncOrder, syncTracking } = require("../src/order-tracking/sync");

const phone = "380500000000";
const placed = new Date("2026-12-18T09:00:00Z");
const live = { mode: "live", apiKey: "local-test-key", verified: true };
const sheet = "Доходи";
let app, strapi, f, telegram, report, time;
let id = 1000;
const number = () => String(99000000000000 + ++id);
const now = () => time;
const next = () => { time += POLL_MS; };
const settle = async () => {
  await strapi.db.settleTransactionHooks();
  const deadline = Date.now() + 5000;
  while (queuedOrderReports(strapi).length) {
    if (Date.now() > deadline) assert.fail("order report did not settle");
    await delay(5);
  }
};

before(async () => {
  app = await startStrapi({ name: "tracking_sync", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
beforeEach(async () => {
  await f.db(PUSH).delete();
  await f.db(TRACKING).delete();
  await f.db(SHIPMENTS).delete();
  time = Date.parse("2026-12-20T12:00:00Z");
  strapi.config.set("order-tracking", { ...live });
  strapi.config.set("order-telegram", { channelId: "-1001000" });
  telegram = fakeClient();
  report = createFakeSheet();
  strapi.orderTelegramClient = telegram;
});
afterEach(async () => {
  await stopTracking(strapi);
  await settle();
  delete strapi.orderTelegramClient;
  delete strapi.orderReportClient;
  delete strapi.orderReportSinks;
});
after(() => app?.stop());

const command = (order, text, messageId = ++id) => applyTracking(strapi, order.id, parseTracking(text), {
  messageId, actor: "admin", admin: true, now: () => new Date(time),
});
const propose = async (order, text, messageId) => {
  const result = await command(order, text, messageId);
  assert.equal(result.outcome, "pending");
  return result.text.match(/\n📦(👍 \d{15})$/u)[1];
};
const confirm = async (order, text) => {
  const result = await command(order, await propose(order, text));
  assert.equal(result.outcome, "tracking");
};
const add = async (order, text) => assert.equal((await command(order, text)).outcome, "tracking");
const state = (order) => readTracking(f.db, order.id);
const progress = async (order) => (await readTrackingProgress(strapi, [order.id], time)).get(order.id);
const makeOrder = async (product) => {
  const order = product
    ? await f.createOrder([{ compositeId: product.compositeId, quantity: 1 }], { phoneNumber: phone })
    : await f.insertOrder({ status: PROCESSING, name: "Client", phone_number: phone });
  await f.orders().where({ id: order.id }).update({ created_at: placed });
  await registerOrderPosts(strapi, order.id, [{ messageId: ++id, text: `🔄 ${PROCESSING}\nitems` }]);
  await settle();
  return order;
};
const tracked = async () => {
  const order = await makeOrder();
  const ttn = number();
  await add(order, ttn);
  return { order, ttn };
};
const threadFor = async (order) => {
  const config = { channelId: -1001000, groupId: -1002000 };
  const handler = createUpdateHandler(strapi, { client: telegram, config, now: () => new Date(++time) });
  const [{ channelMessageId }] = await postsOf(strapi, order.id);
  const threadMessageId = ++id;
  await recordThread(strapi, { channelMessageId, threadMessageId });
  return (text, user = 501) => handler.handle({ message: {
    message_id: ++id, message_thread_id: threadMessageId, chat: { id: config.groupId },
    from: { id: user, first_name: "Admin" }, text, date: Math.floor(time / 1000),
  } });
};
const row = (Number, code = 9, extra = {}) => ({
  Number, StatusCode: String(code), OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
  PhoneRecipient: phone, DateCreated: "18-12-2026 13:00:00",
  RecipientDateTime: [9, 10, 11].includes(code) ? "20.12.2026 12:00:00" : "",
  ...extra,
});
const reply = (data) => Response.json({ success: true, data, errors: [], warnings: [] });
const poll = async (rows, during) => {
  const summary = await syncTracking(strapi, {
    now,
    fetchImpl: async (...args) => {
      await during?.(...args);
      return reply(rows);
    },
  });
  await settle();
  assert.equal(summary.failed, 0);
  return summary;
};

const direct = { CreatedOnTheBasis: [], Redelivery: 0 };
const recipient = (order) => strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
const splitOrder = async (registerSecond = true) => {
  const order = await f.insertOrder({
    status: SHIPPED, phone_number: phone, created_at: placed, order: [{ quantity: 1 }, { quantity: 2 }],
  });
  const first = number(), second = number();
  await add(order, "1/2 " + first + ": 1-2");
  if (registerSecond) await add(order, "2/2 " + second);
  const reports = [];
  strapi.orderReportSinks = [{ name: "test", run: (_, id) => reports.push(id) }];
  return { order, first, second, reports, delivery: row(first, 9, direct), transit: row(second, 5, direct) };
};

test("live waybill commands and carrier polls update partial cash until all parcels arrive", async () => {
  const products = [];
  for (let i = 0; i < 3; i++) {
    products.push(await f.createProduct({ name: `Parcel item ${++id}`, price: 100, stock: 10 }));
  }
  products.sort((a, b) => a.compositeId < b.compositeId ? -1 : 1);
  await f.products().whereIn("od_id", products.map((product) => product.odId)).update({ purchase_price: 60 });
  const order = await f.createOrder(products.map(({ compositeId }, i) => ({ compositeId, quantity: 2 ** i })),
    { phoneNumber: phone });
  await f.orders().where({ id: order.id }).update({ created_at: placed });
  const text = (await f.storedItems(order)).map((item, i) => [
    `${i + 1}️⃣ <b>Назва:</b> ${item.name}`,
    `<b>Кількість:</b> ${item.quantity}`,
    "<b>Ціна:</b> 100 грн",
    "<b>Знижка:</b> 0%",
  ].join("\n")).join("\n");
  await registerOrderPosts(strapi, order.id, [{ messageId: ++id, text: "order\n" + text }]);
  await settle();
  strapi.orderReportClient = report.client;
  const send = await threadFor(order);
  const first = number(), second = number();
  assert.equal(await send(`📦 1/2 ${first}: 1-2`), "tracking");
  assert.equal(await send(`📦 2/2 ${second}: 3`), "tracking");
  await poll([row(first), row(second, 5)]);
  assert.equal(report.cell(sheet, "I2"), "Частково");
  assert.equal(report.cell(sheet, "W2"), 120);
  next();
  await poll([row(first), row(second)]);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal(report.cell(sheet, "I2"), "Так");
  assert.equal(report.cell(sheet, "W2"), undefined);
});

test("a partial receipt queues one report and survives missing, linked and repeated evidence", async () => {
  const { order, first, delivery, transit, reports } = await splitOrder();
  const key = recipientKey(await recipient(order));
  await poll([delivery, transit]);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual((await state(order)).shipments.map((s) => s.collectedFor), [key, null]);
  assert.deepEqual(reports, [order.id]);
  for (const rows of [
    [transit], [row(first, 106), transit], [row(first, 106, { Status: "Часткове повернення товару" }), transit],
    [row(first, 9, { Status: "Відправлення отримано відправником" }), transit], [delivery, transit],
  ]) {
    next();
    await poll(rows);
    assert.equal((await state(order)).shipments[0].collectedFor, key);
    assert.deepEqual(reports, [order.id]);
  }
  next();
  await poll([row(first, 103), transit]);
  assert.equal((await state(order)).shipments[0].collectedFor, null);
  assert.deepEqual(reports, [order.id, order.id]);
});

test("carrier wording cannot grant new credit or revoke earlier cash and recipient confirmation", async () => {
  const items = [];
  for (const name of ["First", "Second"]) {
    const { compositeId } = await f.createProduct({ name, price: 100, purchasePrice: 60 });
    items.push({ compositeId, quantity: 1 });
  }
  const order = await f.createOrder(items, { phoneNumber: phone });
  await f.orders().where({ id: order.id }).update({ created_at: placed });
  await settle();
  const first = number(), second = number();
  await add(order, "1/2 " + first + ": 1");
  await add(order, "2/2 " + second + ": 2");
  strapi.orderReportClient = report.client;
  const key = recipientKey(await recipient(order));
  const hidden = row(first, 9, { PhoneRecipient: "", Status: "Посилку отримано" });
  const partial = row(second, 9, { Status: "Відправлення отримано частково" });
  const sender = row(second, 9, { Status: "Відправлення отримано відправником" });
  await poll([hidden, sender]);
  assert.deepEqual((await state(order)).shipments.map((item) => item.collectedFor), [null, null]);
  assert.deepEqual(report.calls, []);
  await confirm(order, "verify 1 " + first);
  assert.equal((await state(order)).shipments[0].collectedFor, null);
  await poll([hidden, partial]);
  assert.deepEqual((await state(order)).shipments.map((item) => item.collectedFor), [key, null]);
  assert.equal((await progress(order)).delivered, 1);
  assert.equal(report.cell(sheet, "W2"), 40);
  for (const fields of [
    { Status: "Відправлення отримано частково" }, { Status: "Відправлення отримано відправником" },
    { Status: "Відправлення повернуто" }, { Status: "Відмовився від отримання" },
    { StatusCode: 106, Status: "Часткове повернення товару" }, { StatusCode: 106, Status: "Переадресовано" }, null,
  ]) {
    next();
    await poll(fields ? [{ ...hidden, ...fields }, sender] : []);
    const { shipments } = await state(order);
    assert.deepEqual(shipments.map((item) => item.collectedFor), [key, null]);
    assert.deepEqual(shipments.map((item) => item.positions), [[1], [2]]);
    assert.equal(shipments[0].confirmedFor, key);
    assert.equal((await progress(order)).delivered, 0);
    assert.equal(report.cell(sheet, "I2"), "Частково");
    assert.equal(report.cell(sheet, "W2"), 40);
    assert.equal(await f.statusOf(order), PROCESSING);
  }
  next();
  await poll([hidden, row(second, 11, { Status: "Грошовий переказ видано одержувачу.", Redelivery: 1 })]);
  assert.equal((await progress(order)).delivered, 1);
  assert.equal(await f.statusOf(order), PROCESSING);
  next();
  await poll([hidden, row(second, 11, { Status: "Відправлення отримано. Грошовий переказ видано одержувачу." })]);
  assert.deepEqual((await state(order)).shipments.map((item) => item.collectedFor), [key, key]);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal(report.cell(sheet, "I2"), "Так");
  assert.equal(report.cell(sheet, "W2"), undefined);
});

test("repeated carrier outages keep one dated buyer observation without restoring operational evidence", async () => {
  const { order, first, second, delivery, transit, reports } = await splitOrder();
  const read = async () => parcelView({ ...await recipient(order), tracking: await state(order) }, time);
  const outage = async () => {
    next();
    const result = await syncOrder(strapi, order.id, { now, fetchImpl: async () => new Response(null, { status: 503 }) });
    await settle();
    assert.equal(result.outcome, "problem");
  };
  await poll([delivery, transit]);
  const proven = await read();
  let previous;
  for (let i = 0; i < 2; i++) {
    await outage();
    const detail = await read();
    assert.deepEqual(detail.progress, { total: 2, delivered: 1, problem: "pending" });
    assert.deepEqual(detail.parcels, proven.parcels);
    assert.equal(detail.trackingCheckedAt, proven.trackingCheckedAt);
    const listed = (await readTrackingProgress(strapi, [order.id], time, { project: parcelView })).get(order.id);
    assert.deepEqual(listed.progress, detail.progress);
    assert.equal(listed.trackingCheckedAt, proven.trackingCheckedAt);
    const staff = await progress(order);
    assert.equal(staff.delivered, 0);
    assert.equal(staff.problem, "retry");
    assert.equal((await command(order, "verify 1 " + first)).outcome, "rejected");
    assert.equal(await f.statusOf(order), SHIPPED);
    assert.deepEqual(reports, [order.id]);
    const { shipments } = await state(order);
    const carrier = shipments[0].carrier;
    assert.doesNotMatch(JSON.stringify(carrier), new RegExp([first, phone].join("|")));
    if (previous) assert.deepEqual({ ...carrier, checkedAt: previous.checkedAt }, previous);
    previous = carrier;
    const replacement = { ...shipments[0], ttn: number() };
    const swapped = parcelView({ ...await recipient(order), tracking: { shipments: [replacement], total: 1 } }, time);
    assert.deepEqual(swapped.parcels, [{ slot: 1, stage: "pending", checkedAt: null }]);
  }
  next();
  await poll([delivery, row(second, 9, direct)]);
  assert.equal((await read()).progress.delivered, 2);
  assert.equal(await f.statusOf(order), DONE);
});

test("a retry never borrows a receipt from an earlier recipient or an unverified or blocked observation", async () => {
  const { order, first, second, delivery, transit } = await splitOrder();
  const read = async () => parcelView({ ...await recipient(order), tracking: await state(order) }, time);
  const retry = async () => { next(); await poll([]); };
  await retry();
  assert.equal((await read()).trackingCheckedAt, null);
  next();
  await poll([delivery, transit]);
  await retry();
  assert.equal((await read()).progress.delivered, 1);
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000111" });
  assert.equal((await read()).trackingCheckedAt, null);
  await retry();
  await f.orders().where({ id: order.id }).update({ phone_number: phone });
  await retry();
  assert.equal((await read()).parcels.some((p) => p.ttn), false);
  next();
  await poll([delivery, transit]);
  next();
  await poll([{ ...delivery, PhoneRecipient: "" }, row(second, 106)]);
  await retry();
  assert.equal((await read()).parcels.some((p) => p.ttn), false);
  next();
  await poll([delivery, transit]);
  next();
  await poll([row(first, 103), { ...transit, PhoneRecipient: "380500000111" }]);
  const refusedAt = new Date(time).toISOString();
  await retry();
  const blocked = await read();
  assert.equal(blocked.progress.problem, "refused");
  assert.equal(blocked.parcels.some((p) => p.ttn), false);
  assert.equal(blocked.parcels[0].checkedAt, refusedAt);
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000111" });
  await retry();
  assert.equal((await read()).progress.problem, "pending");
});

test("swapping the collected slot queues a report even when the count stays unchanged", async () => {
  const { order, first, second, delivery, transit, reports } = await splitOrder();
  await poll([delivery, transit]);
  next();
  await poll([row(first, 103), row(second, 9, direct)]);
  const key = recipientKey(await recipient(order));
  assert.deepEqual((await state(order)).shipments.map((s) => s.collectedFor), [null, key]);
  assert.deepEqual(reports, [order.id, order.id]);
});

test("a structured partial return on 106 reverses only its own collection and persists", async () => {
  const { order, first, second, delivery, transit, reports } = await splitOrder();
  const key = recipientKey(await recipient(order));
  await poll([delivery, transit]);
  next();
  await poll([row(first, 106, { PartialReturnGoods: [{}] }), row(second, 10, { Status: "Грошовий переказ відправлено." })]);
  assert.deepEqual((await state(order)).shipments.map((item) => item.collectedFor), [null, key]);
  next();
  await poll([delivery, row(second)]);
  const { shipments } = await state(order);
  assert.deepEqual(shipments.map((item) => item.collectedFor), [null, key]);
  assert.deepEqual(shipments.map((item) => item.carrier.stage), ["return", "delivered"]);
  assert.deepEqual(reports, [order.id, order.id]);
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("an unregistered second slot blocks completion but not the first receipt", async () => {
  const { order, delivery, reports } = await splitOrder(false);
  await poll([delivery]);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal((await progress(order)).problem, "slots");
  assert.equal((await state(order)).shipments[0].collectedFor, recipientKey(await recipient(order)));
  assert.deepEqual(reports, [order.id]);
});

test("missing identity requires confirmation and another delivery observation before collection", async () => {
  const { order, first, delivery, reports } = await splitOrder(false);
  const missing = { ...delivery, PhoneRecipient: "" };
  await poll([missing]);
  await confirm(order, "verify 1 " + first);
  assert.equal((await state(order)).shipments[0].collectedFor, null);
  assert.deepEqual(reports, []);
  await poll([missing]);
  assert.equal((await state(order)).shipments[0].collectedFor, recipientKey(await recipient(order)));
  assert.deepEqual(reports, [order.id]);
});

test("dry-run never records a partial receipt or queues its report", async () => {
  const { order, delivery, transit, reports } = await splitOrder();
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  await poll([delivery, transit]);
  assert.deepEqual((await state(order)).shipments.map((s) => s.collectedFor), [null, null]);
  assert.deepEqual(reports, []);
});

test("commands cannot trigger reports from earlier receipts in dry-run or off mode", async () => {
  const { order, first, delivery, transit, reports } = await splitOrder();
  await poll([delivery, transit]);
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  await confirm(order, "1/2 " + first + ": 1");
  strapi.config.set("order-tracking", { mode: "off" });
  await confirm(order, "remove 1");
  await settle();
  assert.deepEqual(reports, [order.id]);
});

test("collected positions follow the current recipient and expose the effective tracking mode", async () => {
  const { order, delivery, transit } = await splitOrder();
  await poll([delivery, transit]);
  const read = async () => collectedPositions(strapi, f.db, await recipient(order));
  assert.deepEqual(await read(), { live: true, positions: [1, 2] });
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  assert.deepEqual(await read(), { live: false, positions: [1, 2] });
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000001" });
  assert.deepEqual(await read(), { live: false, positions: [] });
});

test("collected positions form a sorted union and tolerate missing tracking tables", async () => {
  const { order } = await splitOrder();
  const current = await recipient(order);
  const slots = () => f.db(SHIPMENTS).where({ order_id: order.id });
  await slots().update({ collected_for: recipientKey(current) });
  assert.deepEqual(await collectedPositions(strapi, f.db, current), { live: true, positions: [1, 2] });
  await slots().where({ slot: 2 }).update({ positions: "[2,10,3]" });
  assert.deepEqual(await collectedPositions(strapi, f.db, current), { live: true, positions: [1, 2, 3, 10] });
  const trx = await f.db.transaction();
  try {
    await trx.schema.renameTable(SHIPMENTS, "hidden_shipments");
    assert.deepEqual(await collectedPositions(strapi, trx, current), { live: true, positions: [] });
  } finally {
    await trx.rollback();
  }
});

test("never combines replies across polls, ships on acceptance and pays once on full receipt", async () => {
  const product = await f.catalog.coal();
  const order = await makeOrder(product);
  const stock = await f.stock(product);
  const a = number();
  const b = number();
  strapi.orderReportClient = report.client;
  await add(order, "2/2 " + b);
  assert.equal((await poll([row(b)])).problem, 1);
  assert.deepEqual(await progress(order), { total: 2, registered: 1, delivered: 1, accepted: 1, problem: "slots" });
  await add(order, "1/2 " + a);
  await poll([row(a)]);
  assert.equal((await progress(order)).problem, "retry");
  next();
  await poll([row(b), row(a, 1)]);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(report.cell(sheet, "H2"), PROCESSING);
  assert.equal(report.cell(sheet, "I2"), "Перевірити");
  assert.deepEqual(telegram.calls, []);
  next();
  assert.equal((await poll([row(b), row(a, 7)])).shipped, 1);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(report.cell(sheet, "I2"), "Перевірити");
  assert.equal((await progress(order)).problem, null);
  next();
  await poll([row(a, 8), row(b, 9)]);
  assert.equal(await f.statusOf(order), SHIPPED);
  next();
  assert.equal((await poll([row(b, 11), row(a, 10)])).done, 1);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal(report.cell(sheet, "I2"), "Так");
  assert.equal(report.cell(sheet, "T2"), "Так");
  assert.deepEqual(await f.stock(product), stock);
  assert.equal(await f.isReserved(order), true);
  const saved = await f.orderRow(order);
  assert.equal(saved.status_comment_id, null);
  assert.equal(saved.status_changed_by, "Нова пошта");
  assert.match((await postsOf(strapi, order.id))[0].header, /^✅/);
  assert.deepEqual(telegram.calls.map(({ method }) => method), ["editMessageText", "editMessageText"]);
  assert.doesNotMatch(JSON.stringify([telegram.calls, await progress(order), report.calls]), new RegExp([a, b, phone].join("|")));
  const writes = report.writes();
  assert.equal(writes.filter(({ data }) => data.some(({ range }) => /[A-Z]2:/.test(range))).length, 3);
  next();
  let called = false;
  await poll([], () => { called = true; });
  assert.equal(called, false);
  assert.deepEqual(report.writes(), writes);
  assert.equal(telegram.calls.length, 2);
});

test("an empty basis list permits transit and a separate trustee phone does not block collection", async () => {
  const { order, ttn } = await tracked();
  for (const [code, Status] of [
    [5, "Відправлення прямує до м. Дніпро."],
    [6, "Відправлення у м. Чернівці. Очікуйте повідомлення про прибуття"],
    [7, "Прибув у відділення"],
  ]) {
    await poll([row(ttn, code, { ...direct, Status, RecipientDateTime: undefined })]);
    assert.deepEqual(await progress(order), { total: 1, registered: 1, accepted: 1, delivered: 0, problem: null });
    assert.equal(await f.statusOf(order), SHIPPED);
    next();
  }
  await poll([row(ttn, 9, { ...direct, TrusteeRecipientPhone: "380500000001" })]);
  assert.equal(await f.statusOf(order), DONE);
});

test("off and dry-run leave the order, evidence, Telegram, stock and report untouched", async () => {
  const product = await f.catalog.coal();
  const order = await makeOrder(product);
  const ttn = number();
  await add(order, ttn);
  const stock = await f.stock(product);
  const before = await f.orderRow(order);
  const stored = await state(order);
  strapi.orderReportClient = report.client;
  let calls = 0;
  const count = () => { calls += 1; };
  strapi.config.set("order-tracking", { ...live, verified: false });
  assert.equal((await poll([row(ttn)], count)).mode, "off");
  assert.equal(calls, 0);
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  assert.equal((await poll([row(ttn)], count)).done, 1);
  assert.equal(calls, 1);
  assert.deepEqual(await state(order), stored);
  assert.deepEqual(await f.orderRow(order), before);
  assert.deepEqual(await f.stock(product), stock);
  assert.deepEqual(report.calls, []);
  assert.deepEqual(telegram.calls, []);
});

test("dry-run predicts shipping for transit with an inflected region but blocks a region conflict", async () => {
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  const { order, ttn } = await tracked();
  await f.updateOrder(order, { address: "с. Іванівка, Київська обл." });
  await settle();
  telegram.calls.length = 0;
  const parcel = row(ttn, 4, { Status: "Відправлення у місті Київ." });
  const transit = await poll([{ ...parcel, CityRecipient: "Іванівка (Київській області)" }]);
  assert.equal(transit.shipped, 1);
  assert.equal(transit.done, 0);
  const conflict = await poll([{ ...parcel, CityRecipient: "Іванівка, Одеської обл." }]);
  assert.equal(conflict.problems.mismatch, 1);
  assert.equal(conflict.shipped, 0);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await state(order)).shipments[0].carrier, null);
  assert.deepEqual(telegram.calls, []);
});

test("dry-run logs only fixed counters for stages, identity checks and primary problems", async (t) => {
  strapi.config.set("order-tracking", { ...live, mode: "dry-run" });
  const data = new Map();
  const secret = "sensitive-provider-code";
  for (const fields of [
    { StatusCode: 106 }, { StatusCode: secret }, { PhoneRecipient: "380500000001" },
    { PhoneRecipient: "" }, null, {},
  ]) {
    const { order, ttn } = await tracked();
    data.set(ttn, fields && row(ttn, 9, { ...fields, private: order.id }));
  }
  const logs = [];
  for (const method of ["info", "warn", "error"]) t.mock.method(strapi.log, method, (...args) => logs.push(args));
  const scheduler = startTracking(strapi, { now, fetchImpl: async (_, { body }) => {
    const [{ DocumentNumber }] = JSON.parse(body).methodProperties.Documents;
    const parcel = data.get(DocumentNumber);
    if (!parcel) throw Object.assign(new Error(DocumentNumber + phone), { name: secret, code: secret });
    return reply([parcel]);
  } });
  await scheduler.tick();
  await stopTracking(strapi);
  assert.equal(logs.length, 1);
  const [[line]] = logs;
  assert.match(line, /^Order tracking /);
  const summary = JSON.parse(line.slice("Order tracking ".length));
  const populated = (counts) => Object.fromEntries(Object.entries(counts).filter(([, value]) => value));
  assert.deepEqual(populated(summary.stages), { linked: 1, unknown: 1, mismatch: 1, delivered: 2, retry: 1 });
  assert.deepEqual(populated(summary.identities), { unavailable: 3, mismatch: 1, missing: 1, matched: 1 });
  assert.deepEqual(populated(summary.problems), { linked: 1, unknown: 1, mismatch: 1, verify: 1, retry: 1 });
  assert.equal(summary.problem, 5);
  assert.equal(summary.done, 1);
  assert.doesNotMatch(line, new RegExp([secret, phone, live.apiKey, ...data.keys(), "orderId", "private"].join("|")));
  assert.equal((await f.db(TRACKING).whereNotNull("poll_at")).length, 0);
  assert.equal((await f.db(SHIPMENTS).whereNotNull("carrier")).length, 0);
});

test("preserves a manual paid cell and retries a failed header without replaying completion", async () => {
  const { order, ttn } = await tracked();
  strapi.orderReportClient = report.client;
  await poll([row(ttn, 4)]);
  report.setCell(sheet, "I2", "Повернення");
  telegram.fail("editMessageText", new Error("temporary"));
  next();
  assert.equal((await poll([row(ttn)])).done, 1);
  assert.equal(report.cell(sheet, "H2"), DONE);
  assert.equal(report.cell(sheet, "I2"), "Повернення");
  assert.equal(report.cell(sheet, "T2"), "Перевірити");
  assert.match((await postsOf(strapi, order.id))[0].header, /^📦/);
  const writes = report.writes();
  telegram.fail("editMessageText", null);
  next();
  await poll([]);
  assert.match((await postsOf(strapi, order.id))[0].header, /^✅/);
  assert.deepEqual(report.writes(), writes);
  assert.equal((await f.db(TRACKING).where({ order_id: order.id }).first()).pending_header, null);
});

test("a confirmed association never replaces carrier proof and is revoked on an explicit conflict", async () => {
  const { order, ttn } = await tracked();
  const verify = "verify 1 " + ttn;
  const missing = { PhoneRecipient: "", Phone: phone, PhoneSender: phone };
  await poll([row(ttn, 9, missing)]);
  assert.equal((await progress(order)).problem, "verify");
  assert.equal(await f.statusOf(order), PROCESSING);
  await confirm(order, verify);
  assert.equal(await f.statusOf(order), PROCESSING);
  await poll([row(ttn, 7, missing)]);
  assert.equal(await f.statusOf(order), SHIPPED);
  next();
  await poll([row(ttn, 9, { PhoneRecipient: "380500000001" })]);
  const stored = (await state(order)).shipments[0];
  assert.equal(stored.confirmedFor, null);
  assert.equal(stored.carrier.identity, "mismatch");
  assert.doesNotMatch(JSON.stringify(stored.carrier), new RegExp([ttn, phone, "380500000001"].join("|")));
  next();
  await poll([row(ttn, 9, missing)]);
  assert.equal((await progress(order)).problem, "mismatch");
  assert.equal((await command(order, verify)).outcome, "rejected");
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("a verified partner can complete on fresh evidence even after a temporary error", async () => {
  const { order, ttn } = await tracked();
  const missing = row(ttn, 9, { PhoneRecipient: null });
  await poll([missing]);
  await confirm(order, "verify 1 " + ttn);
  await poll([]);
  assert.equal(await f.statusOf(order), PROCESSING);
  next();
  await poll([missing]);
  assert.equal(await f.statusOf(order), DONE);
});

test("a linked transfer or failed attempt blocks both transitions until fresh direct proof arrives", async () => {
  const { order, ttn } = await tracked();
  for (const parcel of [
    row(ttn, 7, { Redelivery: 1 }), row(ttn, 10, { RedeliveryNum: number() }),
    row(ttn, 11, { LastCreatedOnTheBasisDocumentType: "MoneyTransfer" }),
    row(ttn, 9, { UndeliveryReasonsSubtypeDescription: "absent", PhoneRecipient: "" }),
    row(ttn, 106, { Status: "Одержано і створено ЄН зворотньої доставки", RecipientDateTime: "20.12.2026 12:00:00" }),
  ]) {
    assert.equal((await poll([parcel])).problem, 1);
    assert.deepEqual(await progress(order), { total: 1, registered: 1, accepted: 0, delivered: 0, problem: "linked" });
    assert.equal((await command(order, "verify 1 " + ttn)).outcome, "rejected");
    assert.equal(await f.statusOf(order), PROCESSING);
    next();
  }
  assert.equal((await poll([row(ttn, 7)])).shipped, 1);
  next();
  assert.equal((await poll([row(ttn, 10)])).done, 1);
});

test("fresh evidence can resolve corrected recipient fields without bypassing a previous conflict", async () => {
  const { order, ttn } = await tracked();
  await f.updateOrder(order, { address: "Львів", department: "Відділення №7" });
  const parcel = row(ttn, 9, { CityRecipient: "Київ", WarehouseRecipientNumber: "42" });
  const verify = "verify 1 " + ttn;
  await poll([parcel]);
  assert.equal((await progress(order)).problem, "mismatch");
  await f.updateOrder(order, { address: "м Київ" });
  next();
  await poll([row(ttn, 9, { PhoneRecipient: "" })]);
  assert.equal((await command(order, verify)).outcome, "rejected");
  next();
  await poll([parcel]);
  assert.equal((await progress(order)).problem, "mismatch");
  await f.updateOrder(order, { department: "Відділення №42" });
  next();
  await poll([]);
  next();
  assert.equal((await poll([parcel])).done, 1);
});

test("neither a linked document nor a masked phone clears a phone conflict after an edit", async () => {
  const { order, ttn } = await tracked();
  const corrected = "380500000001";
  await poll([row(ttn, 9, { PhoneRecipient: corrected })]);
  await f.updateOrder(order, { phoneNumber: corrected });
  for (const fields of [
    { PhoneRecipient: corrected, Redelivery: 1 }, { PhoneRecipient: corrected, DateCreated: null },
    { PhoneRecipient: "38050*****01" },
  ]) {
    next();
    await poll([row(ttn, 9, fields)]);
    assert.equal((await command(order, "verify 1 " + ttn)).outcome, "rejected");
    assert.equal(await f.statusOf(order), PROCESSING);
  }
  next();
  assert.equal((await poll([row(ttn, 9, { PhoneRecipient: corrected })])).done, 1);
});

test("an exact phone and compatible spelling require approval, but a different person revokes it", async () => {
  const { order, ttn } = await tracked();
  await f.updateOrder(order, { name: "Ivan", lastName: "Petrenko", address: "Киев" });
  const recipient = { RecipientFullName: "Петренко Іван", CityRecipient: "Київ" };
  const verify = "verify 1 " + ttn;
  await poll([row(ttn, 7, recipient)]);
  assert.equal((await progress(order)).problem, "verify");
  await confirm(order, verify);
  assert.equal((await poll([row(ttn, 7, recipient)])).shipped, 1);
  next();
  await poll([row(ttn, 9, { ...recipient, RecipientFullNameEW: "Петренко Петро" })]);
  assert.equal((await progress(order)).problem, "mismatch");
  assert.equal((await command(order, verify)).outcome, "rejected");
  assert.equal((await state(order)).shipments[0].confirmedFor, null);
  assert.equal(await f.statusOf(order), SHIPPED);
});

test("partial collection and unsupported acceptance cannot ship or pay, and a partial return stays blocked", async () => {
  const { order, ttn } = await tracked();
  strapi.orderReportClient = report.client;
  for (const parcel of [
    row(ttn, 7, { Status: "Відправник створив накладну, але ще не надав до відправки" }),
    row(ttn, 9, { Status: "Відправлення отримано частково" }),
    row(ttn, 106, { Status: "Часткове повернення товару", PartialReturnGoods: [{}] }), row(ttn, 9),
  ]) {
    assert.equal((await poll([parcel])).problem, 1);
    assert.equal(await f.statusOf(order), PROCESSING);
    next();
  }
  assert.equal((await progress(order)).problem, "return");
  assert.deepEqual(report.calls, []);
  assert.deepEqual(telegram.calls, []);
});

test("a region conflict needs fresh explicit evidence for the corrected region", async () => {
  const { order, ttn } = await tracked();
  await f.updateOrder(order, { address: "с. Іванівка, Київська обл.", department: "Відділення №1" });
  const parcel = row(ttn, 9, { CityRecipient: "Іванівка (Одеська обл.)", WarehouseRecipientNumber: "1" });
  await poll([parcel]);
  assert.equal((await progress(order)).problem, "mismatch");
  assert.equal((await command(order, "verify 1 " + ttn)).outcome, "rejected");
  await f.updateOrder(order, { address: "с. Іванівка, Одеська обл." });
  next();
  await poll([{ ...parcel, CityRecipient: "Іванівка" }]);
  assert.equal((await progress(order)).problem, "mismatch");
  next();
  assert.equal((await poll([parcel])).done, 1);
});

for (const approved of [false, true]) {
  test("masked names require " + (approved ? "manual approval" : "later exact evidence") + " before completion", async () => {
    const { order, ttn } = await tracked();
    await f.updateOrder(order, { name: "Іван", lastName: "Петренко" });
    for (const name of ["***", "Петренко І.", "П*******о І***", undefined]) {
      await poll([row(ttn, 9, { RecipientFullName: name })]);
      assert.equal((await progress(order)).problem, "verify");
      assert.equal(await f.statusOf(order), PROCESSING);
      next();
    }
    if (approved) await confirm(order, "verify 1 " + ttn);
    const name = approved ? "***" : "Петренко Іван";
    assert.equal((await poll([row(ttn, 9, { RecipientFullName: name })])).done, 1);
  });
}

test("a refusal, a return link and an old document stay blocked even if a later reply omits the conflict", async () => {
  const order = await makeOrder();
  const numbers = [number(), number(), number()];
  for (const [i, ttn] of numbers.entries()) await add(order, (i + 1) + "/3 " + ttn);
  await poll([
    row(numbers[0], 103), row(numbers[1], 9, { LightReturnNumber: number() }),
    row(numbers[2], 9, { DateCreated: "17-12-2026 11:00:00" }),
  ]);
  next();
  await poll(numbers.map((ttn) => row(ttn)));
  assert.deepEqual((await state(order)).shipments.map(({ carrier }) => carrier.stage), ["refused", "return", "old"]);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.deepEqual(telegram.calls, []);
});

test("removal in flight invalidates the set even when the last slot becomes untracked", async () => {
  const { order, ttn } = await tracked();
  const other = await makeOrder();
  const approval = await propose(order, "remove 1");
  const result = await poll([row(ttn)], async () => {
    await command(order, approval);
    await add(other, ttn);
  });
  assert.equal(result.stale, 1);
  assert.deepEqual(await progress(order), { total: 0, registered: 0, accepted: 0, delivered: 0, problem: null });
  assert.equal((await state(other)).shipments[0].carrier, null);
  assert.equal(await f.statusOf(order), PROCESSING);
  next();
  await poll([row(ttn)]);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal(await f.statusOf(other), DONE);
});

test("replacement, slot changes, and recipient edits during lookup all discard a pending receipt", async () => {
  const { order, ttn } = await tracked();
  const newer = number();
  assert.equal((await poll([row(ttn)], () => confirm(order, "replace 1/1 " + newer))).stale, 1);
  const [shipment] = (await state(order)).shipments;
  assert.equal(shipment.ttn, newer);
  assert.equal(shipment.carrier, null);
  assert.equal((await poll([row(newer)], () => confirm(order, "total 2"))).stale, 1);
  assert.equal((await state(order)).total, 2);
  await confirm(order, "total 1");
  assert.equal((await poll([row(newer)], () => f.updateOrder(order, { phoneNumber: "380500000001" }))).stale, 1);
  assert.equal((await state(order)).shipments[0].carrier, null);
  next();
  await poll([row(newer)]);
  assert.equal((await progress(order)).problem, "mismatch");
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("a forward status change discards the in-flight response but allows a fresh receipt", async () => {
  const { order, ttn } = await tracked();
  assert.equal((await poll([row(ttn)], () => f.updateOrder(order, { orderStatus: CONFIRMED }))).stale, 1);
  assert.equal((await state(order)).shipments[0].carrier, null);
  assert.equal((await progress(order)).problem, null);
  next();
  assert.equal((await poll([row(ttn)])).done, 1);
  assert.equal(await f.statusOf(order), DONE);
  await f.updateOrder(order, { orderStatus: PROCESSING });
  next();
  await poll([row(ttn)]);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await progress(order)).problem, "manual");
});

for (const sequence of [["📦"], ["👌"], ["👌", "📦"]]) {
  test("forward Telegram statuses preserve automatic collection after " + sequence.join(" "), async () => {
    const order = await makeOrder();
    const send = await threadFor(order);
    const ttn = number();
    assert.equal(await send("📦 " + ttn), "tracking");
    const result = await poll([row(ttn)], async () => {
      for (const emoji of sequence) assert.equal(await send(emoji), "changed");
    });
    assert.equal(result.stale, 1);
    assert.equal((await state(order)).shipments[0].carrier, null);
    assert.equal((await progress(order)).problem, null);
    next();
    assert.equal((await poll([row(ttn)])).done, 1);
  });
}

test("an unseen backstep or reopen pauses tracking even after a later forward command", async () => {
  const { order, ttn } = await tracked();
  const send = await threadFor(order);
  for (const emoji of ["👌", "🔄", "📦"]) assert.equal(await send(emoji), "changed");
  await poll([row(ttn)]);
  assert.equal((await progress(order)).problem, "manual");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await send("📦▶️", 502), "denied");
  const stale = await propose(order, "resume");
  assert.equal(await send("✅"), "changed");
  assert.equal(await send("📦 resume"), "rejected");
  assert.equal(await send("👌"), "changed");
  assert.equal(await send("📦"), "changed");
  assert.equal((await command(order, stale)).outcome, "rejected");
  next();
  await poll([row(ttn)]);
  assert.equal((await progress(order)).problem, "manual");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await send("📦▶️"), "pending");
  const approval = telegram.calls.filter(({ method }) => method === "sendMessage").at(-1).params.text;
  assert.equal(await send(approval.split("\n").at(-1)), "tracking");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await send("📦 resume"), "rejected");
  assert.equal((await poll([row(ttn)])).done, 1);
});

test("a missing status stamp cannot be repaired by an ordinary forward command or obscure a refusal", async () => {
  const { order, ttn } = await tracked();
  await f.db(TRACKING).where({ order_id: order.id }).update({ status_stamp: null });
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  await poll([row(ttn)]);
  assert.equal((await progress(order)).problem, "manual");
  next();
  await poll([row(ttn, 103)]);
  assert.equal((await progress(order)).problem, "refused");
  await confirm(order, "resume");
  await poll([row(ttn)]);
  assert.equal((await progress(order)).problem, "refused");
  assert.equal(await f.statusOf(order), CONFIRMED);
});

test("a cancellation and reopen in one lookup require resume even after recipient verification", async () => {
  const product = await f.catalog.coal();
  const order = await makeOrder(product);
  const stock = await f.stock(product);
  const ttn = number();
  await add(order, ttn);
  const send = await threadFor(order);
  const result = await poll([row(ttn)], async () => {
    for (const emoji of ["❌", "🔄", "👌"]) assert.equal(await send(emoji), "changed");
  });
  assert.equal(result.stale, 1);
  assert.equal((await state(order)).shipments[0].carrier, null);
  next();
  const missing = row(ttn, 9, { PhoneRecipient: "" });
  await poll([missing]);
  assert.equal((await progress(order)).problem, "verify");
  await confirm(order, "verify 1 " + ttn);
  await poll([missing]);
  assert.equal((await progress(order)).problem, "manual");
  assert.equal(await f.statusOf(order), CONFIRMED);
  const expired = await propose(order, "resume");
  next();
  assert.equal((await command(order, expired)).outcome, "rejected");
  const resume = await propose(order, "resume");
  assert.equal((await poll([missing], () => add(order, resume))).stale, 1);
  assert.equal(await f.statusOf(order), CONFIRMED);
  assert.equal((await poll([missing])).done, 1);
  assert.deepEqual(await f.stock(product), stock);
});

test("cancellation in flight keeps the stock released and never applies a late receipt", async () => {
  const product = await f.catalog.coal();
  const before = await f.stock(product);
  const order = await makeOrder(product);
  const ttn = number();
  await add(order, ttn);
  const result = await poll([row(ttn)], () => f.updateOrder(order, { orderStatus: CANCELLED }));
  assert.equal(result.stale, 1);
  next();
  let calls = 0;
  await poll([row(ttn)], () => { calls += 1; });
  assert.equal(calls, 0);
  assert.deepEqual(await f.stock(product), before);
  assert.equal(await f.statusOf(order), CANCELLED);
  assert.equal((await state(order)).shipments[0].carrier, null);
});

test("a shipment edit resets both claims and allows another sweep in the same window", async () => {
  const { order, ttn } = await tracked();
  await poll([row(ttn, 1)]);
  const replacement = number();
  await confirm(order, "replace 1/1 " + replacement);
  const claims = await f.db(TRACKING).where({ order_id: order.id }).first();
  assert.equal(claims.poll_at, null);
  assert.equal(claims.sweep_at, null);
  assert.equal((await poll([row(replacement)])).done, 1);
});

test("two workers in the same window make one lookup, and an expired worker cannot overwrite newer evidence", async () => {
  const { order, ttn } = await tracked();
  let calls = 0;
  const during = async () => {
    calls += 1;
    await poll([row(ttn, 7)], () => { calls += 1; });
    next();
    await poll([row(ttn, 102)], () => { calls += 1; });
  };
  assert.equal((await poll([row(ttn)], during)).stale, 1);
  assert.equal(calls, 2);
  assert.equal((await progress(order)).problem, "refused");
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("a timeout or transport failure cannot pay and the next sweep recovers", async () => {
  const { order, ttn } = await tracked();
  const failure = await syncTracking(strapi, { now, fetchImpl: async () => { throw new Error(ttn + phone + live.apiKey); } });
  assert.equal(failure.problem, 1);
  assert.doesNotMatch(JSON.stringify([failure, await progress(order)]), new RegExp([ttn, phone, live.apiKey].join("|")));
  next();
  assert.equal((await poll([row(ttn)], () => { time += 61000; })).stale, 1);
  assert.equal(await f.statusOf(order), PROCESSING);
  next();
  assert.equal((await poll([row(ttn)])).done, 1);
});

test("scheduler joins overlapping ticks, aborts the fetch at shutdown and restarts without accepting stale work", async () => {
  const { order, ttn } = await tracked();
  const started = Promise.withResolvers();
  let calls = 0;
  const fetchImpl = async (_, { signal }) => {
    calls += 1;
    started.resolve();
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    return reply([row(ttn)]);
  };
  const first = startTracking(strapi, { now, fetchImpl });
  await started.promise;
  assert.equal(first, startTracking(strapi, { now, fetchImpl }));
  assert.equal(first.tick(), first.tick());
  await stopTracking(strapi);
  assert.equal(calls, 1);
  assert.equal(first.tick(), undefined);
  assert.equal((await state(order)).shipments[0].carrier, null);
  next();
  const second = startTracking(strapi, { now, fetchImpl: async () => reply([row(ttn)]) });
  await second.tick();
  await stopTracking(strapi);
  assert.equal(await f.statusOf(order), DONE);
});

test("expired proposals lose their payload, fresh approvals and replay markers survive, even with polling off", async () => {
  const { order, ttn } = await tracked();
  const messageId = ++id;
  const text = "replace 1/1 " + number();
  const old = await propose(order, text, messageId);
  time += 600000;
  const current = await propose(order, "total 2");
  strapi.config.set("order-tracking", { mode: "off" });
  await startTracking(strapi, { now }).tick();
  await stopTracking(strapi);
  const event = await f.db(COMMANDS).where({ message_id: messageId }).first();
  assert.equal(event.proposal, null);
  assert.equal(event.token, null);
  assert.equal((await command(order, text, messageId)).outcome, "duplicate");
  assert.equal((await command(order, old)).outcome, "rejected");
  assert.equal((await command(order, current)).outcome, "tracking");
  assert.equal((await state(order)).shipments[0].ttn, ttn);
  assert.equal((await state(order)).total, 2);
  await expireProposals(f.db, time);
});

test("a failed stock reservation keeps a proven receipt and reports it only once across repeated polls", async () => {
  const product = await f.catalog.coal(1);
  const order = await makeOrder(product);
  const ttn = number();
  await add(order, ttn);
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  await settle();
  const key = recipientKey(await recipient(order));
  const reports = [];
  strapi.orderReportSinks = [{ name: "test", run: (_, id) => reports.push(id) }];
  const result = await syncTracking(strapi, { now, fetchImpl: async () => reply([row(ttn)]) });
  await settle();
  assert.equal(result.failed, 1);
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await state(order)).shipments[0].carrier, null);
  assert.equal((await state(order)).shipments[0].collectedFor, key);
  assert.equal((await f.db(TRACKING).where({ order_id: order.id }).first()).failed_for, key);
  assert.deepEqual(telegram.calls, []);
  assert.deepEqual(reports, [order.id]);
  assert.equal((await progress(order)).problem, "transition");
  const orders = await loadActiveOrders(strapi, time);
  const entry = orders.find(({ id }) => id === order.id);
  assert.match(buildActivePages(-1001000, [entry])[0]([]), /⚠️ Не вдалося змінити статус/);
  next();
  assert.equal((await syncTracking(strapi, { now, fetchImpl: async () => reply([row(ttn)]) })).failed, 1);
  assert.equal((await progress(order)).problem, "transition");
  await settle();
  assert.deepEqual(reports, [order.id]);
  await f.setStock(product, 1);
  next();
  assert.equal((await poll([row(ttn)])).done, 1);
  assert.equal(await f.isReserved(order), true);
  assert.equal((await progress(order)).problem, null);
  assert.ok((await f.stock(product)).every((stock) => stock === 0));
});

test("a receipt resolving a mismatch survives rollback, missing rows and indirect replies", async () => {
  const product = await f.catalog.coal(1);
  const order = await makeOrder(product);
  const ttn = number();
  await add(order, ttn);
  const corrected = "380500000001";
  const delivery = row(ttn, 9, { PhoneRecipient: corrected });
  await poll([delivery]);
  assert.equal((await progress(order)).problem, "mismatch");
  await f.updateOrder(order, { phoneNumber: corrected });
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  const key = recipientKey(await recipient(order));
  next();
  assert.equal((await syncTracking(strapi, { now, fetchImpl: async () => reply([delivery]) })).failed, 1);
  await settle();
  assert.equal((await state(order)).shipments[0].collectedFor, key);
  await f.setStock(product, 1);
  for (const rows of [[], [row(ttn, 106, { PhoneRecipient: corrected })]]) {
    next();
    await poll(rows);
    assert.equal((await state(order)).shipments[0].collectedFor, key);
    assert.equal(await f.statusOf(order), PROCESSING);
  }
  next();
  assert.equal((await poll([delivery])).done, 1);
  assert.equal(await f.statusOf(order), DONE);
});

test("a rolled-back transition warning cannot follow changed recipients, slots or status", async () => {
  const product = await f.catalog.coal(1);
  const order = await makeOrder(product);
  const ttn = number();
  await add(order, ttn);
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  const fail = async (number) => {
    const result = await syncTracking(strapi, { now, fetchImpl: async () => reply([row(number)]) });
    assert.equal(result.failed, 1);
    assert.equal((await progress(order)).problem, "transition");
    next();
  };
  await fail(ttn);
  await f.orders().where({ id: order.id }).update({ name: "Other" });
  assert.equal((await progress(order)).problem, null);
  await fail(ttn);
  const replacement = number();
  await confirm(order, "replace 1/1 " + replacement);
  assert.equal((await progress(order)).problem, null);
  await fail(replacement);
  await poll([row(replacement, 1)]);
  assert.equal((await progress(order)).problem, null);
  next();
  await fail(replacement);
  await f.setStock(product, 1);
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  assert.equal((await progress(order)).problem, null);
});

test("a replacement queued behind a failing transition wins before the retry marker", {
  skip: dialect !== "postgres" && "requires concurrent row locks",
}, async () => {
  const product = await f.catalog.coal(1);
  const order = await makeOrder(product);
  const ttn = number();
  const replacement = number();
  await add(order, ttn);
  const approval = await propose(order, "replace 1/1 " + replacement);
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  const waitForBlocked = async (count) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const { rows } = await f.db.raw(
        "select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"
      );
      if (rows.length >= count) return;
      await delay(5);
    }
    assert.fail("expected blocked transactions: " + count);
  };
  const blocker = await f.db.transaction();
  let attempt, change;
  try {
    await blocker(strapi.db.metadata.get("api::product.product").tableName)
      .where({ document_id: product.documentId }).forUpdate().select("id");
    attempt = syncTracking(strapi, { now, fetchImpl: async () => reply([row(ttn)]) });
    await waitForBlocked(1);
    change = command(order, approval);
    await waitForBlocked(2);
  } finally {
    await blocker.rollback();
    await Promise.all([attempt, change]);
  }
  assert.equal((await attempt).failed, 1);
  assert.equal((await change).outcome, "tracking");
  const [shipment] = (await state(order)).shipments;
  assert.equal(shipment.ttn, replacement);
  assert.equal(shipment.collectedFor, null);
  assert.equal((await progress(order)).problem, null);
  assert.equal((await f.db(TRACKING).where({ order_id: order.id }).first()).failed_for, null);
});

test("a failed report is recoverable by the existing reconciliation even after the order leaves the active list", async () => {
  const { order, ttn } = await tracked();
  strapi.orderReportClient = report.client;
  report.failNext("sheetGrids");
  assert.equal((await poll([row(ttn)])).done, 1);
  assert.equal(report.findRow(sheet, "B", order.id), 0);
  const result = await reconcileOrders(strapi, { pauseMs: 0 });
  assert.equal(result.failed, 0);
  const index = report.findRow(sheet, "B", order.id);
  assert.equal(report.cell(sheet, "I" + index), "Так");
  assert.equal(report.cell(sheet, "H" + index), DONE);
});

test("stale missing identity and an incomplete delivery never authorize manual verification", async () => {
  const { order, ttn } = await tracked();
  const verify = "verify 1 " + ttn;
  await poll([row(ttn, 9, { PhoneRecipient: "", RecipientDateTime: "" })]);
  assert.equal((await command(order, verify)).outcome, "rejected");
  next();
  await poll([row(ttn, 9, { PhoneRecipient: "" })]);
  time += 2 * POLL_MS - 500;
  const approval = await propose(order, verify);
  time += 1000;
  assert.equal((await command(order, approval)).outcome, "rejected");
  assert.equal((await command(order, verify)).outcome, "rejected");
  assert.equal((await state(order)).shipments[0].confirmedFor, null);
});

const notifying = async (order, ttn) => {
  strapi.config.set("order-tracking", { ...live, webhookSecret: "s".repeat(32) });
  strapi.config.set("order-telegram", { channelId: "-1001000", publicUrl: "https://shop.example" });
  await f.db(PUSH).insert({ ttn, subscription_id: "sub", code: "9" });
  await f.db(TRACKING).where({ order_id: order.id }).update({ settled_at: time });
};

test("evidence of a parcel that sends notifications stays current for two days", async () => {
  const { order, ttn } = await tracked();
  await poll([row(ttn, 9, { PhoneRecipient: "" })]);
  time += 2 * POLL_MS + 1;
  assert.equal((await progress(order)).problem, "stale");
  await notifying(order, ttn);
  assert.equal((await progress(order)).problem, "verify");
  const [first] = await f.db(SHIPMENTS).where({ order_id: order.id });
  await f.db(SHIPMENTS).insert({ ...first, slot: 2, ttn: number() });
  await f.db(TRACKING).update({ total: 2 });
  assert.equal((await progress(order)).problem, "stale");
  await f.db(SHIPMENTS).where({ slot: 2 }).delete();
  await f.db(TRACKING).update({ total: 1, settled_at: null });
  assert.equal((await progress(order)).problem, "stale");
  await f.db(TRACKING).update({ settled_at: time });
  time += 2 * SWEEP_MS - 2 * POLL_MS;
  assert.equal((await progress(order)).problem, "stale");
});

test("a recipient confirmation asks the carrier first, so a daily-swept parcel can still be verified", async () => {
  const { order, ttn } = await tracked();
  const missing = row(ttn, 9, { PhoneRecipient: "" });
  await poll([missing]);
  await notifying(order, ttn);
  time += 3 * 60 * 60_000;
  let requests = 0;
  let interrupted = false;
  const scheduler = startTracking(strapi, {
    now,
    fetchImpl: async (url) => {
      if (url.startsWith("https://api.novapost.com/")) return new Response(null, { status: 503 });
      requests += 1;
      if (interrupted) await f.orders().where({ id: order.id }).update({ updated_at: new Date(time) });
      return reply([missing]);
    },
  });
  await scheduler.tick();
  assert.equal(requests, 0);
  const send = await threadFor(order);
  assert.equal(await send(`📦🔍 1 ${ttn}`), "pending");
  assert.equal(requests, 1);
  const approval = telegram.calls.at(-1).params.text.split("\n").at(-1);
  interrupted = true;
  assert.equal(await send(`📦🔍 1 ${ttn}`), "rejected");
  assert.equal(requests, 2);
  await stopTracking(strapi);
  assert.equal(await send(`📦 verify 1 ${ttn}`), "rejected");
  assert.equal(await send(approval), "tracking");
  assert.equal(requests, 2);
  assert.equal((await state(order)).shipments[0].confirmedFor, recipientKey(await recipient(order)));
});

test("a malformed slot set cannot produce a payment even with the right number of receipts", async () => {
  const order = await makeOrder();
  const a = number(), b = number();
  await add(order, "1/2 " + a);
  await add(order, "2/2 " + b);
  await f.db(SHIPMENTS).where({ order_id: order.id, slot: 2 }).update({ slot: 3 });
  await poll([row(a), row(b)]);
  assert.equal((await progress(order)).problem, "slots");
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("simultaneous workers cannot double-claim a status change", async () => {
  const { order, ttn } = await tracked();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return reply([row(ttn)]);
  };
  const results = await Promise.all([syncTracking(strapi, { now, fetchImpl }), syncTracking(strapi, { now, fetchImpl })]);
  await settle();
  assert.equal(calls, 1);
  assert.equal(results[0].done + results[1].done, 1);
  assert.equal(results[0].failed + results[1].failed, 0);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal(telegram.calls.length, 1);
});

test("removing and re-adding the same number still invalidates the original lookup", async () => {
  const { order, ttn } = await tracked();
  const result = await poll([row(ttn)], async () => {
    await confirm(order, "remove 1");
    await add(order, ttn);
  });
  assert.equal(result.stale, 1);
  assert.equal((await state(order)).shipments[0].carrier, null);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("old pending headers and a new tracking failure recover while carrier polling is off", async (t) => {
  const { order: legacy } = await tracked();
  await f.orders().where({ id: legacy.id }).update({ status: DONE });
  const { order, ttn } = await tracked();
  const errors = [];
  const log = strapi.log.error;
  strapi.log.error = (...args) => errors.push(args);
  t.after(() => { strapi.log.error = log; });
  telegram.fail("editMessageText", new Error(ttn));
  assert.equal((await poll([row(ttn)])).done, 1);
  assert.ok(!JSON.stringify(errors).includes(ttn));
  strapi.config.set("order-tracking", { mode: "off" });
  const { recordOrderRefresh } = require("../src/order-telegram/header");
  await f.db.transaction((trx) => recordOrderRefresh(strapi, trx, legacy.id));
  await f.db("order_refreshes").where({ order_id: legacy.id }).update({ expires_at: 0 });
  await f.db(TRACKING).where({ order_id: legacy.id }).update({ pending_header: "before-upgrade" });
  telegram.fail("editMessageText", null);
  await f.db("order_refreshes").update({ ready_at: 0 });
  const { recoverOrderRefreshes } = require("../src/order-telegram/refresh-worker");
  await recoverOrderRefreshes(strapi);
  for (const id of [order.id, legacy.id]) {
    assert.ok((await postsOf(strapi, id))[0].header.includes(DONE));
    assert.equal((await f.db(TRACKING).where({ order_id: id }).first()).pending_header, null);
    assert.equal(await f.db("order_refreshes").where({ order_id: id }).first(), undefined);
  }
});

test("new and adopted tracking repairs survive an outage past eight attempts", async (t) => {
  const { recoverOrderRefreshes } = require("../src/order-telegram/refresh-worker");
  const { order, ttn } = await tracked();
  const { order: legacy } = await tracked();
  const ids = [order.id, legacy.id];
  const pending = () => f.db("order_refreshes").whereIn("order_id", ids);
  await f.orders().where({ id: legacy.id }).update({ status: DONE });
  const started = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: started });
  t.mock.method(strapi.log, "error", () => {});
  telegram.fail("editMessageText", new Error("connection reset"));
  assert.equal((await poll([row(ttn)])).done, 1);
  strapi.config.set("order-tracking", { mode: "off" });
  await f.db(TRACKING).where({ order_id: legacy.id }).update({ pending_header: "before-upgrade" });
  for (let i = 0; i < 9; i++) {
    await recoverOrderRefreshes(strapi);
    t.mock.timers.tick(15 * 60_000);
  }
  const rows = await pending();
  assert.equal(rows.length, 2);
  for (const job of rows) {
    assert.ok(job.attempts >= 9);
    assert.equal(Number(job.expires_at), started + 24 * 60 * 60_000);
  }
  telegram.fail("editMessageText", null);
  telegram.calls.length = 0;
  await recoverOrderRefreshes(strapi);
  for (const id of ids) {
    const [post] = await postsOf(strapi, id);
    assert.ok(post.header.includes(DONE));
    const edits = telegram.calls.filter(({ method, params }) => method === "editMessageText" && params.message_id === post.channelMessageId);
    assert.deepEqual(edits.map(({ params }) => params.text), [post.text]);
  }
  assert.deepEqual(await pending(), []);
});

test("a rejected tracking commit does not announce a delivery", { skip: dialect !== "postgres" }, async () => {
  const { order, ttn } = await tracked();
  await f.db.raw(`create function reject_tracking() returns trigger language plpgsql as
    $$ begin raise exception 'tracking commit rejected'; end $$`);
  await f.db.raw(`create constraint trigger reject_tracking after insert on order_refreshes
    deferrable initially deferred for each row execute function reject_tracking()`);
  try {
    const result = await syncTracking(strapi, { now, fetchImpl: async () => reply([row(ttn)]) });
    await settle();
    assert.equal(result.failed, 1);
    assert.equal(result.done, 0);
    assert.equal(await f.statusOf(order), PROCESSING);
    assert.equal((await f.db(TRACKING).where({ order_id: order.id }).first()).pending_header, null);
    assert.equal(await f.db("order_refreshes").where({ order_id: order.id }).first(), undefined);
    assert.deepEqual(telegram.calls.filter(({ method }) => method === "editMessageText"), []);
  } finally {
    await f.db.raw("drop trigger reject_tracking on order_refreshes");
    await f.db.raw("drop function reject_tracking()");
  }
});

test("code 4 ships a direct parcel in a transit village without crediting collection", async () => {
  const { order, ttn } = await tracked();
  await f.updateOrder(order, { address: "Київ", department: "Поштомат №12345" });
  await settle();
  const destination = { CityRecipient: "Київ", WarehouseRecipientNumber: "12345", WarehouseRecipient: "Поштомат №12345" };
  await poll([row(ttn, 1, { ...destination, Status: "Відправлення отримано" })]);
  assert.equal(await f.statusOf(order), PROCESSING);
  next();
  await poll([row(ttn, 4, { ...destination, Status: "Відправлення у с. Зелене" })]);
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.deepEqual(await progress(order), { total: 1, registered: 1, accepted: 1, delivered: 0, problem: null });
  assert.equal((await state(order)).shipments[0].collectedFor, null);
  assert.ok(!(await f.orderRow(order)).paid);
  for (const [code, fields, accepted] of [
    [4, { Status: "Нова пошта прийняла відправлення" }, 1],
    [4, { Status: "Payment accepted" }, 1],
    [4, { Status: "Відправлення отримано" }, 1],
    [10, { Status: "Грошовий переказ відправлено.", RecipientDateTime: "" }, 0],
    [11, { Status: "Грошовий переказ видано одержувачу.", OwnerDocumentType: "MoneyTransfer" }, 0],
  ]) {
    next();
    await poll([row(ttn, code, { ...destination, ...fields })]);
    assert.equal((await progress(order)).accepted, accepted);
    assert.equal(await f.statusOf(order), SHIPPED);
    assert.equal((await state(order)).shipments[0].collectedFor, null);
    assert.ok(!(await f.orderRow(order)).paid);
  }
  next();
  await poll([row(ttn, 9, { ...destination, Status: "Посилку отримано" })]);
  assert.equal(await f.statusOf(order), DONE);
});

test("other recipient, two parcels use that phone, name and evidence across sync and progress", async () => {
  const { order, first, second } = await splitOrder();
  const who = { name: "Alex", lastName: "Reed", phone: "+380 67 333 22 11" };
  await f.orders().where({ id: order.id }).update({ other_recipient: JSON.stringify(who) });
  const observed = [];
  const rows = (code) => [first, second].map((n, i) =>
    row(n, i ? code : 9, { ...direct, PhoneRecipient: "380673332211", RecipientFullName: "Reed Alex" }));
  await poll(rows(5), (_, { body }) => observed.push(...JSON.parse(body).methodProperties.Documents));
  assert.deepEqual(observed.map((doc) => doc.Phone), ["380673332211", "380673332211"]);
  assert.equal((await progress(order)).delivered, 1);
  assert.equal(await f.statusOf(order), SHIPPED);
  await f.orders().where({ id: order.id }).update({ phone_number: "380670000001" });
  assert.equal((await progress(order)).delivered, 1);
  await f.orders().where({ id: order.id }).update({ other_recipient: null });
  assert.equal((await progress(order)).delivered, 0);
  await f.orders().where({ id: order.id }).update({ other_recipient: JSON.stringify(who) });
  next();
  await poll(rows(9));
  assert.equal(await f.statusOf(order), DONE);
});

test("legacy recipient key remains identical without a distinct recipient", async () => {
  const { createHash } = await import("node:crypto");
  const buyer = { name: "Buyer", lastName: null, phoneNumber: phone, address: "City", department: "Branch 1" };
  const before = createHash("sha256").update(JSON.stringify(["Buyer", null, phone, "City", "Branch 1", null, null, null, null])).digest("hex");
  assert.equal(recipientKey(buyer), before);
  assert.equal(recipientKey({ ...buyer, otherRecipient: null }), before);
  assert.notEqual(recipientKey({ ...buyer, otherRecipient: { name: "Ben", phone } }), before);
});
