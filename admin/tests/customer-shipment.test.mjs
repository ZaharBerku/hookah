import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, SHIPPED } from "./order-fixtures.mjs";
import { saleFixture } from "./support/customer-pricing.mjs";
import { portalApp, EVENT } from "./support/portal.mjs";
import { adminClient, dialect } from "./support/strapi.mjs";
import { createPricedSheet } from "./support/priced-sheet.mjs";
import { syncOrderToSheet } from "../src/order-report/sheet-sync.js";
import { SHEET } from "../src/order-report/layout.js";
import { fakeClient } from "./support/telegram-client.mjs";
import { LIMIT, PROPOSAL } from "../src/customer-account/types.js";
import { staffProposalStates } from "../src/order-portal/changes.js";
import { parseTracking } from "../src/order-tracking/commands.js";
import { applyTracking } from "../src/order-tracking/operations.js";
import { readTrackingProgress } from "../src/order-tracking/progress.js";
import { statusStamp, TRACKING, SHIPMENTS } from "../src/order-tracking/store.js";
import { syncOrder, syncTracking } from "../src/order-tracking/sync.js";

let app;
let serial = 710000;
const time = Date.parse("2026-12-20T12:00:00Z");
before(async () => { app = await portalApp("customer_shipment"); });
beforeEach(() => app.strapi.db.query(LIMIT).deleteMany({ where: {} }));
after(() => app?.stop());

async function confirmed(promo = true, paymentMethod) {
  const sale = await saleFixture(app, promo, paymentMethod);
  const { order, q, propose } = sale;
  const { id, documentId } = order;
  const { f, strapi } = app;
  await f.orders().where({ id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
  const status = (orderStatus) => f.updateOrder(order, { orderStatus });
  const current = await status(CONFIRMED);
  const position = (sku) => q.lines.find((line) => line.compositeId === sku.compositeId).lineId;
  const remove = (sku = sale.coal, reason = "client_refused") => propose("remove", [{ position: position(sku), quantity: 1 }], reason);
  const shortage = () => remove(sale.other, "supplier_out");
  const track = (text) => applyTracking(strapi, id, parseTracking(text), {
    messageId: ++serial, actor: "admin", admin: true, now: () => new Date(time),
  });
  const confirm = async (text) => {
    const result = await track(text);
    assert.equal(result.outcome, "pending");
    assert.equal((await track(result.text.match(/📦(👍 \d{15})$/u)[1])).outcome, "tracking");
  };
  const numbers = [String(99000000000000 + ++serial), String(99000000000000 + ++serial)];
  const overlap = async () => {
    await f.db(TRACKING).insert({ order_id: id, total: 2, version: 2, status_stamp: statusStamp(current) });
    await f.db(SHIPMENTS).insert(numbers.map((ttn, i) => ({ order_id: id, slot: i + 1, ttn })));
  };
  const staff = async () => {
    const row = await strapi.db.query(ORDER_UID).findOne({ where: { id } });
    return (await staffProposalStates(strapi, [row])).get(documentId);
  };
  const handoffs = () => strapi.db.query(EVENT).count({ where: { orderDocumentId: documentId, kind: "handoff" } });
  return { ...sale, id, position, status, remove, shortage, numbers, track, confirm, overlap, staff, handoffs };
}

const stale = async (result) => {
  const { status, body } = await result;
  assert.equal(status, 409);
  assert.equal(body.error, "STALE_ORDER");
};

async function observe(id, codes, phone, { mode = "live", beforeReply, recipientNames, fields } = {}) {
  const { strapi } = app;
  const previous = strapi.config.get("order-tracking");
  strapi.config.set("order-tracking", { mode, apiKey: "local", verified: true });
  try {
    const poll = {
      now: () => time,
      fetchImpl: async (_, options) => {
        assert.equal(strapi.db.inTransaction(), false);
        await beforeReply?.();
        if (!codes) return new Response(null, { status: 503 });
        const { Documents } = JSON.parse(options.body).methodProperties;
        return Response.json({ success: true, data: Documents.map(({ DocumentNumber, Phone }, i) => ({
          Number: DocumentNumber, PhoneRecipient: phone ?? Phone, StatusCode: String(codes[i]),
          RecipientFullName: recipientNames?.[i],
          OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "", DateCreated: "18-12-2026 13:00:00",
          RecipientDateTime: codes[i] === 9 ? "20.12.2026 12:00:00" : "", ...fields,
        })) });
      },
    };
    if (mode === "dry-run") return await syncTracking(strapi, poll);
    const result = await syncOrder(strapi, id, poll);
    await strapi.db.settleTransactionHooks();
    return result.outcome;
  } finally {
    strapi.config.set("order-tracking", previous);
  }
}

test("declining an optional change releases dispatch but a shortage needs a resolution", async () => {
  const { remove, shortage, status, decide, accept, read, track, numbers, other } = await confirmed();
  const { proposal } = await shortage();
  assert.equal((await track(numbers[0])).outcome, "rejected");
  assert.equal((await decide(proposal, "decline")).status, 200);
  await accept((await remove()).proposal);
  for (const next of [SHIPPED, DONE]) {
    await assert.rejects(status(next), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  }
  assert.equal((await track(numbers[0])).outcome, "rejected");
  const retry = (await remove(other)).proposal;
  await accept(retry);
  const optional = (await remove()).proposal;
  assert.equal((await decide(optional, "decline")).status, 200);
  assert.equal((await track(numbers[0])).outcome, "tracking");
  await status(SHIPPED);
  await accept(retry);
  await stale(decide(retry, "decline"));
  assert.equal((await decide(retry, "accept", await app.account())).status, 403);
  assert.equal((await read()).body.money.totalKop, retry.totalKop);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(0));
});

test("an inherited tracking number hides every action including accepting a cancellation", async () => {
  const { overlap, q, propose, decide, read, staff, shortage, order, other } = await confirmed();
  const lines = q.lines.map(({ lineId, quantity }) => ({ position: lineId, quantity }));
  const { proposal } = await propose("remove", lines, "client_refused");
  await overlap();
  await stale(decide(proposal));
  await stale(decide(proposal, "decline"));
  assert.equal((await read()).body.proposal, undefined);
  assert.equal(await staff(), "reconcile");
  assert.equal((await shortage()).outcome, "rejected");
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  assert.equal(await app.f.statusOf(order), CONFIRMED);
});

test("a correction before any read invalidates old consent and permits a fresh offer", async () => {
  const { overlap, remove, track, numbers, confirm, decide, accept, handoffs } = await confirmed();
  const { proposal } = await remove();
  await overlap();
  assert.equal((await track("replace 1/2 99000000000001")).outcome, "rejected");
  await confirm("remove 1");
  assert.equal((await track("1/2 " + numbers[0])).outcome, "rejected");
  await confirm("total 1");
  await stale(decide(proposal));
  const next = (await remove()).proposal;
  assert.notEqual(next.proposalId, proposal.proposalId);
  await accept(next);
  assert.equal(await handoffs(), 0);
});

test("a replacement confirmation issued before a proposal cannot bypass the hold", async () => {
  const { order, remove, track, overlap, decide } = await confirmed();
  await overlap();
  const result = await track("replace 1/2 99000000000002");
  const token = result.text.match(/📦(👍 \d{15})$/u)[1];
  const parcels = app.f.db(SHIPMENTS).where({ order_id: order.id });
  const original = await parcels.clone();
  await parcels.clone().delete();
  const { proposal } = await remove();
  await app.f.db(SHIPMENTS).insert(original);
  assert.equal((await track(token)).outcome, "rejected");
  assert.deepEqual(await parcels.clone().orderBy("slot"), original);
  await stale(decide(proposal));
});

test("partial acceptance retires a live offer once, preserves progress and permits real completion", async () => {
  const { id, order, coal, remove, overlap, read, decide, staff, handoffs, draft } = await confirmed();
  const { proposal } = await remove();
  const before = await draft.submit();
  await overlap();
  for (const [codes, outcome, status, accepted] of [
    [[5, 1], "waiting", CONFIRMED, 1], [[5, 1], "waiting", CONFIRMED, 1],
    [[5, 5], "shipped", SHIPPED, 2], [[9, 9], "done", DONE, 2],
  ]) {
    assert.equal(await observe(id, codes), outcome);
    const progress = (await readTrackingProgress(app.strapi, [id], time)).get(id);
    assert.equal(progress.accepted, accepted);
    assert.equal(progress.delivered, status === DONE ? 2 : 0);
    assert.equal(await app.f.statusOf(order), status);
    assert.equal(await handoffs(), 1);
    assert.equal(await staff(), "reconcile");
    await stale(decide(proposal));
    const detail = (await read()).body;
    assert.equal(detail.proposal, undefined);
    assert.doesNotMatch(JSON.stringify(detail), /handoff|reconcile|privateTerms/);
    assert.equal(detail.money.totalKop, 140200);
    assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
    assert.deepEqual((await draft.submit()).receipt, before.receipt);
  }
});

for (const [previous, totalKop, remaining] of [
  ["pending", 140200, 18], ["declined", 140200, 18], ["unrelated change accepted", 105900, 19],
]) {
  test("a verified partial handoff allows correction and completion despite a shortage: " + previous, async () => {
    const sale = await confirmed();
    const { id, order, other, coal, shortage, remove, decide, accept, status, confirm, staff, read, draft } = sale;
    const { f, strapi } = app;
    const { receipt } = await draft.submit();
    const { proposal } = await shortage();
    if (previous !== "pending") assert.equal((await decide(proposal, "decline")).status, 200);
    let optional;
    if (previous === "unrelated change accepted") {
      optional = (await remove()).proposal;
      await accept(optional);
    }
    const original = await f.storedItems(order);
    await sale.overlap();
    await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    assert.equal(await observe(id, [5, 1]), "waiting");
    assert.equal(await f.statusOf(order), CONFIRMED);
    assert.equal(await staff(), "reconcile");
    assert.equal((await remove()).refusal, "basketDispatched");
    await stale(decide(proposal));

    const corrected = String(99000000000000 + ++serial);
    await confirm("replace 2/2 " + corrected);
    assert.deepEqual(await f.db(SHIPMENTS).where({ order_id: id }).orderBy("slot").pluck("ttn"), [sale.numbers[0], corrected]);
    await status(SHIPPED);
    assert.equal(await f.statusOf(order), SHIPPED);
    await status(DONE);
    assert.equal(await f.statusOf(order), DONE);
    assert.equal(await sale.handoffs(), 1);
    assert.equal(await staff(), "reconcile");
    const saved = await strapi.db.query(PROPOSAL).findOne({ where: { proposalId: (optional ?? proposal).proposalId } });
    assert.equal(saved.payload.reconcile, true);
    assert.deepEqual(saved.payload.missing, [{ position: sale.position(other), compositeId: other.compositeId, quantity: 1 }]);
    await stale(decide(proposal));
    if (previous === "pending") await stale(decide(proposal, "decline"));
    else assert.equal((await decide(proposal, "decline")).body.outcome.accepted, false);
    if (optional) await accept(optional);
    const detail = (await read()).body;
    assert.equal(detail.proposal, undefined);
    assert.doesNotMatch(JSON.stringify(detail), /handoff|reconcile|proposalState|privateTerms/);
    assert.equal(detail.money.totalKop, totalKop);
    assert.deepEqual(await f.storedItems(order), original);
    assert.deepEqual(await f.stock(other), Array(4).fill(0));
    assert.deepEqual(await f.stock(coal), Array(4).fill(remaining));
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const state of ["pending", "declined"]) {
  test("a shortage stays on hold for created numbers and unverified or mismatched recipients: " + state, async () => {
    const { id, shortage, decide, overlap, status, track, handoffs, confirm, staff } = await confirmed();
    const { proposal } = await shortage();
    if (state === "declined") assert.equal((await decide(proposal, "decline")).status, 200);
    await overlap();
    for (const [code, phone] of [[1], [5, ""], [5, "380671111111"]]) {
      assert.equal(await observe(id, [code, 1], phone), code === 1 ? "waiting" : "problem");
      assert.equal(await handoffs(), 0);
      assert.equal(await staff(), state === "pending" ? "reconcileShortage" : "declinedShortage");
      assert.equal((await track("replace 2/2 99000000000003")).outcome, "rejected");
      for (const next of [SHIPPED, DONE]) {
        await assert.rejects(status(next), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
      }
    }
    await confirm("remove 2");
    assert.equal((await track("2/2 99000000000003")).outcome, "rejected");
    await confirm("remove 1");
    assert.equal(await staff(), state === "pending" ? "supersededShortage" : "declinedShortage");
    await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  });
}

test("staff can complete a shortage under reconciliation after both parcels were accepted", async () => {
  const { id, order, shortage, overlap, status, staff, other } = await confirmed();
  await shortage();
  await overlap();
  assert.equal(await observe(id, [5, 5]), "shipped");
  await status(DONE);
  assert.equal(await app.f.statusOf(order), DONE);
  assert.equal(await staff(), "reconcile");
  assert.deepEqual(await app.f.stock(other), Array(4).fill(0));
});

test("a failed carrier transition preserves one private handoff and retires the offer through recovery", async () => {
  const { id, order, remove, overlap, staff, decide, read, coal, other, pod } = await confirmed();
  const { strapi, f } = app;
  const { proposal } = await remove();
  await overlap();
  await f.orders().where({ id }).update({ stock_reserved: false });
  await f.setStock(coal, 0);
  await f.setStock(other, 20);
  await f.setStock(pod, 20);
  let handoff;
  for (const outcome of ["failed", "failed", "shipped"]) {
    const recovered = outcome === "shipped";
    if (recovered) await f.setStock(coal, 2);
    assert.equal(await observe(id, [5, 5]), outcome);
    const progress = (await readTrackingProgress(strapi, [id], time)).get(id);
    assert.equal(progress.problem, recovered ? null : "transition");
    assert.equal(await f.isReserved(order), recovered);
    assert.deepEqual(await f.stock(coal), Array(4).fill(0));
    assert.deepEqual(await f.stock(other), Array(4).fill(recovered ? 19 : 20));
    const markers = await strapi.db.query(EVENT).findMany({
      where: { orderDocumentId: order.documentId, kind: "handoff" }, select: ["id", "actor", "revision"],
    });
    handoff ??= markers[0];
    assert.deepEqual(markers, [handoff]);
    assert.equal(handoff.actor, "carrier");
    const saved = await strapi.db.query(PROPOSAL).findOne({ where: { proposalId: proposal.proposalId } });
    assert.equal(saved.state, "superseded");
    assert.equal(saved.payload.reconcile, true);
    assert.equal(await staff(), "reconcile");
    const detail = (await read()).body;
    assert.equal(detail.status, recovered ? SHIPPED : CONFIRMED);
    assert.equal(detail.revision, handoff.revision + Number(recovered));
    assert.equal(detail.money.totalKop, 140200);
    assert.doesNotMatch(JSON.stringify(detail), /handoff|reconcile|proposalId|privateTerms/);
    assert.equal(detail.proposal, undefined);
    await stale(decide(proposal));
  }
});

for (const scenario of ["accepted", "mismatch", "created", "unverified", "verified"]) {
  test("removing all numbers after carrier evidence: " + scenario, async () => {
    const { id, overlap, confirm, handoffs, shortage, other, numbers, status } = await confirmed();
    await overlap();
    const phone = scenario === "mismatch" ? "380671111111" : ["unverified", "verified"].includes(scenario) ? "" : undefined;
    const result = await observe(id, [scenario === "created" ? 1 : 5, 1], phone);
    assert.equal(result, phone == null ? "waiting" : "problem");
    if (scenario === "verified") {
      assert.equal(await handoffs(), 0);
      await confirm("verify 1 " + numbers[0]);
    }
    await confirm("remove 1");
    await confirm("remove 2");
    const locked = scenario === "verified" || scenario === "accepted";
    assert.equal(await handoffs(), Number(locked));
    assert.equal((await shortage()).outcome, locked ? "rejected" : "proposed");
    assert.deepEqual(await app.f.stock(other), Array(4).fill(locked ? 19 : 0));
    await status(CANCELLED);
    if (locked) {
      await status(CONFIRMED);
      assert.equal((await shortage()).outcome, "rejected");
    }
  });
}

test("completion of an older carrier dispatch still flags the outstanding proposal", async () => {
  const { recordEvent } = await import("../src/order-portal/events.js");
  const { id, remove, overlap, staff, decide, read, handoffs } = await confirmed();
  const { proposal } = await remove();
  const revision = proposal.revision + 1;
  const { f, strapi } = app;
  await f.orders().where({ id }).update({ status: SHIPPED, revision });
  const sent = await strapi.db.query(ORDER_UID).findOne({ where: { id } });
  await recordEvent(strapi, sent, "status", "carrier");
  await f.orders().where({ id }).update({ status: CONFIRMED, revision: revision + 1 });
  await recordEvent(strapi, { ...sent, revision: revision + 1, orderStatus: CONFIRMED }, "status", "admin");
  await f.db("order_proposals").where({ proposal_id: proposal.proposalId }).update({ revision: revision + 1 });
  assert.equal((await read()).body.proposal, undefined);
  await stale(decide({ ...proposal, revision: revision + 1 }));
  assert.equal(await staff(), "reconcile");
  await overlap();
  assert.equal(await observe(id, [9, 9]), "done");
  assert.equal(await f.statusOf(sent), DONE);
  assert.equal(await staff(), "reconcile");
  assert.equal(await handoffs(), 1);
});

const rowLocks = { skip: dialect !== "postgres" && "requires concurrent row locks" };

async function waitForLock(pattern) {
  const deadline = Date.now() + 1500;
  for (;;) {
    const { rows } = await app.f.db.raw(`select pid from pg_stat_activity where datname = current_database()
      and wait_event_type = 'Lock' and query ilike ?`, [pattern]);
    if (rows.length) return;
    assert.ok(Date.now() < deadline, "Expected a row wait on " + pattern);
    await delay(10);
  }
}

test("a buyer waiting on a real carrier update cannot accept an inherited proposal", rowLocks, async () => {
  const { id, remove, overlap, decide, read, staff } = await confirmed();
  const { proposal } = await remove();
  await overlap();
  const gate = await app.f.db.transaction();
  let poll, decision;
  try {
    await gate("order_proposals").where({ proposal_id: proposal.proposalId }).forUpdate().first();
    poll = observe(id, [5, 1]);
    await waitForLock('%"order_proposals"%');
    decision = decide(proposal);
    await waitForLock('%"orders"%for update%');
  } finally {
    await gate.commit();
  }
  assert.equal(await poll, "waiting");
  await stale(decision);
  assert.equal(await staff(), "reconcile");
  assert.equal((await read()).body.money.totalKop, 140200);
});

async function behindRowLock(first, second, commit, table = "orders") {
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const abort = new Error("Roll back first writer");
  const leader = app.strapi.db.transaction(async ({ trx }) => {
    await first(trx);
    ready.resolve();
    await release.promise;
    if (!commit) throw abort;
  }).catch((error) => {
    if (error !== abort) {
      ready.reject(error);
      throw error;
    }
  });
  let follower;
  try {
    await ready.promise;
    follower = second();
    await waitForLock(`%"${table}"%for update%`);
  } finally {
    release.resolve();
    await leader;
  }
  return follower;
}

test("tracking and shortage writers recheck the winner after a real row wait or rollback", rowLocks, async () => {
  for (const trackFirst of [true, false]) for (const commit of [true, false]) {
    const { id, track, numbers, shortage, other, read } = await confirmed();
    const add = () => track("1/2 " + numbers[0]);
    const [first, second] = trackFirst ? [add, shortage] : [shortage, add];
    const follower = await behindRowLock(async () => {
      assert.equal((await first()).outcome, trackFirst ? "tracking" : "proposed");
    }, second, commit);
    const tracked = trackFirst === commit;
    assert.equal(follower.outcome, commit ? "rejected" : tracked ? "tracking" : "proposed");
    assert.equal((await app.f.db(SHIPMENTS).where({ order_id: id })).length, Number(tracked));
    assert.equal((await read()).body.proposal?.totalKop, tracked ? undefined : 95200);
    assert.deepEqual(await app.f.stock(other), Array(4).fill(tracked ? 19 : 0));
  }
});

test("manual dispatch and a staff proposal cannot both commit after a row wait", rowLocks, async () => {
  for (const shipFirst of [true, false]) {
    const { order, status, remove, read } = await confirmed();
    const ship = () => status(SHIPPED);
    if (shipFirst) {
      assert.equal((await behindRowLock(ship, remove, true)).outcome, "rejected");
    } else {
      await assert.rejects(behindRowLock(() => remove(), ship, true), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    }
    assert.equal(await app.f.statusOf(order), shipFirst ? SHIPPED : CONFIRMED);
    assert.equal((await read()).body.proposal?.totalKop, shipFirst ? undefined : 105900);
  }
});

async function staffThread(order) {
  const { strapi } = app;
  const { registerOrderPosts, recordThread } = await import("../src/order-telegram/posts.js");
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const channelMessageId = ++serial;
  const threadMessageId = ++serial;
  const [post] = buildStoredOrderPosts(order, order.id);
  await registerOrderPosts(strapi, order.id, [{ ...post, messageId: channelMessageId }]);
  await recordThread(strapi, { channelMessageId, threadMessageId });
  await strapi.db.settleTransactionHooks();
  return threadMessageId;
}

function staffUpdate(thread, text, from = 501) {
  return {
    update_id: ++serial, message: {
      message_id: ++serial, message_thread_id: thread, date: Math.floor(Date.now() / 1000),
      chat: { id: -1001000000002, type: "supergroup" }, from: { id: from, first_name: "Staff", is_bot: false }, text,
    },
  };
}

async function deliverStaffUpdate(update, status = 200) {
  const response = await fetch(app.url + "/api/order-telegram/webhook", {
    method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-secret" },
    body: JSON.stringify(update),
  });
  assert.equal(response.status, status);
  await app.strapi.db.settleTransactionHooks();
}

async function staffInbox(t, order) {
  const { resetOrderTelegramHandler } = await import("../src/order-telegram/webhook.js");
  const { strapi } = app;
  const client = fakeClient({ 501: "administrator", 502: "member", 503: "administrator" });
  const previous = strapi.config.get("order-telegram");
  const saved = strapi.orderTelegramClient;
  t.after(async () => {
    await strapi.db.settleTransactionHooks();
    resetOrderTelegramHandler(strapi);
    strapi.config.set("order-telegram", previous);
    strapi.orderTelegramClient = saved;
  });
  strapi.orderTelegramClient = client;
  strapi.config.set("order-telegram", {
    botToken: "test-token", webhookSecret: "test-secret", channelId: "-1001000000001",
    groupId: "-1001000000002", publicUrl: "https://admin.example.test", timeoutMs: 1000,
  });
  resetOrderTelegramHandler(strapi);
  const thread = await staffThread(order);
  const send = async (text, { from = 501, asChat, rejected = false, expectedReplies = 1, threadId = thread } = {}) => {
    const body = staffUpdate(threadId, text, from);
    if (asChat) {
      body.message.from = { id: 1087968824, is_bot: true, first_name: "Admin" };
      body.message.sender_chat = { type: asChat, id: asChat === "channel" ? -1001000000001 : body.message.chat.id };
    }
    const offset = client.calls.length;
    for (let i = 0; i < 2; i++) {
      await deliverStaffUpdate(body);
    }
    const calls = client.calls.slice(offset);
    if (rejected) assert.ok(calls.every(({ method }) => ["getChatMember", "sendMessage"].includes(method)));
    const replies = calls.filter(({ method }) => method === "sendMessage");
    assert.equal(replies.length, expectedReplies);
    return replies[0]?.params.text;
  };
  return Object.assign(send, { client, thread });
}

for (const mode of ["add", "restore", "changed"]) {
  test("staff HTTP commands price the authorized item and replay once: " + mode, async (t) => {
    const { order, remove, position, other, coal, read, accept, approve } = await confirmed(false);
    const send = await staffInbox(t, order);
    const link = "➕ https://hookahstore.com.ua/uk/accessory/type/brand/" + other.compositeId;
    const restore = "➕ " + position(coal) + " x1";
    if (mode === "add") {
      assert.match(await send(link, { from: 502, rejected: true }), /адміни/);
      assert.equal((await read()).body.proposal, undefined);
    } else {
      await accept((await remove()).proposal);
      await app.strapi.db.settleTransactionHooks();
    }
    if (mode === "changed") {
      await app.f.products().where({ document_id: coal.documentId, locale: "ru" }).update({ name: "New variant" });
      await approve(coal);
      const reply = await send(restore, { rejected: true });
      assert.match(reply, /зміни.*нов.*позиц/iu);
      assert.doesNotMatch(reply, /не знайдено|privateTerms|purchasePrice|variantKey/);
      assert.equal((await read()).body.proposal, undefined);
      assert.deepEqual(await app.f.stock(coal), Array(4).fill(19));
      return;
    }
    assert.match(await send(mode === "add" ? link : restore), /пропозицію/);
    const { proposal } = (await read()).body;
    assert.equal(proposal.totalKop, mode === "add" ? 186800 : 141800);
    const sku = mode === "add" ? other : coal;
    assert.deepEqual(await app.f.stock(sku), Array(4).fill(19));
    await accept(proposal);
    await accept(proposal);
    assert.deepEqual(await app.f.stock(sku), Array(4).fill(18));
  });
}

test("a numeric article proposes the quoted checkout price and reserves only once after acceptance", async (t) => {
  const { order, other, read, accept } = await confirmed(false);
  const send = await staffInbox(t, order);
  const command = "🛒 " + other.odId + " ✖️ 2";
  await send(command, { from: 502, rejected: true });
  assert.equal((await read()).body.proposal, undefined);
  assert.match(await send(command), /пропозицію/);
  const { proposal } = (await read()).body;
  assert.equal(proposal.totalKop, 231800);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  await accept(proposal);
  await accept(proposal);
  const lines = await app.f.storedItems(order);
  assert.equal(lines.at(-1).quantity, 2);
  assert.equal(lines.at(-1).compositeId, other.compositeId);
  assert.equal(lines.at(-1).price, 500);
  assert.equal(lines.at(-1).discount, 10);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(17));
});

const translationOf = (product) => app.f.products().where({ document_id: product.documentId, locale: "ru" })
  .whereNotNull("published_at");

async function duringRepublish(product, commit, action) {
  const uid = "api::product.product";
  const table = app.strapi.db.metadata.get(uid).tableName;
  const previous = await translationOf(product).first();
  return behindRowLock(async (trx) => {
    await app.strapi.documents(uid).publish({ documentId: product.documentId, locale: "ru" });
    const current = translationOf(product).transacting(trx);
    assert.notEqual((await current.clone().first()).id, previous.id);
    assert.equal(await current.update({ od_id: previous.od_id, number_of: previous.number_of }), 1);
  }, action, commit, table);
}

for (const commit of [true, false]) {
  for (const mode of ["article", "link", "restore"]) {
    test(`buyer approval during translation republish: ${mode}, commit ${commit}`, rowLocks, async (t) => {
      const { order, other, coal, read, decide, accept, position, remove, staff } = await confirmed(false);
      const send = await staffInbox(t, order);
      const restoring = mode === "restore";
      const product = restoring ? coal : other;
      if (restoring) {
        await accept((await remove(coal)).proposal);
        await app.strapi.db.settleTransactionHooks();
      } else {
        assert.equal(await translationOf(other).update({ od_id: null }), 1);
      }
      const commands = {
        article: "🛒 " + other.odId + " ✖️ 2",
        link: "➕ https://hookahstore.com.ua/uk/accessory/type/brand/" + other.compositeId + " ✖️ 2",
        restore: "➕ " + position(coal) + " x1",
      };
      assert.match(await send(commands[mode]), /пропозицію/);
      const { revision, proposal } = (await read()).body;
      assert.equal(proposal.totalKop, restoring ? 141800 : 238800);
      const response = await duringRepublish(product, commit, () => decide(proposal));
      if (commit) {
        assert.equal(response.status, 503);
        assert.equal(response.body.error, "STOCK_BUSY");
        const pending = (await read()).body;
        assert.equal(pending.revision, revision);
        assert.deepEqual(pending.proposal, proposal);
        assert.equal(await staff(), "pending");
        assert.deepEqual(await app.f.stock(product), Array(4).fill(19));
        await accept(proposal);
      } else {
        assert.equal(response.status, 200);
        assert.equal(response.body.outcome.accepted, true);
      }
      await accept(proposal);
      const after = (await read()).body;
      assert.equal(after.revision, revision + 1);
      assert.equal(after.proposal, undefined);
      assert.equal(after.money.totalKop, proposal.totalKop);
      assert.equal(await app.f.statusOf(order), CONFIRMED);
      assert.deepEqual(await app.f.stock(product), Array(4).fill(restoring ? 18 : 17));
    });
  }
}

test("retrying after translation republish rechecks the buyer, price and available quantity", rowLocks, async () => {
  const { other, read, propose, decide, snapshot } = await confirmed(false);
  const { proposal } = await propose("add", [{ odId: other.odId, quantity: 2 }]);
  assert.equal(proposal.totalKop, 231800);
  const busy = await duringRepublish(other, true, () => decide(proposal));
  assert.equal(busy.body.error, "STOCK_BUSY");
  assert.equal((await decide(proposal, "accept", await app.account())).status, 403);
  await app.f.products().where({ document_id: other.documentId }).update({ price: 600 });
  await stale(decide(proposal));
  const repriced = (await read()).body.proposal;
  assert.equal(repriced.revision, proposal.revision + 1);
  assert.notEqual(repriced.proposalId, proposal.proposalId);
  assert.equal(repriced.unavailable, false);
  assert.equal(repriced.totalKop, 249800);
  await stale(decide(proposal));
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  await app.f.setStock(other, 1);
  await stale(decide(repriced));
  const blocked = (await read()).body.proposal;
  assert.equal(blocked.unavailable, true);
  assert.equal(blocked.revision, repriced.revision + 1);
  assert.equal(await snapshot(2), null);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(1));
});

test("reopening during translation republish can retry the original reservation", rowLocks, async () => {
  const { order, coal, other, status, read } = await confirmed(false);
  await status(CANCELLED);
  const { revision } = (await read()).body;
  const reopen = () => status(CONFIRMED);
  await assert.rejects(duringRepublish(coal, true, reopen), { details: { code: "STOCK_BUSY" } });
  assert.equal((await read()).body.revision, revision);
  assert.equal(await app.f.statusOf(order), CANCELLED);
  assert.equal(await app.f.isReserved(order), false);
  for (const product of [coal, other]) assert.deepEqual(await app.f.stock(product), Array(4).fill(20));
  await reopen();
  assert.equal((await read()).body.revision, revision + 1);
  assert.equal(await app.f.isReserved(order), true);
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
});

test("a numeric article keeps the translated variant through removal and restoration", async (t) => {
  const { order, other, read, accept, propose } = await confirmed(false);
  const send = await staffInbox(t, order);
  assert.equal(await translationOf(other).update({ od_id: null }), 1);
  assert.match(await send("🛒 " + other.odId + " ✖️ 2"), /пропозицію/);
  const { proposal } = (await read()).body;
  assert.equal(proposal.totalKop, 238800);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  await accept(proposal);
  await accept(proposal);
  const position = (await app.f.storedItems(order)).at(-1).lineId;
  const lines = [{ position, quantity: 2 }];
  await accept((await propose("remove", lines, "client_refused")).proposal);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  const restored = await propose("restore", lines);
  assert.equal(restored.outcome, "proposed");
  await accept(restored.proposal);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(17));
});

for (const republish of [false, true]) {
  test("a numeric article waits for a translation without an article, republish " + republish, rowLocks, async (t) => {
    const { order, other, read } = await confirmed(false);
    const send = await staffInbox(t, order);
    const uid = "api::product.product";
    const table = app.strapi.db.metadata.get(uid).tableName;
    const { id } = await translationOf(other).first();
    assert.equal(await translationOf(other).update({ od_id: null }), 1);
    const reply = await behindRowLock(async (trx) => {
      if (republish) {
        await app.strapi.documents(uid).publish({ documentId: other.documentId, locale: "ru" });
        assert.notEqual((await translationOf(other).transacting(trx).first()).id, id);
      }
      assert.equal(await translationOf(other).transacting(trx).update({ od_id: null, number_of: 0 }), 1);
    }, () => send("🛒 " + other.odId), true, table);
    assert.match(reply, /недостатньо|повтори/iu);
    assert.equal((await read()).body.proposal, undefined);
    assert.deepEqual((await app.f.stock(other)).sort(), [0, 19, 19, 19]);
  });
}

test("an article cannot switch to a different owner during a row wait", rowLocks, async (t) => {
  const { order, other, coal, read } = await confirmed(false);
  const send = await staffInbox(t, order);
  const table = app.strapi.db.metadata.get("api::product.product").tableName;
  const reply = await behindRowLock(async (trx) => {
    await trx(table).where({ document_id: other.documentId }).update({ od_id: null });
    await trx(table).where({ document_id: coal.documentId }).update({ od_id: other.odId });
  }, () => send("🛒 " + other.odId), true, table);
  assert.match(reply, /повтори/iu);
  assert.equal((await read()).body.proposal, undefined);
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
});

test("a changed variant cannot consume stock using an earlier numeric article approval", async (t) => {
  const { order, other, read, approve, decide, snapshot } = await confirmed(false);
  const send = await staffInbox(t, order);
  assert.match(await send("🛒 " + other.odId), /пропозицію/);
  const { proposal } = (await read()).body;
  await app.f.products().where({ document_id: other.documentId, locale: "ru" }).update({ name: "Different variant" });
  await approve(other);
  assert.equal((await decide(proposal)).status, 409);
  assert.notEqual((await read()).body.proposal.proposalId, proposal.proposalId);
  assert.equal(await snapshot(2), null);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
});

test("reopening restores agreed quantities even when separate additions exceed one command limit", async (t) => {
  const { order, other, read, accept, status } = await confirmed(false);
  const send = await staffInbox(t, order);
  await app.f.setStock(other, 25);
  assert.match(await send("🛒 " + other.odId + " ✖️ 20"), /пропозицію/);
  await accept((await read()).body.proposal);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(5));
  await status(CANCELLED);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(26));
  await status(CONFIRMED);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(5));
});

test("staff HTTP refuses manual shipment or completion without editing the post", async (t) => {
  const { order, remove, read, numbers } = await confirmed();
  const send = await staffInbox(t, order);
  const { proposal } = await remove();
  await app.strapi.db.settleTransactionHooks();
  await send("📦 sent", { rejected: true, expectedReplies: 0 });
  assert.equal(await app.f.statusOf(order), CONFIRMED);
  assert.equal((await read()).body.proposal.proposalId, proposal.proposalId);
  for (const command of ["📦", "✅", "📦 " + numbers[0]]) {
    const reply = await send(command, { rejected: true });
    assert.match(reply, /погод|пропозиці/iu);
    assert.match(reply, /помилков.*відхил/iu);
    assert.doesNotMatch(reply, /скасуй|відкрий знову/iu);
    assert.doesNotMatch(reply, /privateTerms|purchasePrice|Buyer|\+380|9900000/);
    assert.equal(await app.f.statusOf(order), CONFIRMED);
    assert.equal((await read()).body.proposal.proposalId, proposal.proposalId);
  }
});

test("staff HTTP explains that a declined change does not resolve a shortage", async (t) => {
  const { order, shortage, decide } = await confirmed();
  const send = await staffInbox(t, order);
  const { proposal } = await shortage();
  assert.equal((await decide(proposal, "decline")).status, 200);
  await app.strapi.db.settleTransactionHooks();
  const reply = await send("📦", { rejected: true });
  assert.match(reply, /нестач.*погод/iu);
  assert.doesNotMatch(reply, /скасуй|відкрий знову/iu);
  assert.equal(await app.f.statusOf(order), CONFIRMED);
});

for (const state of ["tracked", "shipped"]) {
  test("staff HTTP refuses supplier stock writes for a sale that is " + state, async (t) => {
    const { order, other, coal, read, position, numbers, track, status } = await confirmed();
    const send = await staffInbox(t, order);
    if (state === "tracked") assert.equal((await track(numbers[0])).outcome, "tracking");
    else await status(SHIPPED);
    await app.strapi.db.settleTransactionHooks();
    for (const text of ["🚫 " + position(other) + " x1", "🚫"]) {
      const reply = await send(text, { rejected: true });
      if (state === "tracked") assert.match(reply, /ТТН.*зніми/iu);
      else {
        assert.match(reply, /відправ/iu);
        assert.doesNotMatch(reply, /ТТН/);
      }
      assert.equal((await read()).body.proposal, undefined);
      assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
      assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
      assert.equal(await app.f.statusOf(order), state === "tracked" ? CONFIRMED : SHIPPED);
    }
    await status(CANCELLED);
    assert.deepEqual(await app.f.stock(other), Array(4).fill(20));
  });
}

test("staff HTTP explains a completed sale without suggesting tracking correction", async (t) => {
  const { order, status, coal, position, read } = await confirmed();
  const send = await staffInbox(t, order);
  await status(DONE);
  await app.strapi.db.settleTransactionHooks();
  for (const text of ["➖ " + position(coal) + " x1", "🚫"]) {
    const reply = await send(text, { rejected: true });
    assert.match(reply, /виконано|завершено/iu);
    assert.doesNotMatch(reply, /ТТН|відправ|зніми|нову пропозицію/iu);
    assert.equal((await read()).body.proposal, undefined);
    assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
    assert.equal(await app.f.statusOf(order), DONE);
  }
});

async function paymentDesk({ order, read }) {
  const manager = await adminClient(app.strapi, app.url);
  return async (kind, amountKop, packingKop) => {
    const result = await manager("POST", "/customers/order-money", {
      documentId: order.documentId,
      ...(kind && { expectedRevision: (await read()).body.revision, actionId: "payment-" + ++serial, kind, amountKop, packingKop }),
    });
    assert.equal(result.status, 200);
    return result.body.data.money;
  };
}

async function payPart(sale) {
  const record = await paymentDesk(sale);
  assert.equal((await record("payment", 5105)).paidKop, 5105);
}

function reportFor(id) {
  const sheet = createPricedSheet(app.strapi);
  return async (...columns) => {
    await syncOrderToSheet(app.strapi, sheet.client, id);
    return columns.map((column) => sheet.cell(SHEET.income, column + "2"));
  };
}

test("staff delivery loss and its reversal leave an outstanding proposal and buyer history intact", async (t) => {
  const { order, remove, read, accept } = await confirmed("cost");
  const send = await staffInbox(t, order);
  const { proposal } = await remove();
  await app.strapi.db.settleTransactionHooks();
  const buyer = (await read()).body;
  assert.equal(buyer.proposal.proposalId, proposal.proposalId);
  const rows = (uid) => app.strapi.db.query(uid).findMany({ where: { orderDocumentId: order.documentId }, orderBy: { id: "asc" } });
  const state = async () => [
    await rows(EVENT), await rows(PROPOSAL), await rows("api::order-payment-entry.order-payment-entry"),
    (await read()).body,
  ];
  const before = await state();
  assert.match(await send("↩️ 180"), /180 грн/);
  const saved = await app.f.orderRow(order);
  assert.equal(saved.delivery_loss, 180);
  assert.ok(saved.delivery_loss_changed_at);
  assert.deepEqual(await state(), before);
  await send("↩️ ні", { expectedReplies: 0 });
  assert.equal((await app.f.orderRow(order)).delivery_loss, null);
  assert.deepEqual(await state(), before);
  await accept(proposal);
  assert.equal((await read()).body.money.totalKop, 105900);
});

test("staff delivery loss shares the post with exact payments, returns and cancellation reminders", async (t) => {
  const { postsOf } = await import("../src/order-telegram/posts.js");
  const sale = await confirmed();
  const send = await staffInbox(t, sale.order);
  const header = async () => (await postsOf(app.strapi, sale.id))[0].header;
  await payPart(sale);
  await send("📦", { expectedReplies: 0 });
  assert.match(await send("❌"), /51\.05 грн.*↩️/su);
  await send("↩️ 180");
  assert.match(await header(), /повернути 51\.05 грн.*↩️.*180 грн/u);
  assert.match(await send("💸"), /51\.05 грн/);
  assert.match(await header(), /повернено 51\.05 грн.*↩️.*180 грн/u);
  assert.equal((await sale.read()).body.money.netReceivedKop, 0);
});

test("cancelling after a partial payment warns staff about the precise amount still held", async (t) => {
  const sale = await confirmed();
  const send = await staffInbox(t, sale.order);
  await payPart(sale);
  assert.match(await send("❌"), /51\.05 грн/);
  assert.match(await send("💳", { rejected: true }), /скасован/iu);
  assert.match(await send("💸 52", { rejected: true }), /51\.05 грн/);
  assert.match(await send("💸"), /51\.05 грн/);
  assert.equal((await sale.read()).body.money.netReceivedKop, 0);
});

test("confirmed COD positions count once on repeat and completion, without charging an earlier payment twice", async () => {
  const sale = await confirmed();
  const { id, position, numbers, track, read, coal, other, pod, draft } = sale;
  await payPart(sale);
  assert.equal((await track("1/2 " + numbers[0] + ":" + position(other))).outcome, "tracking");
  assert.equal((await track("2/2 " + numbers[1] + ":" + [position(coal), position(pod)].join(","))).outcome, "tracking");
  await observe(id, [9, 5]);
  await observe(id, [9, 5]);
  const first = (await read()).body.money;
  assert.equal(first.paidKop, 45000);
  assert.equal(first.dueKop, 95200);
  assert.equal(await observe(id, [9, 9]), "done");
  const final = (await read()).body.money;
  assert.equal(final.paidKop, 140200);
  assert.equal(final.dueKop, 0);
  assert.equal((await draft.submit()).receipt.totalKop, 140200);
});

test("a confirmed COD collection survives rollback of shipping and a later reporting run while tracking is off", async () => {
  const { id, order, position, numbers, track, read, coal, other, pod } = await confirmed();
  const { strapi, f } = app;
  assert.equal((await track("1/2 " + numbers[0] + ":" + position(other))).outcome, "tracking");
  assert.equal((await track("2/2 " + numbers[1] + ":" + [position(coal), position(pod)].join(","))).outcome, "tracking");
  await f.orders().where({ id }).update({ stock_reserved: false });
  await f.setStock(coal, 0);
  assert.equal(await observe(id, [9, 5]), "failed");
  assert.equal((await read()).body.money.paidKop, 45000);
  await f.setStock(coal, 2);
  assert.equal(await observe(id, [9, 5]), "shipped");
  assert.equal((await read()).body.money.paidKop, 45000);
  const { documentId } = order;
  assert.equal(await strapi.db.query("api::order-payment-entry.order-payment-entry").count({
    where: { orderDocumentId: documentId, kind: "collection" },
  }), 1);
  const sheet = createPricedSheet(strapi);
  await syncOrderToSheet(strapi, sheet.client, id);
  assert.equal(sheet.cell(SHEET.income, "W2"), 78.5);
  await observe(id, [9, 9]);
  await syncOrderToSheet(strapi, sheet.client, id);
  assert.equal(sheet.cell(SHEET.income, "W2"), undefined);
  assert.equal((await read()).body.money.paidKop, 140200);
});

test("manual COD completion requests verification without recording a payment", async (t) => {
  const sale = await confirmed();
  const send = await staffInbox(t, sale.order);
  const record = await paymentDesk(sale);
  const report = reportFor(sale.id);
  const reply = await send("✅");
  assert.match(reply, /1402 грн.*💳/su);
  assert.equal(await app.f.statusOf(sale.order), DONE);
  const { money } = (await sale.read()).body;
  assert.equal(money.paidKop, 0);
  assert.equal(money.awaitingPaymentVerification, true);
  assert.equal((await record()).awaitingPaymentVerification, true);
  assert.deepEqual(await report("I", "AE"), ["Перевірити", 0]);
  await send("💳", { expectedReplies: 0 });
  const verified = (await sale.read()).body.money;
  assert.equal(verified.paidKop, 140200);
  assert.ok(!verified.awaitingPaymentVerification);
  assert.deepEqual(await report("I", "AE"), ["Так", 1402]);
});

test("a verified delivery with no payment method still needs manual reconciliation", async () => {
  const { id, numbers, track, read } = await confirmed(true, null);
  assert.equal((await track(numbers[0])).outcome, "tracking");
  assert.equal(await observe(id, [9]), "done");
  const { paymentMethod, money } = (await read()).body;
  assert.equal(paymentMethod, null);
  assert.equal(money.paidKop, 0);
  assert.equal(money.awaitingPaymentVerification, true);
  assert.deepEqual(await reportFor(id)("I", "AE"), ["Перевірити", 0]);
});

test("staff get the exact unresolved amount on manual completion without a payment method", async (t) => {
  const sale = await confirmed(true, null);
  const send = await staffInbox(t, sale.order);
  await payPart(sale);
  assert.match(await send("✅"), /1350\.95 грн.*💳/su);
  const { money } = (await sale.read()).body;
  assert.equal(money.paidKop, 5105);
  assert.equal(money.awaitingPaymentVerification, true);
});

test("a single full COD receipt without positions survives stock rollback and manual completion", async () => {
  const { id, order, numbers, track, read, coal, status } = await confirmed();
  const report = reportFor(id);
  assert.equal((await track(numbers[0])).outcome, "tracking");
  await app.f.orders().where({ id }).update({ stock_reserved: false });
  await app.f.setStock(coal, 0);
  assert.equal(await observe(id, [9]), "failed");
  assert.equal((await read()).body.money.paidKop, 140200);
  assert.equal(await observe(id, [9]), "failed");
  await app.f.setStock(coal, 2);
  await status(DONE);
  assert.deepEqual(await report("I", "W", "AB", "AE"), ["Так", undefined, 310, 1402]);
  const { money } = (await read()).body;
  assert.equal(money.dueKop, 0);
  assert.ok(!money.awaitingPaymentVerification);
  assert.equal(await app.strapi.db.query("api::order-payment-entry.order-payment-entry").count({
    where: { orderDocumentId: order.documentId, kind: "collection" },
  }), 1);
});

test("a fully returned advance does not reduce the first confirmed COD receipt or margin", async () => {
  const sale = await confirmed();
  const { id, numbers, track, read } = sale;
  const record = await paymentDesk(sale);
  const report = reportFor(id);
  await record("payment", 50000);
  await record("refund", 50000);
  assert.equal((await track(numbers[0])).outcome, "tracking");
  assert.equal(await observe(id, [9]), "done");
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.refundedKop, money.netReceivedKop, money.dueKop], [190200, 50000, 140200, 0]);
  assert.deepEqual(await report("I", "X", "AB", "AC", "AE", "AF"), ["Так", 500, 310, 0, 1902, 500]);
  assert.equal(await observe(id, [9]), "skipped");
  assert.equal((await record()).netReceivedKop, 140200);
});

test("an advance returned in installments leaves the full COD amount for the carrier", async () => {
  const sale = await confirmed();
  const { id, numbers, track, read } = sale;
  const record = await paymentDesk(sale);
  await record("payment", 50000);
  const remaining = await record("refund", 14975);
  await record("refund", 35025);
  await track(numbers[0]);
  assert.equal(await observe(id, [9]), "done");
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.refundedKop, money.netReceivedKop], [190200, 50000, 140200]);
  assert.deepEqual([remaining.netReceivedKop, remaining.collectibleKop], [35025, 105175]);
  assert.deepEqual(await reportFor(id)("AB", "AC", "AE", "AF"), [310, 0, 1902, 500]);
});

for (const goodsFirst of [true, false]) {
  test("a goods refund stays separate from a returned advance with " + (goodsFirst ? "goods" : "advance") + " first", async () => {
    const sale = await confirmed();
    const record = await paymentDesk(sale);
    await record("payment", 50000);
    const goods = () => record("refund", 14975, 0);
    const advance = () => record("refund", 35025);
    for (const refund of goodsFirst ? [goods, advance] : [advance, goods]) await refund();
    await sale.track(sale.numbers[0]);
    assert.equal(await observe(sale.id, [9]), "done");
    const { money } = (await sale.read()).body;
    assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [175225, 125225, 0]);
    assert.deepEqual(await reportFor(sale.id)("AB", "AC", "AD", "AE", "AF"), [160.25, 149.75, 0, 1752.25, 350.25]);
  });
}

test("explicit goods and packing refunds remain returns even before delivery", async () => {
  for (const packing of [0, 1605]) {
    const sale = await confirmed("cost");
    const record = await paymentDesk(sale);
    await record("payment", 50000);
    await record("refund", 50000, packing);
    await sale.track(sale.numbers[0]);
    assert.equal(await observe(sale.id, [9]), "done");
    const { money } = (await sale.read()).body;
    assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [132050, 82050, 0]);
    assert.deepEqual(await reportFor(sale.id)("AB", "AC", "AD", "AF"),
      [-271.5, (50000 - packing) / 100, packing / 100, 0]);
  }
});

async function firstParcel(sale, first) {
  const { id, numbers, position, track } = sale;
  assert.equal((await track("1/2 " + numbers[0] + ":" + position(first))).outcome, "tracking");
  assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
  assert.equal(await observe(id, [9, 5]), "shipped");
}

async function assignParcels({ track, numbers, position, coal, other, pod }, count = 2) {
  const groups = count === 3 ? [[other], [coal], [pod]] : [[other], [coal, pod]];
  for (const [i, group] of groups.entries()) {
    numbers[i] ??= String(99000000000000 + ++serial);
    assert.equal((await track(`${i + 1}/${count} ${numbers[i]}:${group.map(position)}`)).outcome, "tracking");
  }
}

async function swapWaybills({ confirm, track, numbers, position, coal, other, pod }, count = 2) {
  await confirm("remove 1");
  await confirm("remove 2");
  const second = count === 3 ? [coal] : [coal, pod];
  assert.equal((await track(`1/${count} ${numbers[1]}:${second.map(position)}`)).outcome, "tracking");
  assert.equal((await track(`2/${count} ${numbers[0]}:${position(other)}`)).outcome, "tracking");
}

const collections = async ({ order }) => (await app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
  where: { orderDocumentId: order.documentId, kind: "collection" }, orderBy: { id: "asc" },
})).map(({ amountKop }) => Number(amountKop));

for (const advance of [0, 45000]) {
  test("a known waybill replacing a returned receipt keeps its own COD amount after an advance of " + advance, async () => {
    const sale = await confirmed();
    const { id, numbers, position, coal, pod, confirm, read, draft } = sale;
    const record = await paymentDesk(sale);
    const { receipt } = await draft.submit();
    if (advance) await record("payment", advance);
    await assignParcels(sale);
    assert.equal(await observe(id, [9, 5]), "shipped");
    assert.equal(await observe(id, [105, 5]), "problem");
    await record("refund", 45000);
    await confirm("total 1");
    await confirm(`replace 1/1 ${numbers[1]}:${position(coal)},${position(pod)}`);
    assert.deepEqual(await reportFor(id)("W", "AC", "AE"), [-371.5, 450, 450]);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), advance ? [95200] : [45000, 95200]);
    const { money } = (await read()).body;
    assert.deepEqual([money.paidKop, money.refundedKop, money.netReceivedKop, money.collectibleKop], [140200, 45000, 95200, 0]);
    assert.deepEqual(await reportFor(id)("G", "I", "W", "X", "AB", "AC", "AE", "AF"), [1402, "Так", undefined, 450, -140, 450, 1402, 0]);
    assert.deepEqual(await record(), money);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const advance of [0, 70000]) {
  test("a known waybill delivered halfway through a swap counts immediately after an advance of " + advance, async () => {
    const sale = await confirmed();
    const { id, numbers, track, position, coal, pod, other, confirm, read } = sale;
    if (advance) await (await paymentDesk(sale))("payment", advance);
    await assignParcels(sale);
    assert.equal(await observe(id, [9, 5]), "shipped");
    await confirm("remove 2");
    await confirm("remove 1");
    assert.equal((await track(`1/2 ${numbers[1]}:${position(coal)},${position(pod)}`)).outcome, "tracking");
    const expected = advance ? [70200] : [45000, 95200];
    assert.equal(await observe(id, [9]), "problem");
    assert.deepEqual(await collections(sale), expected);
    const interim = (await read()).body;
    assert.deepEqual(await reportFor(id)("W", "AE"), [310, 1402]);
    assert.equal(await observe(id, [9]), "problem");
    assert.equal((await read()).body.revision, interim.revision);
    assert.equal((await track(`2/2 ${numbers[0]}:${position(other)}`)).outcome, "tracking");
    assert.equal(await observe(id, [9, 9]), "done");
    assert.deepEqual(await collections(sale), expected);
    assert.equal((await read()).body.money.collectibleKop, 0);
  });
}

test("a known third waybill collects only its own goods before the second arrives", async () => {
  const sale = await confirmed();
  const { id, numbers, position, pod, confirm, read } = sale;
  const record = await paymentDesk(sale);
  const report = reportFor(id);
  await assignParcels(sale, 3);
  assert.equal(await observe(id, [9, 5, 5]), "shipped");
  assert.equal(await observe(id, [105, 5, 5]), "problem");
  await record("refund", 45000);
  await confirm("total 2");
  await confirm(`replace 1/2 ${numbers[2]}:${position(pod)}`);
  assert.equal(await observe(id, [9, 5]), "waiting");
  assert.deepEqual(await collections(sale), [45000, 25000]);
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [70000, 25000, 70200]);
  assert.deepEqual(await report("I", "W", "X", "AC", "AE", "AF"), ["Частково", -221.5, 450, 450, 700, 0]);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.deepEqual(await collections(sale), [45000, 25000, 70200]);
  assert.equal((await record()).netReceivedKop, 95200);
  assert.deepEqual(await report("I", "W", "AB", "AC", "AE"), ["Так", undefined, -140, 450, 1402]);
});

for (const [first, assigned] of [[5, true], [1, true], [5, false]]) {
  test("a smaller set of unallocated labels cannot imply receipt after a return, first " + first + ", assigned " + assigned, async () => {
    const sale = await confirmed();
    const { id, order, position, numbers, track, other, confirm, read, status, handoffs } = sale;
    await status(SHIPPED);
    await track("1/2 " + numbers[0]);
    await track("2/2 " + numbers[1] + (assigned ? ":" + position(other) : ""));
    assert.equal(await observe(id, [first, 105]), "problem");
    const before = (await read()).body;
    await confirm("total 1");
    assert.equal(await handoffs(), Number(first === 5));
    assert.deepEqual((await read()).body.timeline, before.timeline);
    assert.deepEqual(await collections(sale), []);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), []);
    assert.equal((await read()).body.money.awaitingPaymentVerification, true);
    assert.deepEqual(await reportFor(id)("G", "I", "W", "AE"), [1402, "Перевірити", undefined, 0]);
    const events = await app.strapi.db.query(EVENT).findMany({
      where: { orderDocumentId: order.documentId, kind: "parcelReceipt" }, select: ["receipt"],
    });
    assert.equal(events.length, 1);
    const { parcels, positions, pending } = events[0].receipt;
    assert.equal(parcels.length, 1);
    assert.deepEqual(positions, []);
    assert.deepEqual(pending.map((parcel) => parcel.positions), [assigned ? [position(other)] : []]);
    assert.ok(pending[0].uncertain);
    const detail = JSON.stringify((await read()).body);
    for (const parcel of [...parcels, ...pending]) assert.ok(!detail.includes(parcel.reference));
    for (const number of numbers) assert.ok(!JSON.stringify(events).includes(number));
  });
}

test("a return alone does not verify handoff or release a dispatch hold after removing its label", async () => {
  const sale = await confirmed();
  const { id, numbers, track, confirm, read, shortage, overlap, handoffs, status, staff } = sale;
  await shortage();
  await overlap();
  assert.equal(await observe(id, [1, 105]), "problem");
  await confirm("total 1");
  assert.equal(await handoffs(), 0);
  assert.equal(await staff(), "reconcileShortage");
  assert.equal((await track("replace 1/1 " + numbers[1])).outcome, "rejected");
  await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  assert.deepEqual(await collections(sale), []);
  assert.doesNotMatch(JSON.stringify((await read()).body), /parcelAllocation|handoff|carrierMovement/);
});

test("a removed return cannot release the hold on an older optional proposal", async () => {
  const { id, remove, confirm, overlap, handoffs, status } = await confirmed();
  const { proposal } = await remove();
  await overlap();
  await app.f.db("order_proposals").where({ proposal_id: proposal.proposalId }).decrement("revision");
  assert.equal(await observe(id, [1, 105]), "problem");
  await confirm("total 1");
  assert.equal(await handoffs(), 0);
  await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
});

for (const [label, codes, reassign] of [
  ["no observation", null, false],
  ["two created labels", [1, 1], false],
  ["a moving sibling", [5, 1], false],
  ["explicit reassignment", [1, 1], true],
]) {
  test("discarding planned goods requires proof of their delivery after " + label, async () => {
    const sale = await confirmed();
    const { id, track, numbers, position, other, confirm, handoffs, status, read } = sale;
    if (codes) await status(SHIPPED);
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track(`2/2 ${numbers[1]}:${position(other)}`)).outcome, "tracking");
    if (codes) assert.equal(await observe(id, codes), "waiting");
    if (!codes) await confirm("remove 2");
    await confirm("total 1");
    assert.equal(await handoffs(), Number(codes?.[0] === 5));
    if (reassign) assert.equal((await track("1/1 " + numbers[0] + ":1-3")).outcome, "tracking");
    assert.deepEqual(await collections(sale), []);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), reassign ? [140200] : []);
    assert.equal((await read()).body.money.awaitingPaymentVerification, !reassign);
    assert.deepEqual(await reportFor(id)("I", "AE"), reassign ? ["Так", 1402] : ["Перевірити", 0]);
  });
}

test("discarding planned goods on the only unused label permits a full relabel", async () => {
  const sale = await confirmed();
  const { id, track, numbers, confirm, handoffs } = sale;
  assert.equal((await track("1/1 " + numbers[0] + ":1-3")).outcome, "tracking");
  assert.equal(await observe(id, [1]), "waiting");
  await confirm("remove 1");
  assert.equal(await handoffs(), 0);
  assert.equal((await track("1/1 " + numbers[1])).outcome, "tracking");
  assert.equal(await observe(id, [9]), "done");
  assert.deepEqual(await collections(sale), [140200]);
});

for (const remaining of [false, true]) {
  test("approved removal excludes only discarded goods outside the sale, another line remains " + remaining, async () => {
    const sale = await confirmed();
    const { id, track, numbers, position, coal, other, propose, accept, confirm, handoffs, read, draft } = sale;
    const { receipt } = await draft.submit();
    const assigned = remaining ? [coal, other] : [coal];
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track(`2/2 ${numbers[1]}:${assigned.map(position)}`)).outcome, "tracking");
    assert.equal(await observe(id, [1, 105]), "problem");
    await confirm("remove 2");
    await confirm("remove 1");
    assert.equal(await handoffs(), 0);
    const { proposal } = await propose("remove", [{ position: position(coal), quantity: 2 }], "client_refused");
    await accept(proposal);
    assert.equal((await read()).body.money.totalKop, 70000);
    assert.equal((await track(String(99000000000000 + ++serial))).outcome, "tracking");
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), remaining ? [] : [70000]);
    assert.deepEqual(await reportFor(id)("G", "I", "AE"), remaining ? [700, "Перевірити", 0] : [700, "Так", 700]);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const [label, phone, next] of [
  ["an unknown status", undefined, [5, 111]],
  ["an outage with no phone", "", null],
  ["an outage with a masked phone", "************", null],
]) {
  test("earlier movement of a discarded label still prevents implicit collection after " + label, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm, handoffs, read, order } = sale;
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
    assert.equal(await observe(id, [5, 5], phone), phone == null ? "shipped" : "problem");
    const before = (await read()).body;
    for (let i = 0; i < 2; i++) assert.equal(await observe(id, next), "problem");
    const after = (await read()).body;
    assert.deepEqual(after.timeline, before.timeline);
    assert.equal(after.revision, before.revision);
    assert.doesNotMatch(JSON.stringify(after), /earlierMovement|parcelKey|parcelAllocation/);
    if (phone != null) {
      assert.equal(after.parcels.length, 2);
      assert.equal(after.progress.delivered, null);
      assert.ok(after.parcels.every((parcel) => parcel.stage === "pending" && !parcel.ttn));
      assert.equal((await track("verify 2 " + numbers[1])).outcome, "rejected");
      assert.equal(await app.f.statusOf(order), CONFIRMED);
    }
    await confirm("total 1");
    assert.equal(await handoffs(), Number(phone == null));
    assert.deepEqual(await collections(sale), []);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), []);
    assert.equal((await read()).body.money.awaitingPaymentVerification, true);
  });
}

async function correctSurname({ order, read }) {
  const { revision } = (await read()).body;
  const updated = await app.f.updateOrder(order, { lastName: "Corrected", revision });
  await app.strapi.db.settleTransactionHooks();
  assert.equal(updated.lastName, "Corrected");
  const { parcels, trackingCheckedAt } = (await read()).body;
  assert.equal(trackingCheckedAt, null);
  assert.equal(parcels.length, 2);
  assert.ok(parcels.every((parcel) => parcel.stage === "pending" && !parcel.ttn));
}

for (const [label, first, replies, collect = false] of [
  ["a returned sibling", [5, 105], []],
  ["a permanent return across polls", [1, 105], [[1, 105], [1, 105]]],
  ["a moving sibling", [5, 5], []],
  ["two outages after transit", [5, 5], [null, null]],
  ["two outages after delivery to the previous recipient", [5, 9], [null, null]],
  ["an unknown status after transit", [5, 5], [[5, 111]]],
  ["two outages with an unused label", [5, 1], [null, null], true],
]) {
  test(`a surname correction ${collect ? "allows" : "blocks"} full COD collection after ${label}`, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm, status, read, handoffs } = sale;
    await status(SHIPPED);
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
    assert.equal(await observe(id, first), first[1] === 105 ? "problem" : "waiting");
    await correctSurname(sale);
    for (const codes of replies) assert.equal(await observe(id, codes), "problem");
    const detail = (await read()).body;
    assert.equal(detail.parcels[1].stage, "pending");
    assert.equal(detail.parcels[1].ttn, undefined);
    assert.doesNotMatch(JSON.stringify(detail), /earlierMovement|parcelKey|lastVerified|parcelAllocation/);
    await confirm("total 1");
    assert.equal(await handoffs(), Number(first[0] === 5));
    assert.deepEqual(await collections(sale), []);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), collect ? [140200] : []);
    const { money } = (await read()).body;
    assert.equal(money.awaitingPaymentVerification, !collect);
    assert.equal(money.refundedKop, 0);
    assert.deepEqual(await reportFor(id)("I", "AE"), collect ? ["Так", 1402] : ["Перевірити", 0]);
  });
}

for (const returned of [true, false]) {
  test("a surname correction clears only the verified name conflict, other parcel returned " + returned, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm, handoffs, read } = sale;
    const carrier = { recipientNames: ["Buyer Corrected", "Buyer Corrected"] };
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
    assert.equal(await observe(id, [5, returned ? 105 : 5], undefined, carrier), "problem");
    assert.equal(await handoffs(), 0);
    await correctSurname(sale);
    assert.equal(await observe(id, null), "problem");
    assert.equal(await handoffs(), 0);
    if (returned) {
      assert.equal(await observe(id, [5, 1], undefined, carrier), "problem");
      assert.deepEqual((await read()).body.parcels.map(({ stage }) => stage), ["accepted", "pending"]);
    }
    await confirm("total 1");
    assert.equal(await handoffs(), Number(returned));
    assert.equal(await observe(id, [9], undefined, carrier), "done");
    assert.deepEqual(await collections(sale), returned ? [] : [140200]);
    assert.equal((await read()).body.money.awaitingPaymentVerification, returned);
  });
}

for (const conflict of [false, true]) {
  test("a surname correction keeps earlier transit private across retries, later conflict " + conflict, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm, handoffs, read } = sale;
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
    assert.equal(await observe(id, [1, 5], "************"), "problem");
    assert.equal(await observe(id, null), "problem");
    await correctSurname(sale);
    if (conflict) {
      const recipientNames = ["Buyer Corrected", "Buyer Example"];
      assert.equal(await observe(id, [1, 5], undefined, { recipientNames }), "problem");
    }
    assert.equal(await observe(id, null), "problem");
    const detail = (await read()).body;
    assert.equal(detail.progress.delivered, null);
    assert.equal(detail.parcels[1].stage, "pending");
    assert.ok(!JSON.stringify(detail).includes(numbers[1]));
    assert.equal((await track("verify 2 " + numbers[1])).outcome, "rejected");
    await confirm("total 1");
    assert.equal(await handoffs(), 0);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), []);
  });
}

test("a stale reply and a mismatched recipient cannot establish earlier movement", async () => {
  const sale = await confirmed();
  const { id, numbers, track, confirm, handoffs } = sale;
  assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
  assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
  assert.equal(await observe(id, [5, 5], "", {
    beforeReply: () => confirm("replace 1/2 " + String(99000000000000 + ++serial)),
  }), "stale");
  assert.equal(await observe(id, [5, 5], "380501111111"), "problem");
  assert.equal(await observe(id, null), "problem");
  await confirm("total 1");
  await confirm("replace 1/1 " + numbers[0]);
  assert.equal(await handoffs(), 0);
  assert.equal(await observe(id, [9]), "done");
  assert.deepEqual(await collections(sale), [140200]);
});

for (const code of [1, 2, 3, 111]) {
  test("a discarded label with no earlier movement does not block implicit collection for code " + code, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm } = sale;
    assert.equal((await track("1/2 " + numbers[0])).outcome, "tracking");
    assert.equal((await track("2/2 " + numbers[1])).outcome, "tracking");
    assert.equal(await observe(id, [5, code], ""), "problem");
    if (code === 1) {
      assert.equal(await observe(id, null), "problem");
      assert.equal(await observe(id, null), "problem");
    }
    await confirm("total 1");
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), [140200]);
  });
}

for (const replace of [true, false]) {
  test("earlier movement after an outage follows a single correction only with replace " + replace, async () => {
    const sale = await confirmed();
    const { id, numbers, track, confirm, handoffs } = sale;
    assert.equal((await track(numbers[0])).outcome, "tracking");
    assert.equal(await observe(id, [5], ""), "problem");
    assert.equal(await observe(id, null), "problem");
    if (replace) await confirm("replace 1/1 " + numbers[1]);
    else {
      await confirm("remove 1");
      assert.equal((await track(numbers[1])).outcome, "tracking");
    }
    assert.equal(await handoffs(), 0);
    assert.equal(await observe(id, [9]), "done");
    assert.deepEqual(await collections(sale), replace ? [140200] : []);
  });
}

test("discarding an unused label does not block a genuine full receipt without positions", async () => {
  const sale = await confirmed();
  const { id, numbers, track, confirm } = sale;
  await track("1/2 " + numbers[0]);
  await track("2/2 " + numbers[1]);
  assert.equal(await observe(id, [5, 1]), "waiting");
  await confirm("total 1");
  assert.equal(await observe(id, [9]), "done");
  assert.deepEqual(await collections(sale), [140200]);
});

for (const reassigned of [false, true]) {
  test("a discarded return needs a confirmed assignment before a new label covers its goods, reassigned " + reassigned, async () => {
    const sale = await confirmed();
    const { id, numbers, position, track, confirm, other, read } = sale;
    const contents = ":" + position(other);
    await track("1/2 " + numbers[0]);
    await track("2/2 " + numbers[1] + contents);
    assert.equal(await observe(id, [1, 105]), "problem");
    await confirm("remove 2");
    const label = "2/2 " + String(99000000000000 + ++serial);
    assert.equal((await track(label + (reassigned ? contents : ""))).outcome, "tracking");
    assert.equal(await observe(id, [9, 9]), "done");
    assert.deepEqual(await collections(sale), reassigned ? [140200] : []);
    assert.equal((await read()).body.money.awaitingPaymentVerification, !reassigned);
  });
}

test("positions entered after a partial delivery do not count as a prior payment", async () => {
  const sale = await confirmed();
  const { id, numbers, track, position, coal, pod, other } = sale;
  await track("1/2 " + numbers[0]);
  await track(`2/2 ${numbers[1]}:${position(coal)},${position(pod)}`);
  assert.equal(await observe(id, [9, 5]), "shipped");
  assert.equal((await track("1/2 " + numbers[0] + ":" + position(other))).outcome, "tracking");
  assert.deepEqual(await collections(sale), []);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.deepEqual(await collections(sale), [140200]);
});

for (const [method, issued, listed = true] of [
  ["cod", false], ["transfer", false], ["cod", true], ["cod", false, false], ["cod", true, false],
]) {
  test(`two active labels keep distinct ${method} receipts, issued before reuse ${issued}, list supplied ${listed}`, async () => {
    const sale = await confirmed(true, method);
    const { id, numbers: [a, b], track, confirm, other, coal, pod, position, read } = sale;
    const cod = method === "cod";
    if (!cod) await (await paymentDesk(sale))("payment", 70200);
    const first = cod ? [other] : [other, pod];
    assert.equal((await track(`1/2 ${b}:${first.map(position)}`)).outcome, "tracking");
    assert.equal(await observe(id, [5]), "problem");
    await confirm("replace 1/2 " + a);
    if (issued) {
      assert.equal(await observe(id, [9]), "problem");
      assert.deepEqual(await collections(sale), [45000]);
    }
    const contents = cod ? [coal, pod] : [coal];
    assert.equal((await track(`2/2 ${b}` + (listed ? ":" + contents.map(position) : ""))).outcome, "tracking");
    assert.equal(await observe(id, cod ? [9, 5] : [5, 9]), "shipped");
    assert.deepEqual(await collections(sale), cod ? [45000] : []);
    assert.deepEqual(await reportFor(id)("W", "AE"), cod ? [78.5, 450] : [81.5, 702]);
    assert.equal(await observe(id, [9, 9]), "done");
    assert.deepEqual(await collections(sale), cod ? [45000, 95200] : []);
    assert.equal((await read()).body.money.collectibleKop, cod ? 0 : 70000);
  });
}

for (const listed of [true, false]) {
  test("two active labels corrected between polls collect the balance once, list supplied " + listed, async () => {
    const sale = await confirmed();
    const { id, numbers: [a, b], track, confirm, other, coal, pod, position } = sale;
    assert.equal((await track(`1/3 ${a}:${position(coal)}`)).outcome, "tracking");
    assert.equal((await track(`2/3 ${b}:${position(other)}`)).outcome, "tracking");
    assert.equal(await observe(id, [9, 5]), "problem");
    assert.deepEqual(await collections(sale), [70200]);
    await confirm("replace 2/3 " + String(99000000000000 + ++serial));
    assert.equal((await track(`3/3 ${b}` + (listed ? ":" + position(pod) : ""))).outcome, "tracking");
    assert.equal(await observe(id, [9, 9, 9]), "done");
    assert.deepEqual(await collections(sale), [70200, 70000]);
  });
}

for (const restored of [true, false]) {
  test("two active labels with one list respect a removed parcel's contents, parcel restored " + restored, async () => {
    const sale = await confirmed();
    const { id, numbers: [a, c], track, confirm, coal, other, pod, position, read } = sale;
    const b = String(99000000000000 + ++serial);
    const total = restored ? 3 : 2;
    const first = `1/${total} ${a}:${position(coal)}`;
    assert.equal((await track(first)).outcome, "tracking");
    assert.equal((await track(`2/${total} ${c}:${position(pod)}`)).outcome, "tracking");
    await confirm("remove 1");
    await confirm(`replace 2/${total} ${b}:${position(other)}`);
    assert.equal((await track(`${restored ? 3 : 1}/${total} ${c}`)).outcome, "tracking");
    if (restored) assert.equal((await track(first)).outcome, "tracking");
    assert.equal(await observe(id, restored ? [9, 9, 9] : [9, 9]), "done");
    assert.deepEqual(await collections(sale), restored ? [140200] : [45000]);
    assert.equal((await read()).body.money.awaitingPaymentVerification, !restored);
  });
}

async function expectPartialCollection(sale, amountKop, margin) {
  const { id, read } = sale;
  assert.deepEqual(await collections(sale), []);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.deepEqual(await collections(sale), [amountKop]);
  const { money, revision } = (await read()).body;
  assert.deepEqual([money.paid, money.netReceivedKop, money.collectibleKop, money.awaitingPaymentVerification],
    [false, amountKop, 140200 - amountKop, true]);
  const staff = await paymentDesk(sale);
  assert.deepEqual(await staff(), money);
  assert.deepEqual(await reportFor(id)("G", "I", "W", "AE"), [1402, "Частково", margin, amountKop / 100]);
  assert.equal(await observe(id, [9, 9]), "skipped");
  assert.equal((await read()).body.revision, revision);
  assert.deepEqual(await collections(sale), [amountKop]);
}

for (const [remaining, amountKop, margin] of [["corrected", 25000, 150], ["original", 70000, 228.5]]) {
  test(`two active labels without lists keep the last assignment when only the ${remaining} label remains`, async () => {
    const sale = await confirmed();
    const { id, numbers: [first, original], track, confirm, status, position, pod, other } = sale;
    const corrected = String(99000000000000 + ++serial);
    await status(SHIPPED);
    assert.equal((await track(`1/3 ${first}:${position(pod)}`)).outcome, "tracking");
    assert.equal((await track(`2/3 ${original}:${position(other)}`)).outcome, "tracking");
    assert.equal(await observe(id, [5, 1]), "problem");
    await confirm("replace 2/3 " + corrected);
    await confirm("remove 2");
    assert.equal((await track("2/3 " + corrected)).outcome, "tracking");
    assert.equal((await track("3/3 " + original)).outcome, "tracking");
    if (remaining === "original") await confirm("remove 2");
    await confirm("remove 3");
    if (remaining === "original") assert.equal((await track("2/3 " + original)).outcome, "tracking");
    await confirm("total 2");
    await expectPartialCollection(sale, amountKop, margin);
  });
}

test("two active labels without lists count the last assignment once when both arrive", async () => {
  const sale = await confirmed();
  const { id, numbers: [first, original], track, confirm, status, position, coal, other } = sale;
  const corrected = String(99000000000000 + ++serial);
  await status(SHIPPED);
  assert.equal((await track("1/3 " + first)).outcome, "tracking");
  assert.equal(await observe(id, [5]), "problem");
  assert.equal((await track(`3/3 ${original}:${position(coal)},${position(other)}`)).outcome, "tracking");
  await confirm("replace 3/3 " + corrected);
  await confirm("total 2");
  await confirm("remove 1");
  assert.equal((await track("1/2 " + corrected)).outcome, "tracking");
  assert.equal((await track("2/2 " + original)).outcome, "tracking");
  await expectPartialCollection(sale, 115200, 160);
});

async function reassignment() {
  const sale = await confirmed();
  await sale.status(SHIPPED);
  const add = async (slot, number, ...items) => {
    const list = items.length ? ":" + items.map(sale.position) : "";
    assert.equal((await sale.track(`${slot} ${number}${list}`)).outcome, "tracking");
  };
  return { ...sale, add, third: String(99000000000000 + ++serial) };
}

async function expectReassignment(sale, { before = [], amounts, due, margin, count = 2 }) {
  const { id, read } = sale;
  const delivered = Array(count).fill(9);
  assert.deepEqual(await collections(sale), before);
  assert.equal(await observe(id, delivered), "done");
  assert.deepEqual(await collections(sale), amounts);
  const { revision, money } = (await read()).body;
  assert.deepEqual([money.dueKop, money.collectibleKop, money.awaitingPaymentVerification], [due, due, due > 0]);
  const paid = 140200 - due;
  assert.deepEqual([money.paidKop, money.paid], [paid, !due]);
  const label = !paid ? "Перевірити" : due ? "Частково" : "Так";
  assert.deepEqual(await reportFor(id)("G", "I", "W", "AE"), [1402, label, margin, paid / 100]);
  assert.equal(await observe(id, delivered), "skipped");
  assert.equal((await read()).body.revision, revision);
  assert.deepEqual(await collections(sale), amounts);
}

for (const [scenario, code, held] of [
  ["other goods", 5, true], ["old list", 5, true], ["moving without a list", 5, true],
  ["unused", 1, false], ["covered goods", 5, false], ["reassigned", 5, false],
  ["no new label", null, false], ["replacement", 5, true], ["return", 105, true],
]) {
  test("a reused received slot preserves evidence for " + scenario, async () => {
    const sale = await reassignment();
    const { id, numbers: [b, a], third, other, coal, pod, position, add, confirm } = sale;
    if (scenario === "old list") {
      await add("2/2", a, other);
      await observe(id, [5]);
      await confirm("remove 2");
    }
    await add("1/2", b, other);
    await add("2/2", a);
    await observe(id, [9, 5]);
    assert.deepEqual(await collections(sale), [45000]);
    if (scenario === "replacement") {
      await confirm(`replace 1/2 ${third}:${position(coal)},${position(pod)}`);
    } else {
      await confirm("remove 1");
      if (code) {
        const items = scenario === "covered goods" ? [other] :
          ["moving without a list", "unused"].includes(scenario) ? [] : [coal, pod];
        await add("1/2", third, ...items);
      }
    }
    if (code) {
      await observe(id, [code, 5]);
      await confirm("remove 1");
    }
    await confirm("remove 2");
    await add("1/1", a, ...(scenario === "reassigned" ? [coal, pod] : []));
    await expectReassignment(sale, {
      before: [45000], amounts: held ? [45000] : [45000, 95200],
      due: held ? 95200 : 0, margin: held ? 78.5 : undefined, count: 1,
    });
  });
}

for (const [code, afterRemoval] of [[105, false], [5, true]]) {
  test(`reassigned goods cannot explain a removed unlisted shipment, carrier code ${code}, assigned after removal ${afterRemoval}`, async () => {
    const sale = await reassignment();
    const { id, numbers: [original, corrected], third, other, add, confirm } = sale;
    await add("1/3", original, other);
    await observe(id, [5]);
    await confirm("replace 1/3 " + corrected);
    await confirm("remove 1");
    await add("1/3", corrected);
    await add("2/3", third);
    await add("3/3", original);
    if (!afterRemoval) await add("1/3", corrected, other);
    await observe(id, [5, 1, code]);
    await confirm("total 2");
    if (afterRemoval) await add("1/2", corrected, other);
    await expectReassignment(sale, { amounts: [45000], due: 95200, margin: 78.5 });
  });
}

for (const replace of [true, false]) {
  test("reassigned goods leave the unlisted parcel free to deliver the balance, replacement " + replace, async () => {
    const sale = await reassignment();
    const { id, numbers: [original, next], other, add, confirm } = sale;
    await add("1/2", original, other);
    await observe(id, [5]);
    if (replace) await confirm("replace 1/2 " + next);
    await confirm("remove 1");
    await add("1/2", next);
    await add("2/2", original);
    await add("1/2", next, other);
    if (replace) await observe(id, [9, 5]);
    await expectReassignment(sale, {
      before: replace ? [45000] : [], amounts: replace ? [45000, 95200] : [140200], due: 0,
    });
  });
}

for (const corrected of [true, false]) {
  test("reassigned goods on a restored parcel respect a later list, assignment withdrawn " + corrected, async () => {
    const sale = await reassignment();
    const { id, numbers: [original, next], other, pod, coal, position, add, confirm } = sale;
    await (await paymentDesk(sale))("payment", 15025);
    await add("1/2", original, other, pod);
    await observe(id, [5]);
    await confirm("remove 1");
    await add("1/2", original);
    await add("2/2", next, other);
    if (corrected) await confirm(`2/2 ${next}:${position(coal)}`);
    await observe(id, [5, 105]);
    await confirm("total 1");
    await expectReassignment(sale, corrected
      ? { amounts: [54975], due: 70200, margin: 228.5, count: 1 }
      : { amounts: [9975], due: 115200, margin: 150, count: 1 });
  });
}

for (const [restore, repeat, amounts, due, margin] of [
  ["original", false, [70200], 70000, 81.5],
  ["original", true, [140200], 0, undefined],
  ["middle", true, [], 140200, undefined],
]) {
  test(`reassigned goods follow the latest list after both labels are removed, restore ${restore}, repeated assignment ${repeat}`, async () => {
    const sale = await reassignment();
    const { id, numbers: [first, original], third, coal, other, add, confirm } = sale;
    await add("1/2", first);
    const assign = async (number, ...items) => {
      await add("2/2", number, ...items);
      assert.equal(await observe(id, [5, 5]), "waiting");
      const { revision } = (await sale.read()).body;
      assert.equal(await observe(id, [5, 5]), "waiting");
      assert.equal((await sale.read()).body.revision, revision);
      await confirm("remove 2");
    };
    await assign(original, coal, other);
    await assign(third, other);
    if (repeat) await assign(original, coal, other);
    await add("2/2", restore === "original" ? original : third);
    await expectReassignment(sale, { amounts, due, margin });
  });
}

for (const conflict of [false, true]) {
  test("reassigned goods on older receipts count only unambiguous items, conflicting history " + conflict, async () => {
    const sale = await reassignment();
    const { numbers: [first, original], third, other, pod, order, add, confirm } = sale;
    await add("1/2", first);
    await add("2/2", original, other);
    await confirm("remove 2");
    await add("2/2", third, conflict ? other : pod);
    await confirm("remove 2");
    const events = app.f.db("order_events").where({ order_document_id: order.documentId, kind: "parcelAllocation" });
    const latest = await events.clone().orderBy("revision", "desc").first("id", "receipt");
    const receipt = typeof latest.receipt === "string" ? JSON.parse(latest.receipt) : latest.receipt;
    receipt.pending = receipt.pending.map(({ reference, slot, positions }) => ({ reference, slot, positions }));
    await events.clone().where({ id: latest.id }).update({ receipt: JSON.stringify(receipt) });
    await add("2/2", original);
    await expectReassignment(sale, conflict
      ? { amounts: [], due: 140200 }
      : { amounts: [45000], due: 95200, margin: 78.5 });
  });
}

test("reassigned goods stay with a removed parcel even before the first carrier scan", async () => {
  const sale = await reassignment();
  const { numbers: [first, original], third, coal, other, pod, add, confirm } = sale;
  await add("1/2", first, pod);
  await add("2/2", original, coal, other);
  await confirm("remove 2");
  await add("2/2", third);
  await add("2/2", third, coal);
  await confirm("remove 2");
  await add("2/2", original);
  await expectReassignment(sale, { amounts: [70000], due: 70200, margin: 228.5 });
});

test("reassigned goods withdrawn before receipt still require the previous holder to arrive", async () => {
  const sale = await reassignment();
  const { numbers: [first, original], third, other, pod, add, confirm, position } = sale;
  await add("1/3", first);
  await add("3/3", original, other);
  await confirm("remove 3");
  await add("3/3", original);
  await add("2/3", third, other);
  await confirm(`2/3 ${third}:${position(pod)}`);
  await confirm("total 2");
  await expectReassignment(sale, { amounts: [25000], due: 115200, margin: 150 });
});

for (const received of [true, false]) {
  test("reassigned goods count automatically only when listed before delivery, already received " + received, async () => {
    const sale = await reassignment();
    const { id, numbers: [first, second], coal, other, position, add, confirm } = sale;
    await add("1/2", first, coal);
    await add("2/2", second, other);
    await confirm("remove 2");
    await add("2/2", second);
    if (received) await observe(id, [9, 5]);
    await confirm(`1/2 ${first}:${position(coal)},${position(other)}`);
    assert.deepEqual(await collections(sale), received ? [70200] : []);
    if (!received) await observe(id, [9, 5]);
    const initial = received ? 70200 : 115200;
    await expectReassignment(sale, {
      before: [initial], amounts: [initial, 25000], due: received ? 45000 : 0, margin: received ? 310 : undefined,
    });
  });
}

test("two active labels after moving a receipt leave the original payment with its waybill", async () => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, track, other, coal, pod, read } = sale;
  await firstParcel(sale, other);
  await confirm("remove 2");
  await confirm("remove 1");
  const replacement = String(99000000000000 + ++serial);
  assert.equal((await track(`1/2 ${replacement}:${position(coal)},${position(pod)}`)).outcome, "tracking");
  assert.equal((await track(`2/2 ${numbers[0]}:${position(other)}`)).outcome, "tracking");
  assert.deepEqual(await reportFor(id)("W", "AE"), [78.5, 450]);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.deepEqual(await collections(sale), [45000, 95200]);
  assert.deepEqual(await reportFor(id)("I", "W", "AB", "AE"), ["Так", undefined, 310, 1402]);
  assert.equal((await read()).body.money.collectibleKop, 0);
});

test("an earlier number for a corrected receipt cannot collect it in another slot", async () => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, track, other, coal } = sale;
  await firstParcel(sale, other);
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  await confirm("remove 1");
  await confirm("remove 2");
  assert.equal((await track("2/2 " + numbers[0] + ":" + position(coal))).outcome, "tracking");
  assert.equal(await observe(id, [9]), "problem");
  assert.deepEqual(await collections(sale), [45000]);
  assert.deepEqual(await reportFor(id)("W", "AE"), [81.5, 450]);
});

test("an older receipt without sibling metadata survives changes to both labels and a payment correction", async () => {
  const sale = await confirmed();
  const { id, order, numbers, position, coal, pod, confirm, read } = sale;
  const record = await paymentDesk(sale);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5]), "shipped");
  const entries = app.f.db("order_payment_entries").where({ order_document_id: order.documentId, kind: "collection" });
  const { details } = await entries.clone().first("details");
  const { parcels, positions } = typeof details === "string" ? JSON.parse(details) : details;
  await entries.clone().update({ details: JSON.stringify({ parcels, positions }) });
  await record("undoPayment");
  await record("payment", 40000);
  await confirm("total 1");
  await confirm(`replace 1/1 ${numbers[1]}:${position(coal)},${position(pod)}`);
  await confirm("replace 1/1 " + String(99000000000000 + ++serial));
  assert.equal(await observe(id, [9]), "done");
  assert.deepEqual(await collections(sale), [45000, 95200]);
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.collectibleKop, money.awaitingPaymentVerification], [135200, 5000, true]);
});

test("a complete set of remaining labels cannot collect goods returned before receipt", async () => {
  const sale = await confirmed();
  const { id, numbers, position, coal, pod, other, confirm, read, draft, status, remove } = sale;
  const { receipt } = await draft.submit();
  await status(SHIPPED);
  await assignParcels(sale);
  assert.equal(await observe(id, [105, 5]), "problem");
  assert.deepEqual(await collections(sale), []);
  await confirm("total 1");
  await confirm(`replace 1/1 ${numbers[1]}:${position(coal)},${position(pod)}`);
  assert.equal(await observe(id, [9]), "done");
  assert.deepEqual(await collections(sale), [95200]);
  const { money } = (await read()).body;
  assert.deepEqual([money.paid, money.netReceivedKop, money.collectibleKop, money.awaitingPaymentVerification],
    [false, 95200, 45000, true]);
  assert.deepEqual(await reportFor(id)("G", "I", "W", "X", "AE"), [1402, "Частково", 231.5, 0, 952]);
  assert.equal((await remove()).outcome, "rejected");
  assert.deepEqual(await app.f.stock(other), Array(4).fill(19));
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

for (const method of ["transfer", null]) {
  test("a manually paid receipt keeps its margin during relabeling with payment method " + method, async () => {
    const sale = await confirmed(true, method);
    const { id, numbers, confirm, read, draft } = sale;
    const { receipt } = await draft.submit();
    const record = await paymentDesk(sale);
    await record("payment", 45000);
    await assignParcels(sale);
    assert.equal(await observe(id, [9, 5]), "shipped");
    const report = reportFor(id);
    const check = async () => {
      assert.deepEqual(await report("I", "W", "AE"), ["Частково", 78.5, 450]);
      assert.deepEqual(await collections(sale), []);
      const { money, timeline, paymentMethod } = (await read()).body;
      assert.equal(paymentMethod, method);
      assert.deepEqual([money.paidKop, money.collectibleKop], [45000, 95200]);
      assert.deepEqual(timeline.filter(({ kind }) => ["payment", "parcelReceipt"].includes(kind)).map(({ kind }) => kind), ["payment"]);
    };
    await check();
    await confirm("replace 1/2 " + String(99000000000000 + ++serial));
    await check();
    for (const codes of [[5, 5], null, [9, 5]]) {
      assert.equal(await observe(id, codes), codes ? "waiting" : "problem");
      await check();
    }
    await confirm("remove 1");
    await check();
    assert.ok(!JSON.stringify((await read()).body).includes(numbers[0]));
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

test("a transfer with only earlier live evidence keeps its paid portion during a correction", async () => {
  const sale = await confirmed(true, "transfer");
  const { id, other, order, confirm } = sale;
  await (await paymentDesk(sale))("payment", 45000);
  await firstParcel(sale, other);
  await app.f.db("order_events").where({ order_document_id: order.documentId, kind: "parcelReceipt" }).delete();
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  assert.deepEqual(await reportFor(id)("W", "AE"), [78.5, 450]);
  assert.deepEqual(await collections(sale), []);
});

test("a transfer recorded after a corrected delivery uses the last verified contents even after removal", async () => {
  const sale = await confirmed(true, "transfer");
  const { id, order, numbers, position, confirm, other, pod, read, status } = sale;
  const record = await paymentDesk(sale);
  await firstParcel(sale, other);
  const report = reportFor(id);
  await confirm("1/2 " + numbers[0] + ":" + position(pod));
  await confirm("remove 1");
  assert.deepEqual(await report("W", "AE"), [undefined, 0]);
  await record("payment", 25000);
  assert.deepEqual(await report("W", "AE"), [150, 250]);
  await record("undoPayment");
  assert.deepEqual(await report("W", "AE"), [undefined, 0]);
  await record("payment", 25000);
  await status(CANCELLED);
  assert.deepEqual(await report("W", "AE"), [undefined, 250]);
  await status(CONFIRMED);
  assert.deepEqual(await report("W", "AE"), [150, 250]);
  assert.deepEqual(await collections(sale), []);
  const events = await app.strapi.db.query(EVENT).findMany({
    where: { orderDocumentId: order.documentId, kind: "parcelReceipt" }, select: ["receipt"],
  });
  assert.ok(events.length);
  for (const ttn of numbers) assert.equal(JSON.stringify(events).includes(ttn), false);
  const detail = JSON.stringify((await read()).body);
  for (const { receipt } of events) for (const { reference } of receipt.parcels) assert.ok(!detail.includes(reference));
});

test("a previous transfer receipt is not delivery evidence for a new recipient or another account", async () => {
  const sale = await confirmed(true, "transfer");
  const { id, order, numbers, draft, read, token, confirm, handoffs } = sale;
  const { ref } = await draft.submit();
  const record = await paymentDesk(sale);
  await record("payment", 45000);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5]), "shipped");
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  await app.f.updateOrder(order, { phoneNumber: "+380501234567" });
  for (const phone of ["", draft.checkout.phone]) {
    assert.equal(await observe(id, [9, 9], phone), "problem");
    const { progress, money, parcels } = (await read()).body;
    assert.equal(progress.delivered, null);
    assert.ok(parcels.every((parcel) => !parcel.ttn));
    assert.deepEqual([money.paidKop, money.collectibleKop], [45000, 95200]);
    assert.deepEqual(await reportFor(id)("W", "AE"), [78.5, 450]);
  }
  assert.equal(await handoffs(), 1);
  const outsider = await app.account();
  const result = await app.post("query", {
    kind: "detail", ref, customerSessionDigest: outsider.sessionDigest, sessionVersion: outsider.sessionVersion,
  }, token);
  assert.equal(result.status, 403);
  assert.ok(!JSON.stringify(result.body).includes(numbers[1]));
});

for (const count of [2, 3]) {
  test("a returned parcel keeps its receipt when the second of " + count + " COD parcels arrives", async () => {
    const sale = await confirmed();
    const { id, draft, read, order } = sale;
    const first = count === 3 ? [9, 5, 5] : [9, 5];
    const second = count === 3 ? [105, 9, 5] : [105, 9];
    const record = await paymentDesk(sale);
    const report = reportFor(id);
    await assignParcels(sale, count);
    assert.equal(await observe(id, first), "shipped");
    assert.deepEqual(await report("W", "AE"), [78.5, 450]);
    assert.equal(await observe(id, [105, ...first.slice(1)]), "problem");
    await record("refund", 45000);
    assert.deepEqual(await report("W", "AC", "AE", "AF"), [-371.5, 450, 450, 0]);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(await observe(id, second), "problem");
      const { money } = (await read()).body;
      assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop],
        count === 3 ? [115200, 70200, 25000] : [140200, 95200, 0]);
      assert.deepEqual(await report("I", "W", "AB", "AC", "AE", "AF"),
        count === 3 ? ["Частково", -290, -140, 450, 1152, 0] : ["Так", -140, -140, 450, 1402, 0]);
    }
    assert.equal(await app.f.statusOf(order), SHIPPED);
    assert.deepEqual(await collections(sale), [45000, count === 3 ? 70200 : 95200]);
    if (count === 3) {
      assert.equal(await observe(id, [105, 9, 9]), "problem");
      assert.deepEqual(await collections(sale), [45000, 70200, 25000]);
      assert.deepEqual(await report("I", "W", "AE"), ["Так", -140, 1402]);
    }
    assert.equal((await draft.submit()).receipt.totalKop, 140200);
  });
}

for (const reorder of [false, true]) {
  test("a distinct COD receipt survives " + (reorder ? "reordering active waybills" : "a replacement in transit"), async () => {
    const sale = await confirmed();
    const { id, confirm, read } = sale;
    await assignParcels(sale);
    assert.equal(await observe(id, [9, 5]), "shipped");
    if (reorder) await swapWaybills(sale);
    else await confirm("replace 1/2 " + String(99000000000000 + ++serial));
    for (const codes of [reorder ? [9, 5] : [5, 9], [9, 9]]) {
      assert.equal(await observe(id, codes), codes.includes(5) ? "waiting" : "done");
      assert.deepEqual(await collections(sale), [45000, 95200]);
      const { money } = (await read()).body;
      assert.deepEqual([money.paidKop, money.collectibleKop, money.awaitingPaymentVerification], [140200, 0, false]);
      assert.deepEqual(await reportFor(id)("I", "W", "AB", "AE"), ["Так", codes.includes(5) ? 310 : undefined, 310, 1402]);
    }
  });
}

test("a waybill moved while in transit keeps its new slot on a later correction", async () => {
  const sale = await confirmed();
  const { id, confirm, position, pod } = sale;
  await assignParcels(sale, 3);
  assert.equal(await observe(id, [9, 5, 5]), "shipped");
  await swapWaybills(sale, 3);
  assert.equal(await observe(id, [9, 5, 5]), "waiting");
  assert.deepEqual(await collections(sale), [45000, 70200]);
  await confirm("remove 3");
  await confirm("replace 2/3 " + String(99000000000000 + ++serial) + ":" + position(pod));
  assert.equal(await observe(id, [9, 9]), "problem");
  assert.deepEqual(await collections(sale), [45000, 70200]);
  assert.deepEqual(await reportFor(id)("W", "AE"), [231.5, 1152]);
});

test("a moved waybill can be replaced before the next carrier poll", async () => {
  const sale = await confirmed();
  const { id, confirm } = sale;
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5]), "shipped");
  await swapWaybills(sale);
  await confirm("replace 2/2 " + String(99000000000000 + ++serial));
  assert.equal(await observe(id, [9, 5]), "waiting");
  assert.deepEqual(await collections(sale), [45000, 95200]);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.deepEqual(await collections(sale), [45000, 95200]);
});

for (const recover of [false, true]) {
  test("a waybill moved by replacement keeps its receipt " + (recover ? "when recovering a missing handoff" : "before polling"), async () => {
    const sale = await confirmed();
    const { id, order, confirm, numbers, position, other, coal, pod, track, handoffs, read } = sale;
    await assignParcels(sale);
    assert.equal(await observe(id, [9, 5]), "shipped");
    await confirm("remove 1");
    if (recover) {
      await app.f.db("order_events").where({ order_document_id: order.documentId, kind: "handoff" }).delete();
      assert.equal(await handoffs(), 0);
    }
    await confirm("replace 2/2 " + numbers[0] + ":" + position(other));
    assert.equal(await handoffs(), 1);
    await confirm("replace 2/2 " + String(99000000000000 + ++serial));
    assert.equal((await track("1/2 " + numbers[1] + ":" + [position(coal), position(pod)])).outcome, "tracking");
    assert.deepEqual(await collections(sale), [45000]);
    for (const codes of [[9, 5], [9, 9]]) {
      assert.equal(await observe(id, codes), codes.includes(5) ? "waiting" : "done");
      assert.deepEqual(await collections(sale), [45000, 95200]);
      assert.equal((await read()).body.money.collectibleKop, 0);
      assert.deepEqual(await reportFor(id)("I", "AE"), ["Так", 1402]);
    }
  });
}

test("a corrected receipt keeps its latest margin while a replacement is in transit", async () => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, other, pod } = sale;
  const report = reportFor(id);
  await firstParcel(sale, other);
  await confirm("1/2 " + numbers[0] + ":" + position(pod));
  assert.deepEqual(await report("W", "AE"), [150, 450]);
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  assert.deepEqual(await report("W", "AE"), [150, 450]);
  for (const codes of [[5, 5], [9, 5]]) {
    assert.equal(await observe(id, codes), "waiting");
    assert.deepEqual(await report("W", "AE"), [150, 450]);
    assert.deepEqual(await collections(sale), [45000]);
  }
});

test("a corrected receipt keeps its last verified contents after the number is removed", async (t) => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, other, pod } = sale;
  await firstParcel(sale, other);
  const { strapi } = app;
  const previous = strapi.orderReportSinks;
  const reports = [];
  t.after(() => { strapi.orderReportSinks = previous; });
  strapi.orderReportSinks = [{ name: "test", run: (_, orderId) => reports.push(orderId) }];
  await confirm("1/2 " + numbers[0] + ":" + position(pod));
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(reports, [id]);
  await confirm("remove 1");
  assert.deepEqual(await reportFor(id)("W", "AE"), [150, 450]);
  assert.deepEqual(await collections(sale), [45000]);
});

test("a manual correction survives replacement before the second COD receipt", async () => {
  const sale = await confirmed();
  const { id, confirm, read } = sale;
  const record = await paymentDesk(sale);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5]), "shipped");
  await record("undoPayment");
  await record("payment", 40000);
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  for (const codes of [[5, 9], [9, 9]]) {
    assert.equal(await observe(id, codes), codes.includes(5) ? "waiting" : "done");
    assert.deepEqual(await collections(sale), [45000, 95200]);
    const { money } = (await read()).body;
    assert.deepEqual([money.paidKop, money.collectibleKop, money.awaitingPaymentVerification],
      [135200, 5000, !codes.includes(5)]);
  }
});

test("a parcel covered by an advance counts before its replacement is received", async () => {
  const sale = await confirmed();
  const { id, confirm, read, draft } = sale;
  const { receipt } = await draft.submit();
  const record = await paymentDesk(sale);
  const report = reportFor(id);
  await record("payment", 45000);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5]), "shipped");
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  assert.deepEqual(await collections(sale), []);
  assert.deepEqual(await report("W", "AE"), [78.5, 450]);
  await record("refund", 45000);
  assert.deepEqual(await report("W", "AC", "AE", "AF"), [-371.5, 450, 450, 0]);
  for (const codes of [[5, 9], [9, 9]]) {
    assert.equal(await observe(id, codes), codes.includes(5) ? "waiting" : "done");
    assert.deepEqual(await collections(sale), [95200]);
    const { money, timeline } = (await read()).body;
    assert.equal(timeline.filter(({ kind }) => kind === "payment").length, 3);
    assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [140200, 95200, 0]);
    assert.deepEqual(await report("W", "AB", "AC", "AE", "AF"), [codes.includes(5) ? -140 : undefined, -140, 450, 1402, 0]);
  }
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

for (const amount of [450, 14]) {
  test("a manual shipment refund stays a goods credit with tracking off for " + amount, async (t) => {
    const sale = await confirmed();
    const { id, order, status, read, draft } = sale;
    const send = await staffInbox(t, order);
    const record = await paymentDesk(sale);
    await status(SHIPPED);
    await record("payment", 45000);
    const reply = await send("💸 " + amount);
    const { money } = (await read()).body;
    assert.deepEqual([money.collectibleKop, money.refundedGoodsKop], [95200, amount * 100]);
    assert.match(reply, /за товар/iu);
    assert.match(await send("✅"), /952 грн.*💳/su);
    await send("💳", { expectedReplies: 0 });
    await send("💳", { expectedReplies: 0 });
    const final = await record();
    assert.deepEqual([final.paidKop, final.netReceivedKop, final.collectibleKop], [140200, 140200 - amount * 100, 0]);
    assert.deepEqual(await reportFor(id)("I", "AB", "AC", "AE", "AF"), ["Так", 310 - amount, amount, 1402, 0]);
    assert.equal((await draft.submit()).receipt.totalKop, 140200);
  });
}

for (const code of [5, 9]) {
  test("a partial handoff prevents an automatic advance reversal after replacement with code " + code, async () => {
    const sale = await confirmed();
    const { id, confirm, read, order } = sale;
    const record = await paymentDesk(sale);
    await record("payment", 45000);
    await assignParcels(sale);
    assert.equal(await observe(id, [code, 1]), "waiting");
    assert.equal(await app.f.statusOf(order), CONFIRMED);
    assert.deepEqual(await collections(sale), []);
    await confirm("replace 1/2 " + String(99000000000000 + ++serial));
    const refund = await record("refund", 45000);
    assert.deepEqual([refund.refundedGoodsKop, refund.collectibleKop], [45000, 95200]);
    assert.equal(await observe(id, [9, 9]), "done");
    const { money } = (await read()).body;
    assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [140200, 95200, 0]);
    assert.deepEqual(await reportFor(id)("AB", "AC", "AE", "AF"), [-140, 450, 1402, 0]);
  });
}

for (const [label, codes, phone, returned] of [
  ["delivery with no phone", [9, 5], "", 45000],
  ["transit with a masked phone", [5, 1], "************", 1400],
]) {
  test("a COD refund before recipient verification stays credited after " + label, async () => {
    const sale = await confirmed();
    const { id, read, confirm, numbers, handoffs, draft } = sale;
    const { receipt } = await draft.submit();
    const record = await paymentDesk(sale);
    await record("payment", 45000);
    await assignParcels(sale);
    const before = (await read()).body;
    assert.equal(await observe(id, codes, phone), "problem");
    const observed = (await read()).body;
    assert.equal(observed.statusCode, "confirmed");
    assert.deepEqual(observed.timeline, before.timeline);
    assert.deepEqual(observed.money, before.money);
    assert.equal(observed.contentRevision, before.contentRevision);
    assert.ok(observed.parcels.every((parcel) => parcel.stage === "pending" && !parcel.ttn));
    assert.equal(await observe(id, codes, phone), "problem");
    assert.equal((await read()).body.revision, observed.revision);
    const refund = await record("refund", returned);
    assert.equal(await handoffs(), 0);
    assert.deepEqual(await collections(sale), []);
    await confirm("verify 1 " + numbers[0]);
    await confirm("verify 2 " + numbers[1]);
    assert.equal(await observe(id, [9, 5], phone), "shipped");
    assert.equal(await observe(id, [9, 5], phone), "waiting");
    assert.equal(await observe(id, [9, 9], phone), "done");
    assert.equal(await handoffs(), 1);
    const { money } = (await read()).body;
    assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [140200, 140200 - returned, 0]);
    assert.deepEqual(await collections(sale), [95200]);
    assert.deepEqual([refund.refundedGoodsKop, refund.collectibleKop], [returned, 95200]);
    assert.deepEqual(await reportFor(id)("AB", "AC", "AE", "AF"), [310 - returned / 100, returned / 100, 1402, 0]);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const change of ["replace", "remove", "retry"]) {
  test("unverified carrier movement still protects a goods refund after " + change, async (t) => {
    const sale = await confirmed();
    const { id, order, confirm, track, position, other, handoffs } = sale;
    const send = await staffInbox(t, order);
    const record = await paymentDesk(sale);
    await record("payment", 45000);
    await assignParcels(sale);
    assert.equal(await observe(id, [change === "replace" ? 9 : 5, 1], ""), "problem");
    const replacement = String(99000000000000 + ++serial);
    if (change === "replace") await confirm("replace 1/2 " + replacement);
    if (change === "remove") {
      await confirm("remove 1");
      assert.equal((await track("1/2 " + replacement + ":" + position(other))).outcome, "tracking");
    }
    if (change === "retry") assert.equal(await observe(id, null), "problem");
    assert.equal(await observe(id, [1, 1], ""), "problem");
    assert.equal(await observe(id, [9, 9], undefined, { mode: "off" }), "skipped");
    assert.equal(await handoffs(), 0);
    assert.match(await send("💸 450"), /за товар/iu);
    assert.equal((await record()).collectibleKop, 95200);
    assert.equal(await observe(id, [9, 5]), "shipped");
    assert.equal(await observe(id, [9, 9]), "done");
    assert.deepEqual(await collections(sale), [95200]);
    assert.deepEqual(await reportFor(id)("AC", "AE", "AF"), [450, 1402, 0]);
  });
}

test("a COD refund after unverified transit keeps a pending change on hold", async () => {
  const sale = await confirmed();
  const { id, remove, overlap, handoffs, status, read, decide, track } = sale;
  const record = await paymentDesk(sale);
  await record("payment", 45000);
  const { proposal } = await remove();
  await overlap();
  assert.equal(await observe(id, [5, 1], ""), "problem");
  const refund = await record("refund", 1400);
  assert.equal(await handoffs(), 0);
  await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  assert.equal((await track("replace 1/2 " + String(99000000000000 + ++serial))).outcome, "rejected");
  const detail = (await read()).body;
  assert.equal(detail.proposal, undefined);
  await stale(decide({ ...proposal, revision: detail.revision }));
  assert.deepEqual([refund.refundedGoodsKop, refund.collectibleKop], [1400, 95200]);
});

test("unverified transit alone cannot release a dispatch hold on an older proposal", async () => {
  const { id, remove, overlap, status, handoffs } = await confirmed();
  const { proposal } = await remove();
  await overlap();
  await app.f.db("order_proposals").where({ proposal_id: proposal.proposalId }).decrement("revision");
  await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  assert.equal(await observe(id, [5, 1], ""), "problem");
  assert.equal(await handoffs(), 0);
  await assert.rejects(status(SHIPPED), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
});

test("a label, prediction, stale poll or recipient conflict cannot turn a COD advance into a goods refund", async () => {
  const sale = await confirmed();
  const { id, handoffs, confirm } = sale;
  const record = await paymentDesk(sale);
  await record("payment", 45000);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 5], "", { mode: "off" }), "skipped");
  const prediction = await observe(id, [9, 5], "", { mode: "dry-run" });
  assert.ok(prediction.stages.delivered > 0);
  assert.equal(await observe(id, [9, 5], "", {
    beforeReply: () => confirm("replace 1/2 " + String(99000000000000 + ++serial)),
  }), "stale");
  assert.equal(await observe(id, [1, 1], ""), "problem");
  assert.equal(await observe(id, [9, 5], "380501111111"), "problem");
  assert.equal(await handoffs(), 0);
  const refund = await record("refund", 45000);
  assert.deepEqual([refund.refundedGoodsKop, refund.collectibleKop], [0, 140200]);
  assert.deepEqual(await reportFor(id)("AC", "AE", "AF"), [0, 450, 450]);
});

test("staff can distinguish an advance reversal before dispatch from a goods refund", async (t) => {
  const sale = await confirmed();
  const send = await staffInbox(t, sale.order);
  const record = await paymentDesk(sale);
  await record("payment", 50000);
  assert.match(await send("💸 500"), /аванс/iu);
  assert.equal((await record()).collectibleKop, 140200);
  await sale.track(sale.numbers[0]);
  assert.equal(await observe(sale.id, [9]), "done");
  assert.deepEqual(await reportFor(sale.id)("AB", "AC", "AE", "AF"), [310, 0, 1902, 500]);
});

test("a previous manual dispatch keeps a goods credit through cancellation and reopening", async (t) => {
  const sale = await confirmed();
  const send = await staffInbox(t, sale.order);
  const record = await paymentDesk(sale);
  await sale.status(SHIPPED);
  await record("payment", 45000);
  await sale.status(CONFIRMED);
  const reply = await send("💸 14");
  await sale.status(CANCELLED);
  const balance = await send("💸");
  await sale.status(CONFIRMED);
  assert.equal((await record()).collectibleKop, 138800);
  assert.match(reply, /за товар/iu);
  assert.match(balance, /переплат/iu);
  assert.deepEqual(await reportFor(sale.id)("AC", "AE", "AF"), [14, 450, 436]);
});

test("staff see the goods and packing parts of a full refund", async (t) => {
  const sale = await confirmed("cost");
  const send = await staffInbox(t, sale.order);
  await send("💳", { expectedReplies: 0 });
  const reply = await send("💸");
  assert.match(reply, /за товар.*1300\.5 грн/iu);
  assert.match(reply, /за пакування.*20 грн/iu);
  assert.deepEqual(await reportFor(sale.id)("AC", "AD", "AF"), [1300.5, 20, 0]);
});

test("a manual payment correction preserves confirmed partial cash and does not reset carrier proof", async () => {
  const sale = await confirmed();
  const { id, other, read } = sale;
  const record = await paymentDesk(sale);
  const report = reportFor(id);
  await firstParcel(sale, other);
  assert.deepEqual(await report("I", "W", "AE"), ["Частково", 78.5, 450]);
  await record("undoPayment");
  assert.deepEqual(await report("W", "AE"), [undefined, 0]);
  await record("payment", 45000);
  assert.deepEqual(await report("I", "W", "AE"), ["Частково", 78.5, 450]);
  await observe(id, [9, 5]);
  assert.equal((await read()).body.money.paidKop, 45000);
  await record("refund", 1425);
  assert.deepEqual(await report("W", "X"), [64.25, 14.25]);
  assert.equal(await observe(id, [9, 9]), "done");
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [140200, 138775, 0]);
  assert.deepEqual(await report("W", "AB", "AE"), [undefined, 295.75, 1402]);
});

test("manual completion keeps the verified partial margin while the remaining payment is being checked", async () => {
  const sale = await confirmed();
  await firstParcel(sale, sale.other);
  await sale.status(DONE);
  const { money } = (await sale.read()).body;
  assert.equal(money.awaitingPaymentVerification, true);
  assert.deepEqual(await reportFor(sale.id)("I", "W", "AB", "AE"), ["Частково", 78.5, 310, 450]);
});

test("a refund after an advance covered a whole parcel cannot be collected again", async () => {
  const sale = await confirmed();
  const record = await paymentDesk(sale);
  await record("payment", 45000);
  await firstParcel(sale, sale.other);
  await record("refund", 45000);
  assert.equal(await observe(sale.id, [9, 9]), "done");
  const { money } = (await sale.read()).body;
  assert.deepEqual([money.paidKop, money.netReceivedKop, money.collectibleKop], [140200, 95200, 0]);
  assert.deepEqual(await reportFor(sale.id)("AB", "AC", "AE", "AF"), [-140, 450, 1402, 0]);
});

test("a new delivery cannot overwrite a manual correction to an earlier collection", async () => {
  const sale = await confirmed();
  const record = await paymentDesk(sale);
  await firstParcel(sale, sale.other);
  await record("undoPayment");
  await record("payment", 40000);
  assert.equal(await observe(sale.id, [9, 9]), "done");
  const { money } = (await sale.read()).body;
  assert.deepEqual([money.paidKop, money.collectibleKop], [135200, 5000]);
  assert.equal(money.awaitingPaymentVerification, true);
});

test("corrected contents replace the partial margin even with tracking off, without a second collection", async () => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, other, pod, read } = sale;
  const report = reportFor(id);
  await firstParcel(sale, other);
  await confirm("1/2 " + numbers[0] + ":" + position(pod));
  const previous = app.strapi.config.get("order-tracking");
  try {
    for (const mode of ["live", "off"]) {
      app.strapi.config.set("order-tracking", { mode, verified: true, apiKey: "local" });
      assert.deepEqual(await report("W", "AB", "AE"), [150, 310, 450]);
    }
  } finally {
    app.strapi.config.set("order-tracking", previous);
  }
  await observe(id, [9, 5]);
  assert.equal((await read()).body.money.paidKop, 45000);
  assert.deepEqual(await report("W", "AE"), [150, 450]);
});

test("reconfirming the same credited parcel with a more expensive line cannot add money", async () => {
  const sale = await confirmed();
  const { id, numbers, position, confirm, other, pod, read } = sale;
  await firstParcel(sale, pod);
  await confirm("1/2 " + numbers[0] + ":" + position(other));
  await confirm("replace 1/2 " + String(99000000000000 + ++serial));
  await observe(id, [9, 5]);
  assert.equal((await read()).body.money.paidKop, 25000);
  assert.deepEqual(await reportFor(id)("W", "AE"), [78.5, 250]);
});

function refundChoices(prompt) {
  const lines = prompt.split("\n").filter((line) => line.startsWith("💸"));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^💸🛒 \d{20}$/u);
  assert.match(lines[1], /^💸💳 \d{20}$/u);
  assert.equal(lines[0].split(" ")[1], lines[1].split(" ")[1]);
  return lines;
}

test("an arrival conflict holds new COD credit and preserves an earlier collection", async () => {
  const sale = await confirmed();
  const { id, read, order } = sale;
  await assignParcels(sale);
  const conflict = () => observe(id, [9, 9], undefined, {
    fields: { Status: "Прибув на відділення (завантажено в Поштомат) 20.12.2026" },
  });
  assert.equal(await conflict(), "problem");
  assert.equal(await app.f.statusOf(order), CONFIRMED);
  assert.equal((await read()).body.money.paidKop, 0);
  assert.equal(await observe(id, [9, 4], undefined, { fields: { Status: "Відправлення у с. Зелене" } }), "shipped");
  const credited = await app.f.db(SHIPMENTS).where({ order_id: id }).orderBy("slot").pluck("collected_for");
  assert.ok(credited[0] && !credited[1]);
  assert.equal(await conflict(), "problem");
  assert.deepEqual(await app.f.db(SHIPMENTS).where({ order_id: id }).orderBy("slot").pluck("collected_for"), credited);
  assert.equal((await read()).body.money.paidKop, 45000);
  assert.equal(await observe(id, [9, 9]), "done");
  assert.equal((await read()).body.money.paidKop, 140200);
});

test("neutral wording leaves direct dated carrier handoff and collection intact", async () => {
  const sale = await confirmed();
  await assignParcels(sale);
  await observe(sale.id, [9, 5], undefined, { fields: { Status: "Unfamiliar status" } });
  assert.equal((await sale.read()).body.statusCode, "shipped");
  assert.equal(await sale.handoffs(), 1);
  assert.ok((await sale.read()).body.money.paidKop > 0);
});

for (const channel of ["admin", "telegram"]) {
  for (const refundKind of ["advance", "goods"]) {
    for (const paymentMethod of ["cod", "transfer"]) {
      test("ambiguous parcel refund requires a choice: " + [channel, refundKind, paymentMethod].join(" "), async (t) => {
        const sale = await confirmed(true, paymentMethod);
        const { order, id, read, handoffs, draft, coal } = sale;
        const { documentId } = order;
        const { receipt } = await draft.submit();
        const send = await staffInbox(t, order);
        const manager = await adminClient(app.strapi, app.url);
        const post = (fields) => manager("POST", "/customers/order-money", { documentId, ...fields });
        await (await paymentDesk(sale))("payment", 45000);
        await assignParcels(sale);
        const original = (await read()).body;
        const stock = await app.f.stock(coal);
        const fields = refundKind === "goods" ? { Redelivery: 1 } : { LastCreatedOnTheBasisDocumentNumber: "20450000000001" };
        await observe(id, [9, 5], "", { fields });
        const seen = (await read()).body;
        assert.deepEqual(seen.money, original.money);
        assert.equal(seen.statusCode, "confirmed");
        assert.equal(await handoffs(), 0);
        assert.deepEqual(await app.f.stock(coal), stock);
        assert.deepEqual(seen.timeline, original.timeline);
        assert.doesNotMatch(JSON.stringify(seen), /refundChoice|refundKind|refundUncertain/);
        await observe(id, [9, 5], "", { fields });
        await observe(id, null);
        const expectedRevision = (await read()).body.revision;
        assert.equal(expectedRevision, seen.revision);
        const command = { expectedRevision, kind: "refund", amountKop: 45000, actionId: "return-cash" };
        if (channel === "admin") {
          assert.equal((await post(command)).status, 400);
          assert.equal((await post()).body.data.refundChoice, true);
          assert.equal((await post({ ...command, refundKind: "other" })).status, 400);
          assert.equal((await post({ ...command, refundKind: "advance", packingKop: 1 })).status, 400);
          assert.equal((await post({ ...command, refundKind, expectedRevision: original.revision })).status, 409);
          assert.equal((await read()).body.money.refundedKop, 0);
          for (let i = 0; i < 2; i++) assert.equal((await post({ ...command, refundKind })).status, 200);
          assert.equal((await post({ ...command, refundKind: refundKind === "goods" ? "advance" : "goods" })).status, 409);
        } else {
          const prompt = await send(refundKind === "goods" ? "💸 450" : "💸");
          assert.match(prompt, /952 грн/);
          assert.match(prompt, /1402 грн/);
          const choice = refundChoices(prompt)[refundKind === "goods" ? 0 : 1];
          await send(choice.slice(0, -1), { rejected: true });
          await send(choice + " note", { rejected: true, expectedReplies: 0 });
          await send("💸 other #" + BigInt(choice.split(" ")[1]).toString(16).padStart(16, "0"), { rejected: true });
          await send(choice, { from: 502, rejected: true });
          assert.equal((await read()).body.money.refundedKop, 0);
          const legacy = "💸 " + refundKind + " #" + BigInt(choice.split(" ")[1]).toString(16).padStart(16, "0");
          const reply = await send(paymentMethod === "cod" ? choice : legacy);
          assert.match(reply, refundKind === "goods" ? /за товар/iu : /аванс/iu);
          await send(choice, { rejected: true });
        }
        const goods = refundKind === "goods";
        const due = goods ? 95200 : 140200;
        const { money } = (await read()).body;
        assert.deepEqual([money.netReceivedKop, money.refundedGoodsKop, money.collectibleKop], [0, goods ? 45000 : 0, due]);
        const entries = await app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
          where: { orderDocumentId: documentId, kind: "refund" },
        });
        assert.equal(entries.length, 1);
        assert.equal(entries[0].details.refundKind, refundKind);
        assert.equal(entries[0].details.commerce.transaction_id, receipt.purchaseId);
        assert.equal((await post()).body.data.refundChoice, undefined);
        assert.equal(await observe(id, [9, 5]), "shipped");
        assert.equal(await observe(id, [9, 9]), "done");
        assert.deepEqual(await collections(sale), paymentMethod === "transfer" ? [] : goods ? [95200] : [45000, 95200]);
        const received = paymentMethod === "cod" ? 450 + due / 100 : 450;
        assert.deepEqual(await reportFor(id)("X", "AC", "AD", "AE", "AF"), [450, goods ? 450 : 0, 0, received, goods ? 0 : 450]);
        assert.equal((await read()).body.money.collectibleKop, paymentMethod === "cod" ? 0 : due);
        assert.deepEqual((await draft.submit()).receipt, receipt);
      });
    }
  }
}

for (const historical of [false, true]) {
  test("anonymous senders cannot " + (historical ? "use an outstanding refund choice" : "create a refund choice"), async (t) => {
    const { randomBytes } = await import("node:crypto");
    const { ACTION, hash } = await import("../src/order-portal/types.js");
    const { withCustomerAccess } = await import("../src/customer-account/types.js");
    const sale = await confirmed();
    const { order, id, read } = sale;
    const send = await staffInbox(t, order);
    await (await paymentDesk(sale))("payment", 45000);
    await assignParcels(sale);
    await observe(id, [9, 5], "", { fields: { Redelivery: 1 } });
    const { money, revision } = (await read()).body;
    const where = { orderDocumentId: order.documentId };
    const token = randomBytes(8).toString("hex");
    if (historical) {
      const outcome = { revision, amountKop: 20000, messageId: ++serial };
      const actionKey = hash(JSON.stringify(["refund", order.documentId, null, token]));
      await withCustomerAccess(() => app.strapi.db.query(ACTION).create({
        data: { ...where, actionKey, fingerprint: hash(JSON.stringify(outcome)), outcome },
      }));
    }
    const actions = () => withCustomerAccess(() => app.strapi.db.query(ACTION).count({ where }));
    const count = await actions();
    const choices = ["💸 goods #" + token, "💸💳 " + BigInt("0x" + token).toString().padStart(20, "0")];
    for (const asChat of ["supergroup", "channel"]) {
      for (const command of historical ? choices : ["💸 200"]) {
        const reply = await send(command, { asChat });
        assert.deepEqual((await read()).body.money, money);
        assert.equal(await actions(), count);
        assert.ok(/особист/iu.test(reply) && !/\d{20}|#[a-f\d]{16}/iu.test(reply));
      }
    }
    if (historical) await send(choices[0], { rejected: true });
    assert.equal(await app.strapi.db.query("api::order-payment-entry.order-payment-entry").count({
      where: { ...where, kind: "refund" },
    }), 0);
  });
}

test("anonymous administrators can still record payments and single-step refunds", async (t) => {
  const { order, read } = await confirmed();
  const send = await staffInbox(t, order);
  await send("💳", { asChat: "channel", expectedReplies: 0 });
  await send("💸 200", { asChat: "supergroup" });
  const { money } = (await read()).body;
  assert.deepEqual([money.paidKop, money.refundedKop], [140200, 20000]);
});

test("a private refund choice survives a restart and binds one administrator, order and original message", async (t) => {
  const { resetOrderTelegramHandler, recoverIncomingOrders } = await import("../src/order-telegram/webhook.js");
  const { ORDER_COMMENT_UID } = await import("../src/order-telegram/content-types.js");
  const { strapi, f } = app;
  const sale = await confirmed();
  const other = await confirmed();
  const send = await staffInbox(t, sale.order);
  const otherThread = await staffThread(other.order);
  for (const target of [sale, other]) {
    await (await paymentDesk(target))("payment", 45000);
    await assignParcels(target);
    await observe(target.id, [9, 5], undefined, { fields: { Redelivery: 1 } });
  }
  const [goods, advance] = refundChoices(await send("💸 200"));
  const digits = goods.split(" ")[1];
  const hex = BigInt(digits).toString(16).padStart(16, "0");
  const legacy = "💸 advance #" + hex;
  const start = serial;
  await send(goods, { from: 503, rejected: true });
  await send(legacy, { threadId: otherThread, rejected: true });
  await send(legacy + " later", { expectedReplies: 0 });
  const { message } = staffUpdate(send.thread, "note");
  await deliverStaffUpdate({ update_id: ++serial, message });
  await deliverStaffUpdate({ update_id: ++serial, edited_message: { ...message, text: advance, edit_date: message.date + 1 } });
  assert.equal((await other.read()).body.money.refundedKop, 0);
  const original = staffUpdate(send.thread, goods);
  const jobs = () => f.db("order_incoming").where({ message_id: original.message.message_id });
  send.client.fail("getChatMember", new Error("Temporary permissions failure"));
  await deliverStaffUpdate(original, 500);
  const { payload } = await jobs().first();
  assert.ok(payload && !payload.includes(digits) && !payload.includes(hex));
  assert.equal((await sale.read()).body.money.refundedKop, 0);
  send.client.fail("getChatMember", null);
  resetOrderTelegramHandler(strapi);
  await jobs().update({ ready_at: 0 });
  for (let i = 0; i < 2; i++) await recoverIncomingOrders(strapi, sale.id);
  assert.equal((await sale.read()).body.money.refundedGoodsKop, 20000);
  assert.deepEqual(await jobs(), []);
  await deliverStaffUpdate(original);
  await send(legacy, { rejected: true });
  const detail = (await sale.read()).body;
  assert.equal(detail.money.refundedKop, 20000);
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany({
    where: { messageId: { $gt: start } }, select: ["messageId", "commandState", "text"],
  });
  assert.equal(comments.length, 6);
  assert.ok(comments.every(({ text }) => text === "[tracking]"));
  const persisted = JSON.stringify({ detail, comments });
  assert.ok(!persisted.includes(digits) && !persisted.includes(hex));
});

test("a verified handoff invalidates both ambiguous parcel refund choices without recording money", async (t) => {
  const sale = await confirmed();
  const { order, id, read } = sale;
  const send = await staffInbox(t, order);
  await (await paymentDesk(sale))("payment", 45000);
  await assignParcels(sale);
  await observe(id, [9, 5], undefined, { fields: { Redelivery: 1 } });
  const choices = refundChoices(await send("💸 200"));
  assert.equal(choices.length, 2);
  await observe(id, [5, 5]);
  for (const choice of choices) await send(choice, { rejected: true });
  assert.equal((await read()).body.money.refundedKop, 0);
  assert.match(await send("💸 200"), /за товар/iu);
  assert.equal((await read()).body.money.collectibleKop, 95200);
});

test("discarded or unreliable responses do not trigger an ambiguous parcel refund choice", async () => {
  const sale = await confirmed();
  const { id } = sale;
  const record = await paymentDesk(sale);
  await record("payment", 45000);
  await assignParcels(sale);
  const fields = { Redelivery: 1 };
  await observe(id, [9, 5], "", { fields, mode: "dry-run" });
  await observe(id, [9, 5], "", { fields, mode: "off" });
  await observe(id, [1, 1], "", { fields });
  await observe(id, [9, 5], "", { fields: { ...fields, DateCreated: "18-12-2026 01:00:00" } });
  await observe(id, [9, 5], "", { fields: { ...fields, DateCreated: "21-12-2026 01:00:00" } });
  await observe(id, [9, 5], "380501111111", { fields });
  assert.equal((await record("refund", 45000)).collectibleKop, 140200);
});

test("partial transfer with all parcels delivered separates margin, gross cash and the unpaid balance", async (t) => {
  const sale = await confirmed(true, "transfer");
  const { id, read } = sale;
  const send = await staffInbox(t, sale.order);
  await (await paymentDesk(sale))("payment", 45000);
  await assignParcels(sale);
  assert.equal(await observe(id, [9, 9]), "done");
  await send("↩️ 180");
  const { money } = (await read()).body;
  assert.deepEqual([money.netReceivedKop, money.collectibleKop, money.awaitingPaymentVerification], [45000, 95200, true]);
  assert.deepEqual(await collections(sale), []);
  const sheet = createPricedSheet(app.strapi);
  await syncOrderToSheet(app.strapi, sheet.client, id);
  assert.deepEqual(["G", "I", "W", "X", "Y", "AB", "AE", "AF"].map((col) => sheet.cell(SHEET.income, col + "2")),
    [1402, "Частково", 310, 0, 180, 310, 450, 0]);
  assert.match(sheet.cell(SHEET.income, "W1"), /маржа/iu);
  assert.match(sheet.cell(SHEET.income, "AF1"), /аванс/iu);
});

test("an ambiguous return can be corrected with an explicit packing portion before a later payment", async () => {
  const sale = await confirmed("cost");
  const { order, id, read } = sale;
  const record = await paymentDesk(sale);
  await assignParcels(sale);
  await observe(id, [9, 5], "", { fields: { Redelivery: 1 } });
  const manager = await adminClient(app.strapi, app.url);
  const post = async (kind, amountKop, extra) => manager("POST", "/customers/order-money", {
    documentId: order.documentId, actionId: "refund-" + ++serial, expectedRevision: (await read()).body.revision,
    kind, amountKop, ...extra,
  });
  assert.equal((await post("payment", 50000)).body.data.refundChoice, true);
  assert.equal((await post("refund", 5123, { refundKind: "advance" })).body.data.money.collectibleKop, 87173);
  await record("undoRefund");
  assert.equal((await post("refund", 5123, { packingKop: 1500 })).status, 400);
  const { money } = (await post("refund", 5123, { refundKind: "goods", packingKop: 1500 })).body.data;
  assert.deepEqual([money.refundedGoodsKop, money.refundedPackingKop, money.collectibleKop], [3623, 1500, 82050]);
  assert.deepEqual(await reportFor(id)("X", "AC", "AD", "AE", "AF"), [51.23, 36.23, 15, 500, 0]);
  await record("payment", 82050);
  assert.equal((await post("refund", 50, { refundKind: "advance" })).status, 400);
  assert.equal((await record("refund", 50)).collectibleKop, 0);
});
