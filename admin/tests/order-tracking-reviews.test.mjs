import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DONE, ORDER_UID, PROCESSING, SHIPPED, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";

const require = createRequire(import.meta.url);
const { ORDER_SHIPMENT_REVIEW_UID } = require("../src/order-telegram/content-types");
const { buildActivePages, loadActiveOrders } = require("../src/order-telegram/active-pages");
const { recordThread, registerOrderPosts, linesMatchPost } = require("../src/order-telegram/posts");
const { queuedOrderReports } = require("../src/order-report/events");
const { parseTracking } = require("../src/order-tracking/commands");
const { applyTracking } = require("../src/order-tracking/operations");
const { readTracking, recipientKey, SHIPMENTS, TRACKING } = require("../src/order-tracking/store");
const { claimReview, dueReviews, finishReview, readReviews, reviewWarning, saveReview } = require("../src/order-tracking/reviews");
const { decideReview } = require("../src/order-tracking/decisions");
const { collectedPositions } = require("../src/order-tracking/collected");
const { syncOrder, syncTracking } = require("../src/order-tracking/sync");
const { startTracking, stopTracking } = require("../src/order-tracking/scheduler");

const live = { mode: "live", apiKey: "test-only", verified: true };
const chat = { channelId: -100101, groupId: -100102 };
const phone = "380500000000";
const at = Date.parse("2026-12-20T12:00:00Z");
const placed = new Date("2026-12-18T09:00:00Z");
let sequence = 500;
const number = () => String(99000000000000 + ++sequence);
let app, strapi, f;
const settle = async () => {
  await strapi.db.settleTransactionHooks();
  const deadline = Date.now() + 5000;
  while (queuedOrderReports(strapi).length) {
    if (Date.now() > deadline) assert.fail("order report did not settle");
    await delay(5);
  }
};
before(async () => {
  app = await startStrapi({ name: "tracking_reviews" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
beforeEach(async () => {
  strapi.config.set("order-tracking", { ...live });
  strapi.config.set("order-telegram", { ...chat });
  await f.db(TRACKING).delete();
  await f.db(SHIPMENTS).delete();
  await reviewTable().delete();
});
afterEach(async () => {
  await stopTracking(strapi);
  await settle();
  delete strapi.orderReportClient;
  delete strapi.orderTrackingPushRunner;
});
after(() => app?.stop());

const reviewTable = () => f.db(strapi.db.metadata.get(ORDER_SHIPMENT_REVIEW_UID).tableName);
const current = (order) => strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
const state = (order) => readTracking(f.db, order.id);
const read = async (order, slot = 1) => (await readReviews(strapi, f.db, [order.id])).get(order.id)?.get(slot);
const warning = (order) => reviewWarning(strapi, f.db, order.id);
const collected = async (order) => (await collectedPositions(strapi, f.db, await current(order))).positions;
const posted = async (order) => {
  const channelMessageId = ++sequence;
  const threadId = ++sequence;
  const text = (await f.storedItems(order)).map((item, i) => [
    `${i + 1}️⃣ <b>Назва:</b> ${item.name}`,
    `<b>Кількість:</b> ${item.quantity}`,
    "<b>Ціна:</b> 100 грн", "<b>Знижка:</b> 0%",
  ].join("\n")).join("\n");
  await registerOrderPosts(strapi, order.id, [{ messageId: channelMessageId, text: "order\n" + text }]);
  await recordThread(strapi, { channelMessageId, threadMessageId: threadId });
  return { ...order, channelMessageId, threadId };
};
const makeOrder = async () => posted(await f.insertOrder({
  status: PROCESSING, name: "Client", phone_number: phone, created_at: placed,
  address: "Київ", department: "Відділення №1", delivery_type: "warehouse",
  order: [1, 2, 3].map((n) => ({ name: "Line " + n, quantity: 1, price: 100 })),
}));
const command = (order, input, messageId = ++sequence) => applyTracking(strapi, order.id, parseTracking(input), {
  ...chat, threadId: order.threadId, messageId, actor: "user:500", admin: true, now: () => new Date(at),
  matchesPost: (value) => linesMatchPost(strapi, value), mismatch: "changed",
});
const add = async (order, input, id) => assert.equal((await command(order, input, id)).outcome, "tracking", input);
const propose = async (order, input, id) => {
  const result = await command(order, input, id);
  assert.equal(result.outcome, "pending", input);
  return result.text.match(/\n📦(👍 \d{15})$/u)[1];
};
const confirm = async (order, input, id) => add(order, await propose(order, input, id));
const row = (Number, branch = "5", fields = {}) => ({
  Number, StatusCode: "9", OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
  PhoneRecipient: phone, DateCreated: "18-12-2026 13:00:00", RecipientDateTime: "20.12.2026 12:00:00",
  CityRecipient: "Київ", WarehouseRecipientNumber: branch, WarehouseRecipient: "Відділення №" + branch, ...fields,
});
const response = (data) => Response.json({ success: true, data, errors: [], warnings: [] });
const poll = async (order, rows, during) => {
  const { outcome } = await syncOrder(strapi, order.id, { now: () => at, fetchImpl: async () => {
    await during?.();
    return response(rows);
  } });
  return outcome;
};
const due = (now = at) => dueReviews(strapi, { now });
const claim = (id, now = at) => claimReview(strapi, id, now);
const finish = (job, result = {}) => finishReview(strapi, job, { now: at, ...result });
const prompt = async (order, slot = 1) => {
  const entry = await read(order, slot);
  assert.equal(entry?.evidence?.phase, "pending");
  const job = await claim(entry.id);
  assert.equal(job?.kind, "prompt");
  const messageId = ++sequence;
  assert.equal(await finish(job, { messageId }), true);
  const buttons = await claim(entry.id);
  assert.equal(buttons?.kind, "buttons");
  assert.equal(buttons.messageId, messageId);
  assert.equal(await finish(buttons), true);
  return { ...chat, threadId: order.threadId, messageId, token: buttons.token, actorId: 501, action: "yes", now: at };
};
const decide = (args, extra) => decideReview(strapi, { ...args, ...extra });
const pending = async () => {
  const order = await makeOrder();
  const ttn = number();
  const commentId = ++sequence;
  await add(order, ttn + ": 1", commentId);
  assert.equal(await poll(order, [row(ttn)]), "problem");
  return { order, ttn, commentId };
};

test("the private collection and pending delivery survive a real tracking poll", async () => {
  const { order, ttn, commentId } = await pending();
  assert.ok(strapi.contentType(ORDER_SHIPMENT_REVIEW_UID));
  assert.equal(strapi.plugin("graphql").service("extension").shadowCRUD(ORDER_SHIPMENT_REVIEW_UID).isDisabled(), true);
  const entry = await read(order);
  assert.equal(entry.origin.commentId, commentId);
  assert.equal(entry.origin.threadId, order.threadId);
  assert.equal(entry.evidence.destination.branch, "5");
  assert.equal(entry.evidence.recipientKey, recipientKey(await current(order)));
  assert.match(entry.token, /^[a-f0-9]{32}$/);
  assert.deepEqual(await due(), [entry.id]);
  assert.doesNotMatch(JSON.stringify(await reviewTable()), new RegExp([ttn, phone, "Client"].join("|")));
  assert.equal(await warning(order), "address");
  assert.equal(await poll(order, [row(ttn)]), "problem");
  assert.deepEqual(await read(order), entry);
});

test("a verified scoped vote wins once, fences a poll and needs fresh exact evidence", async () => {
  const { order, ttn } = await pending();
  const args = await prompt(order);
  const oldProposal = await propose(order, "remove 1");
  for (const extra of [
    { groupId: -999 }, { channelId: -998 }, { threadId: 1 }, { token: "bad" },
    { messageId: 100 }, { action: "approve" }, { actorId: 0 },
  ]) assert.equal((await decide(args, extra)).outcome, "stale");
  strapi.config.set("order-telegram.groupId", -999);
  assert.equal((await decide(args)).outcome, "stale");
  strapi.config.set("order-telegram.groupId", chat.groupId);
  let results;
  const hidden = row(ttn, "5", { PhoneRecipient: "" });
  assert.equal(await poll(order, [hidden], async () => {
    results = await Promise.all([decide(args), decide(args, { actorId: 502 })]);
  }), "stale");
  assert.deepEqual(results.map((result) => result.outcome).sort(), ["approved", "stale"]);
  const saved = await read(order);
  assert.equal(saved.evidence.phase, "approved");
  assert.equal(saved.decision.at, at);
  assert.ok([501, 502].includes(saved.decision.actorId));
  assert.equal(saved.delivery, "approved");
  assert.equal(saved.token, null);
  assert.equal((await decide(args, { action: "no" })).outcome, "stale");
  assert.equal((await command(order, oldProposal)).outcome, "rejected");
  assert.equal(await f.statusOf(order), PROCESSING);
  assert.equal((await current(order)).department, "Відділення №1");
  const [shipment] = (await state(order)).shipments;
  assert.equal(shipment.collectedFor, null);
  assert.equal(shipment.confirmedFor, null);
  assert.equal(shipment.carrier.destinationApproved, undefined);
  assert.equal(await poll(order, []), "problem");
  assert.equal(await poll(order, [hidden]), "done");
  assert.deepEqual(await collected(order), [1]);
  assert.equal(await f.statusOf(order), DONE);
  assert.equal((await claim(saved.id)).kind, "approved");
});

test("rejecting one of two waybills preserves the other receipt and the missing slot", async () => {
  const order = await makeOrder();
  const a = number(), b = number(), c = number();
  await add(order, "1/2 " + a + ": 1");
  await add(order, "2/2 " + b + ": 2");
  assert.equal(await poll(order, [row(a, "1"), row(b)]), "problem");
  const args = await prompt(order, 2);
  assert.deepEqual(await decide(args, { action: "no" }), { outcome: "rejected", orderId: order.id });
  const saved = await state(order);
  assert.equal(saved.total, 2);
  assert.deepEqual(saved.shipments.map((s) => s.slot), [1]);
  assert.deepEqual(await collected(order), [1]);
  assert.equal(await warning(order), "replacement");
  assert.equal((await command(order, "2/2 " + b)).outcome, "rejected");
  assert.equal((await command(order, "1/2 " + a + ": 1,2")).outcome, "rejected");
  assert.equal((await command(order, "2/2 " + c + ": 1")).outcome, "rejected");
  assert.equal(await poll(order, [row(a, "1")]), "problem");
  const other = await makeOrder();
  await add(other, b);
  await add(order, "2/2 " + c);
  assert.deepEqual((await state(order)).shipments[1].positions, [2]);
  assert.deepEqual(await collected(order), [1]);
  assert.equal(await warning(order), null);
  const [edit] = await due();
  assert.equal((await claim(edit)).kind, "rejected");
  assert.equal(await poll(order, [row(a, "1"), row(c, "1")]), "done");
});

test("the last rejection leaves zero of one, skips lookups and allows explicit confirmed reset", async () => {
  const { order, ttn } = await pending();
  const args = await prompt(order);
  assert.equal((await decide(args, { action: "no" })).outcome, "rejected");
  assert.equal((await state(order)).total, 1);
  assert.deepEqual((await state(order)).shipments, []);
  let calls = 0;
  assert.equal((await syncOrder(strapi, order.id, { now: () => at, fetchImpl: () => calls++ })).outcome, "skipped");
  assert.equal(calls, 0);
  const active = (await loadActiveOrders(strapi, at)).find(({ id }) => id === order.id);
  assert.equal(active.registered, 0);
  assert.match(buildActivePages(chat.channelId, [active])[0]([]), /Потрібна нова ТТН.*0\/1/);
  assert.equal((await command(order, ttn)).outcome, "rejected");
  await confirm(order, "remove 1");
  assert.equal((await state(order)).total, 0);
  await add(order, ttn);
  await poll(order, [row(ttn)]);
  assert.notEqual((await read(order)).token, args.token);
  assert.equal((await decide(args)).outcome, "stale");
});

test("two problems in three slots retain independent cash, prompts and reserved positions", async () => {
  const products = [];
  for (let i = 1; i <= 3; i++) products.push(await f.createProduct({ name: "Parcel " + i, stock: 4 }));
  await f.products().whereIn("od_id", products.map((item) => item.odId)).update({ purchase_price: 60 });
  const order = await posted(await f.createOrder(products.map(({ compositeId }) => ({ compositeId, quantity: 1 })), {
    phoneNumber: phone, address: "Київ", department: "Відділення №1",
  }));
  await f.orders().where({ id: order.id }).update({ created_at: placed });
  const [a, b, c] = [number(), number(), number()];
  await add(order, "1/3 " + a + ": 1");
  await add(order, "2/3 " + b + ": 2");
  await add(order, "3/3 " + c + ": 3");
  await settle();
  const sheet = createFakeSheet();
  strapi.orderReportClient = sheet.client;
  await poll(order, [row(a, "1"), row(b), row(c)]);
  const waiting = await prompt(order, 3);
  await decide(await prompt(order, 2), { action: "no" });
  await settle();
  assert.equal(sheet.cell("Доходи", "I2"), "Частково");
  assert.equal(sheet.cell("Доходи", "W2"), 40);
  const active = (await loadActiveOrders(strapi, at)).find(({ id }) => id === order.id);
  assert.equal(active.registered, 2);
  assert.equal(active.delivered, 1);
  assert.match(buildActivePages(chat.channelId, [active])[0]([]), /адресу.*3.*Потрібна нова ТТН.*2.*2\/3/);
  assert.equal((await read(order, 3)).token, waiting.token);
  await add(order, "2/3 " + number());
  assert.deepEqual((await state(order)).shipments.map((item) => item.positions), [[1], [2], [3]]);
  assert.equal((await decide(waiting)).outcome, "approved");
  assert.deepEqual(await collected(order), [1]);
});

test("the pinned list keeps a separate incomplete mismatch beside a pending address", async () => {
  const order = await makeOrder();
  const a = number(), b = number(), c = number();
  await add(order, "1/3 " + a + ": 1");
  await add(order, "2/3 " + b + ": 2");
  await add(order, "3/3 " + c + ": 3");
  const incomplete = row(c, "", { CityRecipient: "Одеса", WarehouseRecipient: "" });
  assert.equal(await poll(order, [row(a, "1"), row(b), incomplete]), "problem");
  assert.equal((await read(order, 2)).evidence.phase, "pending");
  const partial = await read(order, 3);
  assert.equal(partial.evidence.phase, "mismatch");
  assert.equal(partial.delivery, "notice");
  assert.equal(partial.token, null);
  assert.deepEqual(await collected(order), [1]);
  const active = (await loadActiveOrders(strapi, at)).find(({ id }) => id === order.id);
  assert.equal(active.problem, "mismatch");
  assert.equal(active.registered, 3);
  assert.equal(active.delivered, 1);
  const text = buildActivePages(chat.channelId, [active])[0]([]);
  assert.match(text, /Звірити адресу · посилка 2/);
  assert.match(text, /Розбіжність у даних доставки · посилка 3/);
  assert.doesNotMatch(text, /Дані одержувача|Київ|Одеса|Client/);
  for (const value of [a, b, c, phone]) assert.ok(!text.includes(value));
  assert.deepEqual(active.mismatchSlots, [3]);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("confirmed replacement remembers the proposal discussion and rejects superseded buttons", async () => {
  const { order, ttn } = await pending();
  const old = await prompt(order);
  const proposed = ++sequence;
  const other = number();
  await confirm(order, "🔁 1/1 " + other, proposed);
  assert.equal((await decide(old)).outcome, "stale");
  await poll(order, [row(other)]);
  const next = await read(order);
  assert.equal(next.origin.commentId, proposed);
  assert.equal(next.origin.threadId, order.threadId);
  assert.notEqual(next.token, old.token);
  const edits = await due();
  assert.equal(edits.length, 2);
  const edit = await claim(edits.find((id) => id !== next.id));
  assert.equal(edit.messageId, old.messageId);
  assert.equal(edit.kind, "retired");
  await confirm(order, "remove 1");
  await add(order, ttn);
  await poll(order, [row(ttn)]);
  assert.equal((await decide(old)).outcome, "stale");
  assert.notEqual((await read(order)).token, old.token);
});

test("recipient edits and restoration invalidate votes even between polls, while a no-op and shipping do not", async () => {
  const { order, ttn } = await pending();
  const args = await prompt(order);
  const saved = await current(order);
  await f.updateOrder(order, { name: saved.name, phoneNumber: phone, address: saved.address, department: saved.department });
  await f.updateOrder(order, { orderStatus: SHIPPED });
  assert.equal((await read(order)).token, args.token);
  assert.equal(await poll(order, [row(ttn)], async () => {
    await f.updateOrder(order, { phoneNumber: "380500000002" });
    await f.updateOrder(order, { phoneNumber: phone });
  }), "stale");
  assert.equal((await decide(args)).outcome, "stale");
  await poll(order, [row(ttn)]);
  const next = await prompt(order);
  assert.notEqual(next.token, args.token);
  await f.updateOrder(order, { department: "Відділення №9" });
  assert.equal((await decide(next)).outcome, "stale");
  await poll(order, [row(ttn)]);
  const third = await prompt(order);
  await f.updateOrder(order, { orderStatus: DONE });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.equal((await decide(third)).outcome, "stale");
  await poll(order, [row(ttn)]);
  assert.notEqual((await read(order)).token, third.token);
});

test("an approved redirect waits for direct proof and a new point or identity conflict supersedes it", async () => {
  const order = await makeOrder();
  const ttn = number();
  await add(order, "1/2 " + ttn + ": 1");
  const redirect = { StatusCode: "104", Status: "Переадресовано", RecipientDateTime: "", PhoneRecipient: "" };
  await poll(order, [row(ttn, "1", redirect)]);
  const notice = await read(order);
  assert.equal(notice.evidence.phase, "redirected");
  assert.equal(notice.token, null);
  await poll(order, [row(ttn, "5", redirect)]);
  const args = await prompt(order);
  await decide(args);
  await poll(order, [row(ttn, "5", redirect)]);
  assert.equal((await read(order)).evidence.phase, "approved");
  assert.deepEqual(await collected(order), []);
  await poll(order, [row(ttn, "5", { PhoneRecipient: "" })]);
  assert.deepEqual(await collected(order), [1]);
  await poll(order, [row(ttn, "8")]);
  const again = await prompt(order);
  assert.notEqual(again.token, args.token);
  assert.deepEqual(await collected(order), []);
  await poll(order, [row(ttn, "8", { ...redirect, PhoneRecipient: "380500000001" })]);
  assert.equal((await decide(again)).outcome, "stale");
  assert.equal(await warning(order), "identity");
  await poll(order, [row(ttn, "8")]);
  assert.equal((await read(order)).evidence.phase, "identity");
  assert.equal((await read(order)).token, null);
  assert.deepEqual(await collected(order), []);
});

for (const [gap, approved] of [[null, false], [106, true], [4, false]]) {
  test(`an unresolved redirect survives ${gap ?? "a missing row"} and a phone edit until fresh consent and proof`, async () => {
    const order = await makeOrder();
    const ttn = number();
    await add(order, ttn + ": 1");
    const moving = { StatusCode: 4, RecipientDateTime: "" };
    await poll(order, [row(ttn, "5", { ...moving, StatusCode: 104 })]);
    const stale = await prompt(order);
    if (approved) assert.equal((await decide(stale)).outcome, "approved");
    await poll(order, gap ? [row(ttn, "5", { ...moving, StatusCode: gap })] : []);

    const recipient = { PhoneRecipient: "380500000002" };
    await f.updateOrder(order, { phoneNumber: recipient.PhoneRecipient });
    assert.equal((await decide(stale)).outcome, "stale");
    for (const fields of [moving, {}]) {
      assert.equal(await poll(order, [row(ttn, "1", { ...recipient, ...fields })]), "problem");
      assert.equal((await current(order)).orderStatus, PROCESSING);
      assert.deepEqual(await collected(order), []);
    }
    const fresh = [row(ttn, "5", recipient)];
    await poll(order, fresh);
    assert.equal((await decide(await prompt(order))).outcome, "approved");
    assert.deepEqual(await collected(order), []);
    assert.equal(await poll(order, fresh), "done");
    assert.deepEqual(await collected(order), [1]);
  });
}

test("a resolved redirect does not survive a later correction of the order point", async () => {
  const order = await makeOrder();
  const ttn = number();
  await add(order, ttn);
  await poll(order, [row(ttn, "5", { StatusCode: 104, RecipientDateTime: "" })]);
  await decide(await prompt(order));
  assert.equal(await poll(order, [row(ttn, "5", { StatusCode: 4, RecipientDateTime: "" })]), "shipped");
  await f.updateOrder(order, { department: "Відділення №5" });
  assert.equal(await poll(order, [row(ttn, "5")]), "done");
});

test("dry-run and off create no questions or delivery work, while legacy rows use a registered root", async () => {
  const order = await makeOrder();
  const ttn = number();
  strapi.config.set("order-tracking.mode", "off");
  await add(order, ttn);
  strapi.config.set("order-tracking.mode", "dry-run");
  const before = await state(order);
  assert.equal((await syncTracking(strapi, { now: () => at, fetchImpl: () => response([row(ttn)]) })).problem, 1);
  assert.deepEqual(await state(order), before);
  assert.deepEqual(await reviewTable(), []);
  strapi.config.set("order-tracking.mode", "live");
  await poll(order, [row(ttn)]);
  const [id] = await due();
  const job = await claim(id);
  assert.equal(job.commentId, null);
  assert.equal(job.scope.threadId, order.threadId);
  const messageId = ++sequence;
  await finish(job, { messageId });
  const buttons = await claim(id);
  const args = { ...chat, threadId: order.threadId, messageId, actorId: 501, action: "no", now: at, token: buttons.token };
  const pending = await read(order);
  for (const mode of ["off", "dry-run"]) {
    strapi.config.set("order-tracking.mode", mode);
    assert.equal((await decide(args)).outcome, "off");
    assert.deepEqual(await due(), []);
    assert.equal(await warning(order), null);
    assert.equal(await finish(buttons), false);
    assert.deepEqual(await read(order), pending);
  }
});

test("delivery leases survive retries and do not invalidate a concurrent carrier poll", async () => {
  const { order, ttn } = await pending();
  const [id] = await due();
  let job;
  const outcome = await poll(order, [row(ttn)], async () => {
    const claims = await Promise.all([claim(id), claim(id)]);
    assert.equal(claims.filter(Boolean).length, 1);
    job = claims.find(Boolean);
    assert.equal(await finish(job, { failed: true, retryAfter: 10 }), true);
  });
  assert.equal(outcome, "problem");
  assert.deepEqual(await due(at + 9999), []);
  const lost = await claim(id, at + 10001);
  assert.equal(lost.kind, "prompt");
  const now = at + 80000;
  const recovered = await claim(id, now);
  assert.notEqual(lost.owner, recovered.owner);
  assert.equal(await finish(lost, { messageId: 101, now }), false);
  assert.equal(await finish(recovered, { messageId: 102, now }), true);
  const buttons = await claim(id, now);
  assert.equal(buttons.messageId, 102);
  const args = { ...chat, threadId: order.threadId, actorId: 501, action: "yes", now, token: buttons.token };
  assert.equal((await decide({ ...args, messageId: 101 })).outcome, "stale");
  assert.equal((await decide({ ...args, messageId: 102 })).outcome, "approved");
  assert.equal(await finish(buttons, { now }), false);
  assert.equal((await claim(id, now)).kind, "approved");
});

test("only the current lease and recipient can reissue a missing keyboard target", async () => {
  const { order } = await pending();
  const [id] = await due();
  const messageId = ++sequence;
  await finish(await claim(id), { messageId });
  const expired = await claim(id);
  const now = at + 80000;
  const active = await claim(id, now);
  assert.equal(await finish(expired, { missing: true, now }), false);
  assert.equal((await read(order)).owner, active.owner);
  assert.equal(await finish({ ...active, token: null }, { missing: true, now }), false);
  await recordThread(strapi, { channelMessageId: order.channelMessageId, threadMessageId: ++sequence });
  assert.equal(await finish(active, { missing: true, now }), false);
  await recordThread(strapi, { channelMessageId: order.channelMessageId, threadMessageId: order.threadId });
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000003" });
  assert.equal(await finish(active, { missing: true, now }), false);
  assert.equal((await read(order)).messageId, messageId);
  await f.orders().where({ id: order.id }).update({ phone_number: phone });
  assert.equal(await finish(active, { missing: true, now }), true);
  const replacement = await claim(id, now);
  assert.equal(replacement.kind, "prompt");
  assert.equal(replacement.messageId, null);
  assert.equal(replacement.token, null);
  assert.equal(await finish(active, { missing: true, now }), false);
  assert.equal((await read(order)).owner, replacement.owner);
});

test("one-time notices block votes and survive a repeated old or deleted document", async () => {
  for (const [phase, fields] of [["old", { DateCreated: "17-12-2026 13:00:00" }], ["deleted", { StatusCode: "2" }]]) {
    const order = await makeOrder();
    const ttn = number();
    await add(order, ttn);
    await poll(order, [row(ttn, "5", fields)]);
    const entry = await read(order);
    assert.equal(entry.evidence.phase, phase);
    assert.equal(entry.token, null);
    const job = await claim(entry.id);
    assert.equal(job.kind, "notice");
    assert.equal(await finish(job, { messageId: ++sequence }), true);
    await poll(order, [row(ttn)]);
    assert.equal((await read(order)).delivery, null);
    assert.deepEqual(await due(), []);
  }
});

test("a failed status transition after approval preserves receipt through missing evidence", async () => {
  const { order, ttn } = await pending();
  await decide(await prompt(order));
  await f.orders().where({ id: order.id }).update({ stock_reserved: false });
  assert.equal(await poll(order, [row(ttn)]), "failed");
  assert.deepEqual(await collected(order), [1]);
  assert.equal((await read(order)).evidence.phase, "approved");
  assert.equal(await poll(order, []), "problem");
  assert.deepEqual(await collected(order), [1]);
  assert.equal(await f.statusOf(order), PROCESSING);
});

test("shrinking and removing other slots keep a reservation until it is itself removed", async () => {
  const order = await makeOrder();
  const a = number(), b = number();
  await add(order, "1/3 " + a + ": 1");
  await add(order, "2/3 " + b + ": 2");
  await poll(order, [row(a, "1"), row(b)]);
  await decide(await prompt(order, 2), { action: "no" });
  await confirm(order, "remove 1");
  assert.equal((await state(order)).total, 3);
  await confirm(order, "total 2");
  assert.equal((await state(order)).total, 2);
  assert.equal((await command(order, "1/2 " + b)).outcome, "rejected");
  assert.equal((await command(order, "1/2 " + a + ": 2")).outcome, "rejected");
  await confirm(order, "total 1");
  assert.equal((await state(order)).total, 0);
  await add(order, b + ": 2");
});

test("refilling a reservation checks the current post and carries only surviving item positions", async () => {
  const order = await makeOrder();
  const a = number(), b = number();
  await add(order, a + ": 1-2");
  await poll(order, [row(a)]);
  await decide(await prompt(order), { action: "no" });
  const lines = await f.storedItems(order);
  const update = (data) => f.orders().where({ id: order.id }).update(data);
  await update({ order: JSON.stringify(lines.slice(1)) });
  assert.equal((await command(order, b)).outcome, "rejected");
  assert.equal(await warning(order), "replacement");
  const kept = lines.slice(1).map((line, i) => ({ ...line, position: i + 2 }));
  await update({ order: JSON.stringify(kept), original_items: JSON.stringify(lines) });
  await add(order, b);
  assert.deepEqual((await state(order)).shipments[0].positions, [2]);
});

test("a recipient edit and restore cannot reactivate a consent or turn omitted fields into fresh proof", async () => {
  const order = await makeOrder();
  const ttn = number();
  await add(order, "1/2 " + ttn + ": 1");
  await poll(order, [row(ttn)]);
  const args = await prompt(order);
  await decide(args);
  await poll(order, [row(ttn, "5", { StatusCode: "5", RecipientDateTime: "", PhoneRecipient: "" })]);
  assert.equal((await state(order)).shipments[0].carrier.destinationApproved, true);
  await f.updateOrder(order, { address: "Одеса" });
  await f.updateOrder(order, { address: "Київ" });
  assert.notEqual((await state(order)).shipments[0].carrier.destinationApproved, true);
  await poll(order, [row(ttn, "5", { WarehouseRecipient: "", WarehouseRecipientNumber: "" })]);
  assert.deepEqual(await collected(order), []);
  await poll(order, [row(ttn)]);
  const next = await read(order);
  assert.equal(next.evidence.phase, "pending");
  assert.notEqual(next.token, args.token);
});

test("only a still registered discussion and the current recipient may act on a stored prompt", async () => {
  const { order } = await pending();
  const args = await prompt(order);
  await recordThread(strapi, { channelMessageId: order.channelMessageId, threadMessageId: ++sequence });
  assert.equal((await decide(args)).outcome, "stale");
  await recordThread(strapi, { channelMessageId: order.channelMessageId, threadMessageId: order.threadId });
  await f.orders().where({ id: order.id }).update({ phone_number: "380500000003" });
  assert.equal((await decide(args)).outcome, "stale");
  assert.equal((await read(order)).decision, null);
});

test("a stale keyboard acknowledgment after a terminal edit schedules repair without reviving the token", async () => {
  const { order } = await pending();
  const { id } = await read(order);
  const messageId = ++sequence;
  await finish(await claim(id), { messageId });
  const buttons = await claim(id);
  const args = { ...chat, messageId, threadId: order.threadId, actorId: 501, action: "yes", now: at, token: buttons.token };
  await decide(args);
  const edit = await claim(id);
  assert.equal(edit.kind, "approved");
  await finish(edit);
  assert.deepEqual(await due(), []);
  assert.equal(await finish(buttons), false);
  assert.equal((await claim(id)).kind, "approved");
  assert.equal((await decide(args)).outcome, "stale");
});

test("an optional repair after a timed-out keyboard cannot retry forever after a confirmed final edit", async () => {
  const { order } = await pending();
  const [id] = await due();
  const messageId = ++sequence;
  await finish(await claim(id), { messageId });
  const buttons = await claim(id);
  await finish(buttons, { failed: true, uncertain: true });
  const args = { ...chat, threadId: order.threadId, messageId, actorId: 501, action: "no", token: buttons.token };
  assert.equal((await decide(args)).outcome, "rejected");
  let now = at;
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(await finish(await claim(id, now), { failed: true, now }), true);
    now += 120000;
  }
  assert.equal(await finish(await claim(id, now), { now }), true);
  assert.deepEqual(await due(now), []);
  for (let attempt = 1; attempt <= 3; attempt++) {
    now += 120000;
    const repair = await claim(id, now);
    assert.equal(repair.kind, "rejected");
    assert.equal(repair.messageId, messageId);
    assert.equal(await finish(repair, { failed: true, retryAfter: 30, now }), true);
    assert.deepEqual(await due(now + 29999), []);
  }
  assert.deepEqual(await due(at + 86400000), []);
  assert.equal((await read(order)).decision.action, "no");
});

test("a late keyboard during a leased terminal edit leaves one repair despite the older acknowledgment", async () => {
  const { order } = await pending();
  const [id] = await due();
  const messageId = ++sequence;
  await finish(await claim(id), { messageId });
  const buttons = await claim(id);
  assert.equal(buttons.kind, "buttons");
  const args = { ...chat, messageId, threadId: order.threadId, actorId: 501, action: "no", now: at, token: buttons.token };
  assert.equal((await decide(args)).outcome, "rejected");
  const edit = await claim(id);
  assert.equal(edit.kind, "rejected");
  assert.equal(await finish(buttons), false);
  assert.equal(await finish(edit), false);
  assert.deepEqual(await due(), [id]);
  const repair = await claim(id);
  assert.equal(repair.kind, "rejected");
  assert.equal(repair.messageId, messageId);
  assert.equal(repair.token, null);
  assert.equal((await decide(args, { action: "yes" })).outcome, "stale");
  assert.equal(await finish(edit), false);
  assert.equal(await claim(id), null);
  assert.equal(await finish(repair), true);
  assert.deepEqual(await due(), []);
  assert.equal(await claim(id), null);
});

test("a callback rollback keeps the prompt and does not enqueue push or a post-commit check", async () => {
  const { order } = await pending();
  const args = await prompt(order);
  const previous = await read(order);
  const before = await state(order);
  const calls = [];
  strapi.config.set("order-tracking.webhookSecret", "local".repeat(8));
  strapi.config.set("order-telegram.publicUrl", "https://shop.example");
  strapi.orderTrackingPushRunner = async () => { calls.push(strapi.db.inTransaction()); };
  await assert.rejects(strapi.db.transaction(async () => {
    await decide(args, { action: "no" });
    throw new Error("rollback");
  }), /rollback/);
  await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(await state(order), before);
  assert.deepEqual(await read(order), previous);
  assert.equal((await decide(args, { action: "no" })).outcome, "rejected");
  await settle();
  assert.deepEqual(calls, [false]);
});

test("live registration, confirmed replacement and approval run fresh checks only after commit", async () => {
  const order = await makeOrder();
  const a = number(), b = number();
  const calls = [];
  const scheduler = startTracking(strapi, {
    now: () => at, fetchImpl: async (_, { body }) => {
      const [{ DocumentNumber: ttn }] = JSON.parse(body).methodProperties.Documents;
      calls.push({ ttn, locked: strapi.db.inTransaction() });
      return response([row(ttn)]);
    },
  });
  const flush = async () => {
    await settle();
    await scheduler.refresh(-1);
  };
  await assert.rejects(strapi.db.transaction(async () => {
    await add(order, a);
    throw new Error("rollback");
  }), /rollback/);
  await flush();
  assert.deepEqual(calls, []);
  await add(order, a);
  await flush();
  assert.deepEqual(calls, [{ ttn: a, locked: false }]);
  const confirmation = await propose(order, "replace 1/1 " + b);
  await flush();
  assert.equal(calls.length, 1);
  await add(order, confirmation);
  await flush();
  assert.deepEqual(calls[1], { ttn: b, locked: false });
  await decide(await prompt(order));
  await flush();
  assert.deepEqual(calls[2], { ttn: b, locked: false });
  assert.equal(await f.statusOf(order), DONE);
});

test("the request lifecycle and database constraints protect active bindings and decision tokens", async () => {
  const { order } = await pending();
  const entry = await read(order);
  await assert.rejects(strapi.requestContext.run({}, () =>
    strapi.db.query(ORDER_SHIPMENT_REVIEW_UID).findMany()), /Forbidden/i);
  for (const duplicate of [{ activeKey: entry.activeKey }, { token: entry.token }]) {
    await assert.rejects(strapi.db.transaction(({ trx }) => saveReview(strapi, trx, duplicate)), /unique/i);
  }
});

test("when polls start in the same millisecond the later lookup wins and old buttons stay retired", async () => {
  const { order, ttn } = await pending();
  const first = await prompt(order);
  const outcome = await poll(order, [row(ttn)], async () => {
    await poll(order, [row(ttn, "8")]);
  });
  assert.equal(outcome, "stale");
  assert.equal((await read(order)).evidence.destination.branch, "8");
  assert.equal((await decide(first)).outcome, "stale");
  await poll(order, [row(ttn)]);
  assert.notEqual((await read(order)).token, first.token);
});

test("a prompt superseded during the initial send still receives a terminal edit", async () => {
  const { order, ttn } = await pending();
  const [id] = await due();
  const sending = await claim(id);
  assert.equal(sending.token, null);
  await poll(order, [row(ttn, "7")]);
  const messageId = ++sequence;
  assert.equal(await finish(sending, { messageId }), false);
  const edit = await claim(id);
  assert.equal(edit?.kind, "retired");
  assert.equal(edit.messageId, messageId);
  assert.equal(edit.token, null);
  assert.equal((await read(order)).evidence.destination.branch, "7");
});

test("an already delivered terminal notice is not repeated on a recipient edit", async () => {
  const order = await makeOrder();
  const ttn = number();
  await add(order, ttn);
  await poll(order, [row(ttn, "5", { StatusCode: "2" })]);
  const [id] = await due();
  await finish(await claim(id), { messageId: ++sequence });
  await f.updateOrder(order, { address: "Одеса" });
  await poll(order, [row(ttn)]);
  assert.deepEqual(await due(), []);
  assert.equal((await read(order)).evidence.phase, "deleted");
});

test("an ambiguous discussion cannot be the target of a vote", async () => {
  const { order } = await pending();
  const args = await prompt(order);
  const another = await makeOrder();
  await recordThread(strapi, { channelMessageId: another.channelMessageId, threadMessageId: order.threadId });
  assert.equal((await decide(args)).outcome, "stale");
});

test("delivery recovery ignores deleted orders and cannot block new work behind them", async () => {
  const { order } = await pending();
  const args = await prompt(order);
  await decide(args);
  await strapi.documents(ORDER_UID).delete({ documentId: order.documentId });
  assert.deepEqual(await due(), []);
  assert.equal((await decide(args)).outcome, "stale");
});

test("a forward manual shipment keeps an actionable question and discards the overlapping lookup", async () => {
  const { order, ttn } = await pending();
  const args = await prompt(order);
  const outcome = await poll(order, [row(ttn, "7")], () => f.updateOrder(order, { orderStatus: SHIPPED }));
  assert.equal(outcome, "stale");
  assert.equal(await warning(order), "address");
  assert.equal((await decide(args, { action: "no" })).outcome, "rejected");
  assert.equal(await f.statusOf(order), SHIPPED);
  assert.equal(await warning(order), "replacement");
  assert.deepEqual(await collected(order), []);
});

test("an expired uncertain keyboard preserves the next owner and repairs only the verified message", async () => {
  const { order } = await pending();
  const [id] = await due();
  const messageId = ++sequence;
  await finish(await claim(id), { messageId });
  const expired = await claim(id);
  const now = expired.leaseUntil + 1;
  const newer = await claim(id, now);
  assert.equal(await finish({ ...expired, messageId: ++sequence }, { failed: true, uncertain: true, now }), false);
  assert.equal((await read(order)).scope.keyboardRepair, undefined);
  assert.equal(await finish(expired, { failed: true, uncertain: true, now }), false);
  assert.equal((await read(order)).owner, newer.owner);
  assert.equal(await finish(newer, { now }), true);
  const args = { ...chat, threadId: order.threadId, messageId, actorId: 501, action: "no", token: newer.token, now };
  assert.equal((await decide(args)).outcome, "rejected");
  const final = await claim(id, now);
  assert.equal(await finish(final, { now }), true);
  assert.deepEqual(await due(now), []);
  const later = now + 60001;
  const repair = await claim(id, later);
  assert.equal(repair?.kind, "rejected");
  assert.equal(repair.messageId, messageId);
  assert.equal(await finish(repair, { now: later }), true);
  assert.deepEqual(await due(later + 60001), []);
  assert.equal((await decide(args, { action: "yes" })).outcome, "stale");
});

test("document deletion removes pending and retired reviews atomically and rollback restores both", async () => {
  const { order, ttn } = await pending();
  const old = await prompt(order);
  await poll(order, [row(ttn, "6")]);
  const latest = await prompt(order);
  const saved = await reviewTable().where("order_id", order.id).orderBy("id");
  assert.equal(saved.length, 2);
  const remove = () => strapi.documents(ORDER_UID).delete({ documentId: order.documentId });
  await assert.rejects(strapi.db.transaction(async ({ trx }) => {
    await remove();
    assert.equal(await trx("orders").where({ id: order.id }).first(), undefined);
    assert.equal(await reviewTable().transacting(trx).where("order_id", order.id).first(), undefined);
    throw new Error("Rollback order deletion");
  }), /Rollback order deletion/);
  assert.deepEqual(await reviewTable().where("order_id", order.id).orderBy("id"), saved);
  await remove();
  assert.equal(await reviewTable().where("order_id", order.id).first(), undefined);
  assert.equal((await decide(old)).outcome, "stale");
  assert.equal((await decide(latest)).outcome, "stale");
  assert.deepEqual(await due(), []);
});

test("bulk deletion removes only reviews of the orders actually deleted, including reserved slots", async () => {
  const { order: yes } = await pending();
  const { order: no } = await pending();
  const { order: kept } = await pending();
  const accept = await prompt(yes);
  const reject = await prompt(no);
  const live = await prompt(kept);
  assert.equal((await decide(accept)).outcome, "approved");
  assert.equal((await decide(reject, { action: "no" })).outcome, "rejected");
  const saved = await reviewTable().orderBy("id");
  const remove = (where) => strapi.db.query(ORDER_UID).deleteMany({ where });
  const mixed = () => ({ id: { $in: [yes.id, no.id, kept.id] }, documentId: { $ne: kept.documentId } });
  assert.equal((await remove({ id: { $in: [yes.id, no.id] }, documentId: kept.documentId })).count, 0);
  assert.deepEqual(await reviewTable().orderBy("id"), saved);
  await assert.rejects(strapi.db.transaction(async ({ trx }) => {
    assert.equal((await remove(mixed())).count, 2);
    assert.deepEqual(await reviewTable().transacting(trx).pluck("order_id"), [kept.id]);
    throw new Error("Rollback bulk order deletion");
  }), /Rollback bulk order deletion/);
  assert.deepEqual(await reviewTable().orderBy("id"), saved);
  assert.equal((await remove(mixed())).count, 2);
  assert.deepEqual(await reviewTable().orderBy("id"), saved.filter((entry) => entry.order_id === kept.id));
  assert.equal((await decide(live, { action: "no" })).outcome, "rejected");
  assert.equal((await read(kept)).decision.action, "no");
  await strapi.db.query(ORDER_UID).delete({ where: { id: kept.id } });
  assert.deepEqual(await reviewTable(), []);
});
