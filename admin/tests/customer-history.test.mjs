import assert from "node:assert/strict";
import test from "node:test";
import { STATUS } from "../src/api/order/utils/order-domain.js";
import { presentOrder } from "../src/order-portal/presentation.js";

const archived = { ref: "a".repeat(43), access: "view", source: "manager" };
const line = { name: "Glass", price: 125, quantity: 2 };
const order = { id: 37, orderStatus: STATUS.done, order: [line], createdAt: "2026-01-02T22:15:00Z" };

test("archived read only", () => {
  const view = presentOrder(archived, {
    ...order, otherRecipient: { phoneNumber: "private" }, comment: "private",
    address: "private", paymentDetails: "private", conversation: ["private"],
  });
  assert.deepEqual(view.allowedActions, []);
  assert.equal(view.conversation, undefined);
  assert.equal(view.paymentDetails, undefined);
  assert.equal(JSON.stringify(view).includes("private"), false);
  assert.equal(view.number, 37);
  assert.equal(view.money.totalKop, 25000);
});

test("deleted SKU in history uses sold prices, including when order is a JSON string", () => {
  const row = { ...line, discount: 10, supplier: "private", purchasePrice: 99 };
  const view = presentOrder(archived, {
    ...order, order: JSON.stringify([row]), originalItems: [{ ...row, quantity: 5 }],
    changes: [{ id: 101, name: row.name, quantity: 3, action: "removed", changedAt: "2026-01-03T00:00:00Z", authorName: "private" }],
  });
  assert.equal(view.items[0].name, "Glass");
  assert.equal(view.items[0].quantity, 2);
  assert.equal(view.items[0].unitKop, 11200);
  assert.equal(view.money.goodsKop, 22400);
  assert.equal(view.money.savingsKop, 2600);
  assert.equal(view.originalItems[0].quantity, 5);
  assert.equal(view.timeline.at(-1).kind, "removed");
  assert.equal(JSON.stringify(view).includes("private"), false);
  for (const data of [{ price: null }, { price: "" }, { discount: 105 }, { discount: "abc" }, { quantity: -1 }]) {
    assert.equal(presentOrder(archived, { ...order, order: [{ ...line, ...data }] }).money.goodsKop, null);
  }
  assert.equal(presentOrder(archived, { ...order, order: [{ ...line, price: 0 }] }).money.goodsKop, 0);
  assert.equal(presentOrder(archived, { ...order, order: "{" }).money.totalKop, null);
});

test("saved quote supersedes old line pricing and keeps unknown packing totals unknown", () => {
  const quote = { goodsKop: 21234, savingsKop: 3766, totalKop: null, lines: [
    { lineId: 1, quantity: 2, unitKop: 10617, lineKop: 21234, cost: "private" },
  ] };
  const view = presentOrder(archived, { ...order, pricing: quote });
  assert.equal(view.money.totalKop, null);
  assert.equal(view.money.goodsKop, 21234);
  assert.equal(view.items[0].unitKop, 10617);
  assert.equal(JSON.stringify(view).includes("private"), false);
});

test("paid unknown differs from unpaid and full and partial refunds are independent", () => {
  for (const paid of [false, null, true]) {
    const view = presentOrder(archived, { ...order, paid, refund: "partial", refundAmount: 55 });
    assert.equal(view.money.paid, paid);
    assert.equal(view.money.refund, "partial");
    assert.equal(view.money.refundKop, 5500);
  }
  assert.equal(presentOrder(archived, { ...order, refund: "full" }).money.refund, "full");
});

test("reopened order keeps distinct changes in time order without duplicating a status or a private event", () => {
  const at = (day) => "2026-01-0" + day + "T12:00:00.000Z";
  const event = (revision, orderStatus, actor) => ({
    eventKey: "private:" + revision, revision, createdAt: at(revision + 2), actor, kind: "status", orderStatus,
  });
  const reopened = event(3, STATUS.confirmed, "admin");
  const view = presentOrder(archived, {
    ...order, orderStatus: STATUS.confirmed, statusChangedAt: at(5), takenAt: at(6),
    events: [reopened, event(2, STATUS.done, "carrier"), reopened,
      { ...event(1, STATUS.confirmed, "command"), kind: "created" },
      { ...event(5, STATUS.confirmed, "guest"), kind: "cancelTransfer" }],
  });
  assert.deepEqual(view.timeline.map(({ kind, source }) => [kind, source]),
    [["created", "command"], ["status", "carrier"], ["status", "admin"], ["collecting", null]]);
  assert.deepEqual(view.timeline.map((event) => event.statusCode), ["confirmed", "done", "confirmed", undefined]);
  assert.equal(new Set(view.timeline.map(({ eventId }) => eventId)).size, 4);
  assert.equal(view.collecting, true);
  assert.equal(JSON.stringify(view).includes("private"), false);
  assert.equal(presentOrder(archived, { ...order, orderStatus: STATUS.confirmed }).collecting, false);
  assert.deepEqual(presentOrder(archived, { ...order, createdAt: null }).timeline, []);
});

test("collecting needs a recorded take time, even with an unverified journal entry", () => {
  const entry = { eventKey: "claim", kind: "collecting", createdAt: order.createdAt };
  const purchase = { ...order, orderStatus: STATUS.confirmed, events: [entry] };
  const timeline = (takenAt) => presentOrder(archived, { ...purchase, takenAt }).timeline
    .filter(({ kind }) => kind === "collecting").map(({ at }) => at);
  assert.deepEqual(timeline(null), []);
  assert.deepEqual(timeline("invalid"), []);
  const takenAt = "2026-01-04T15:00:00.000Z";
  assert.deepEqual(timeline(takenAt), [takenAt]);
});

test("first parcel received stays visible while unverified numbers and invalid dates remain private", async () => {
  const { recipientKey } = await import("../src/order-tracking/store.js");
  const now = Date.now();
  const record = { ...order, phoneNumber: "380506660000", orderStatus: STATUS.shipped };
  const key = recipientKey(record);
  const shipment = (slot, stage, extra = {}) => ({
    slot, ttn: String(99000001234000 + slot),
    carrier: { stage, checkedAt: now, recipientKey: key, identity: "matched", raw: "private", ...extra },
  });
  const shipments = [shipment(1, "delivered"), shipment(2, "accepted")];
  const detail = () => presentOrder(archived, { ...record, tracking: { total: 2, version: 1, shipments } });
  assert.equal(detail().status, STATUS.shipped);
  assert.equal(detail().progress.delivered, 1);
  assert.deepEqual(detail().parcels.map((parcel) => parcel.ttn), ["99000001234001", "99000001234002"]);
  assert.equal(detail().trackingCheckedAt, new Date(now).toISOString());
  assert.equal(JSON.stringify(detail()).includes("private"), false);
  shipments[0] = shipment(1, "refused", { recipientKey: "old" });
  assert.equal(detail().progress.problem, "pending");
  shipments[0] = shipment(1, "refused");
  assert.equal(detail().progress.problem, "refused");
  shipments[0] = shipment(1, "delivered", { checkedAt: now - 86400000 });
  assert.deepEqual(detail().progress, { total: 2, delivered: 1, problem: "pending" });
  assert.equal(detail().parcels[0].ttn, "99000001234001");
  assert.equal(detail().parcels[0].checkedAt, new Date(now - 86400000).toISOString());
  for (const extra of [{ recipientKey: "old" }, { checkedAt: now + 86400000 }, { checkedAt: null }, { stage: "refused" },
    { identity: "missing" }, { stage: "unknown" }, { stage: "mismatch" }]) {
    shipments[0] = shipment(1, "delivered", extra);
    assert.equal(detail().progress.delivered, null);
    assert.equal(JSON.stringify(detail()).includes("99000001234001"), false);
  }
});

test("closed parcels distinguish dated exceptions from missing evidence without promising another update", async () => {
  const { recipientKey } = await import("../src/order-tracking/store.js");
  const key = recipientKey(order);
  const checkedAt = Date.now() - 3 * 86400000;
  const date = new Date(checkedAt).toISOString();
  const view = (stage, recipient = key, confirmedFor = key) => presentOrder(archived, {
    ...order, tracking: {
      total: 1, daily: true, stamp: null, failedFor: key, shipments: [{
        slot: 1, ttn: "99000001234001", confirmedFor, carrier: { stage, checkedAt, recipientKey: recipient, identity: "missing" },
      }],
    },
  });
  for (const stage of ["refused", "return", "redirected", "deleted"]) {
    assert.deepEqual(view(stage).parcels, [{ slot: 1, stage, checkedAt: date }]);
    assert.deepEqual(view(stage).progress, { total: 1, delivered: null, problem: stage });
    assert.deepEqual(view(stage, "previous").parcels, [{ slot: 1, stage: "missing", checkedAt: null }]);
  }
  assert.deepEqual(view("retry").parcels, [{ slot: 1, stage: "missing", checkedAt: null }]);
  for (const stage of ["unknown", "mismatch", "old", "linked", "delivered"]) {
    const missing = view(stage, key, "previous");
    assert.deepEqual(missing.parcels, [{ slot: 1, stage: "missing", checkedAt: date }]);
    assert.deepEqual(missing.progress, { total: 1, delivered: null, problem: "missing" });
  }
  assert.equal(view("delivered").parcels[0].ttn, "99000001234001");
  assert.deepEqual(view("delivered").progress, { total: 1, delivered: 1, problem: null });
});

test("manual completion keeps dated carrier facts without claiming zero receipts", async () => {
  const { recipientKey } = await import("../src/order-tracking/store.js");
  const checkedAt = Date.now() - 86400000;
  const tracking = {
    total: 2, stamp: null,
    shipments: [1, 2].map((slot) => ({
      slot, ttn: String(99000001234000 + slot),
      carrier: { stage: "accepted", checkedAt, recipientKey: recipientKey(order), identity: "matched" },
    })),
  };
  const view = (orderStatus) => presentOrder(archived, { ...order, orderStatus, tracking });
  assert.deepEqual(view(STATUS.done).progress, { total: 2, delivered: null, problem: null });
  assert.equal(view(STATUS.shipped).progress.delivered, 0);
  assert.equal(view(STATUS.done).parcels[0].stage, "accepted");
  assert.equal(view(STATUS.done).parcels[0].checkedAt, new Date(checkedAt).toISOString());
  tracking.shipments[0].carrier.stage = "delivered";
  assert.equal(view(STATUS.done).progress.delivered, 1);
});

test("list and detail retain dated receipts after polling stops without changing operational freshness", async (t) => {
  const { portalApp, SCOPES } = await import("./support/portal.mjs");
  const { TRACKING, SHIPMENTS, statusStamp, recipientKey } = await import("../src/order-tracking/store.js");
  const { readTrackingProgress } = await import("../src/order-tracking/progress.js");
  const app = await portalApp("parcel_history");
  t.after(() => app.stop());
  const { strapi, f } = app;
  const token = await app.makeToken(SCOPES);
  const { guest, submit } = await app.prepare();
  const { receipt, ref } = await submit();
  const id = Number(receipt.transaction_id);
  const saved = await strapi.db.query("api::order.order").findOne({ where: { id } });
  const key = recipientKey(saved);
  const at = Date.now() - 3 * 86400000;
  const date = new Date(at).toISOString();
  const query = async (body) => {
    const response = await app.post("query", { sessionDigest: guest, ...body }, token);
    assert.equal(response.status, 200);
    return response.body;
  };
  const tracking = () => f.db(TRACKING).where({ order_id: id });
  await f.db(TRACKING).insert({ order_id: id, version: 1, total: 2 });
  const carrier = (stage) => JSON.stringify({ stage, identity: "matched", checkedAt: at, recipientKey: key });
  await f.db(SHIPMENTS).insert([
    { order_id: id, slot: 1, ttn: "99000001234001", carrier: carrier("delivered") },
    { order_id: id, slot: 2, ttn: "99000001234002", carrier: carrier("accepted") },
  ]);
  const check = async (orderStatus, manual, delivered, problem, numbers = true) => {
    await f.orders().where({ id }).update({ status: orderStatus });
    await tracking().update({ status_stamp: manual ? null : statusStamp({ ...saved, orderStatus }) });
    const detail = await query({ kind: "detail", ref });
    const [summary] = (await query({ kind: "list" })).items;
    for (const item of [detail, summary]) {
      assert.equal(item.status, orderStatus);
      assert.deepEqual(item.progress, { total: 2, delivered, problem });
      assert.equal(item.trackingCheckedAt, numbers ? date : null);
    }
    assert.deepEqual(detail.parcels.map((p) => p.ttn), numbers ? ["99000001234001", "99000001234002"] : [undefined, undefined]);
    assert.equal(JSON.stringify(summary).includes("99000001234"), false);
    assert.equal((await readTrackingProgress(strapi, [id])).get(id).delivered, 0);
  };
  await check(STATUS.shipped, false, 1, "pending");
  await check(STATUS.cancelled, true, 1, null);
  await f.db(SHIPMENTS).where({ order_id: id, slot: 2 }).update({ carrier: carrier("delivered") });
  await check(STATUS.done, false, 2, null);
  await check(STATUS.done, true, 2, null);
  await f.orders().where({ id }).update({ other_recipient: JSON.stringify({ name: "Other", phone: "+380500000111" }) });
  await check(STATUS.done, true, null, "missing", false);
});

test("same-date pages apply grants and filters before the cursor and recheck after revocation", async (t) => {
  const { claimsApp } = await import("./support/claims.mjs");
  const { SCOPES, INDEX } = await import("./support/portal.mjs");
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const app = await claimsApp("buyer_pages");
  t.after(() => app.stop());
  const { strapi, f } = app;
  const token = await app.makeToken(SCOPES);
  const buyer = await app.account();
  const { customerId } = await resolveCustomer(strapi, buyer.sessionDigest);
  const request = (body) => app.post("query", {
    customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion, ...body,
  }, token);
  const owned = [];
  for (let i = 0; i < 32; i++) {
    const status = [STATUS.done, STATUS.cancelled, STATUS.confirmed, STATUS.shipped][i % 4];
    const saved = await app.legacy("+380506660000", {
      order: i % 2 ? JSON.stringify([line]) : [line], status, created_at: new Date(order.createdAt), comment: "private",
    });
    if (i % 5 === 0) continue;
    const right = await strapi.db.query(INDEX).update({
      where: { orderDocumentId: saved.documentId }, data: { customerId, source: "manager", access: "view", revision: 2 },
    });
    owned.push({ ...saved, ref: right.ref, status });
  }
  const sorted = await f.orders().whereIn("id", owned.map((o) => o.id)).orderBy("document_id", "desc").select("id", "status");
  const active = sorted.filter(({ status }) => [STATUS.confirmed, STATUS.shipped].includes(status));
  for (const [filter, expected] of Object.entries({
    all: sorted, active, done: sorted.filter((o) => o.status === STATUS.done),
    cancelled: sorted.filter((o) => o.status === STATUS.cancelled),
  })) {
    const seen = [];
    let cursor;
    do {
      const { status, body } = await request({ kind: "list", filter, cursor });
      assert.equal(status, 200);
      if (filter === "all" && !cursor) assert.equal(body.items.length, 20);
      assert.equal(body.activeCount, active.length);
      assert.equal(JSON.stringify(body).includes("private"), false);
      seen.push(...body.items.map((item) => item.number));
      cursor = body.nextCursor;
      assert.ok(seen.length <= expected.length);
    } while (cursor);
    assert.deepEqual(seen, expected.map((item) => item.id));
  }
  const { ref } = owned[0];
  const view = () => request({ kind: "detail", ref });
  assert.equal((await view()).body.items[0].name, "Glass");
  assert.equal((await request({ kind: "detail", ref, sessionVersion: "outdated" })).status, 409);
  await strapi.db.query(INDEX).update({ where: { ref }, data: { access: "revoked" } });
  assert.equal((await view()).status, 403);
  const attempt = await app.prepare();
  const guest = await attempt.submit();
  const query = () => request({ kind: "list", sessionDigest: attempt.guest });
  assert.equal((await query()).body.items.find((o) => o.ref === guest.ref).guest, true);
  await strapi.db.query(INDEX).update({ where: { ref: guest.ref }, data: { customerId, source: "attached", access: "manage" } });
  const linked = (await query()).body.items.filter((o) => o.ref === guest.ref);
  assert.equal(linked.length, 1);
  assert.equal(linked[0].guest, false);
  assert.deepEqual((await app.post("query", { kind: "list", sessionDigest: attempt.guest }, token)).body.items, []);
});

test("own delivery preview is bound to the same account, permission and unchanged address on save", async (t) => {
  const { claimsApp } = await import("./support/claims.mjs");
  const { SCOPES, INDEX } = await import("./support/portal.mjs");
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const app = await claimsApp("delivery_preview");
  t.after(() => app.stop());
  const token = await app.makeToken(SCOPES);
  const buyer = await app.account();
  const { customerId } = await resolveCustomer(app.strapi, buyer.sessionDigest);
  const legacy = await app.legacy("+380501110000", { address: "City", department: "Warehouse 1" });
  const { ref } = await app.strapi.db.query(INDEX).update({
    where: { orderDocumentId: legacy.documentId }, data: { customerId, source: "manager", access: "view" },
  });
  const preview = (id = ref, account = buyer) => app.post("query", {
    kind: "delivery", ref: id, customerSessionDigest: account.sessionDigest, sessionVersion: account.sessionVersion,
  }, token);
  const other = await app.account();
  assert.equal((await preview(ref, other)).status, 403);
  const { status, body } = await preview();
  assert.equal(status, 200);
  assert.deepEqual(body.delivery, { deliveryType: "warehouse", cityLabel: "City", warehouseLabel: "Warehouse 1" });
  assert.equal((await buyer.read()).profile.defaultDelivery, null);
  const own = { ...body.delivery, settlementRef: "S", deliveryCityRef: "C", warehouseRef: "W" };
  const update = (preview, account = buyer) => account.act("profile/update", {
    expectedRevision: preview.profileRevision, patch: { defaultDelivery: own }, fromOrder: { ref, version: preview.version },
  });
  assert.equal((await update(body, other)).status, 403);
  assert.equal((await update(body)).status, 200);
  assert.deepEqual((await buyer.read()).profile.defaultDelivery, own);
  const fresh = (await preview()).body;
  await app.f.orders().where({ id: legacy.id }).update({ department: "Warehouse 2" });
  assert.equal((await update(fresh)).status, 409);
  const changed = (await preview()).body;
  await app.strapi.db.query(INDEX).update({ where: { ref }, data: { access: "revoked" } });
  assert.equal((await update(changed)).status, 403);
  const different = await (await app.prepare({
    otherRecipient: { name: "Another", lastName: "Recipient", phone: "+380 50 122 45 67" },
  }, undefined, buyer)).submit();
  assert.equal((await preview(different.ref)).status, 403);
  const courier = await (await app.prepare({ deliveryType: "courier", street: "Oak", house: "42" }, undefined, buyer)).submit();
  assert.deepEqual((await preview(courier.ref)).body.delivery,
    { deliveryType: "courier", cityLabel: "Test city", street: "Oak", house: "42" });
  assert.deepEqual((await other.read()).profile.defaultDelivery, null);
});

test("guest attachment does not load the unpaginated purchase history for the overview", async (t) => {
  const { claimsApp } = await import("./support/claims.mjs");
  const app = await claimsApp("history_eligibility", { claims: true });
  t.after(() => app.stop());
  const phone = "+380 67 000 12 12";
  const buyer = await app.buyer(phone);
  const mine = await (await app.prepare({ phone }, undefined, buyer)).submit();
  const guest = await app.prepare({ phone });
  const other = await guest.submit();
  const legacy = await buyer.read(guest.guest);
  assert.deepEqual(legacy.orders.map((row) => row.ref), [mine.ref]);
  assert.deepEqual(legacy.eligible.map((row) => row.ref), [other.ref]);
  const choices = await buyer.history("read", { eligibleOnly: true }, guest.guest);
  assert.equal(choices.status, 200);
  assert.deepEqual(choices.body, { ...legacy, orders: [] });
});

test("overview prioritizes confirmed unpaid transfers and respects the portal switch independently from replay", async t=>{
  const {portalApp,SCOPES} = await import("./support/portal.mjs");
  const app=await portalApp("customer_overview");
  t.after(()=>app.stop());
  const buyer=await app.account();
  const token=await app.makeToken(SCOPES);
  const query=(input)=>app.post("query",{customerSessionDigest:buyer.sessionDigest,...input},token);
  const attempt=await app.prepare({paymentMethod:"transfer"},undefined,buyer);
  const transfer=await attempt.submit();
  await app.f.orders().where("id",Number(transfer.receipt.transaction_id)).update({status:STATUS.confirmed,paid:false});
  const recent=await (await app.prepare({},undefined,buyer)).submit();
  await app.f.orders().where("id",Number(recent.receipt.transaction_id)).update({status:STATUS.shipped});
  const list=await query({kind:"overview",sessionVersion:buyer.sessionVersion});
  assert.equal(list.body.activeCount,2);
  assert.equal(list.body.items[0].ref,transfer.ref);
  assert.equal(list.body.items[0].paymentMethod,"transfer");
  assert.equal(list.body.items[0].money.paid,false);
  app.strapi.config.set("order-portal.enabled",false);
  assert.equal((await query({kind:"list"})).status,403);
  assert.equal((await query({kind:"detail",ref:recent.ref})).status,403);
  assert.equal((await query({ref:recent.ref})).status,200);
  assert.equal((await attempt.submit()).replayed,true);
});

test("two cost positions preserve exact line amounts and one separate packing charge in both formats", () => {
  const first = { ...line, price: 123.45, promoPricing: { status: "cost", packingKop: 2000 } };
  const second = { ...first, name: "Other", quantity: 1 };
  const fallback = { ...line, price: 123.45, promoPricing: { status: "fallback", packingKop: 0 } };
  const rows = [first, second, fallback];
  for (const stored of [rows, JSON.stringify(rows)]) {
    const view = presentOrder(archived, { ...order, order: stored, originalItems: stored });
    assert.deepEqual(view.items.map((item) => item.lineKop), [24690, 12345, 24600]);
    assert.deepEqual(view.originalItems, view.items);
    assert.deepEqual(view.money, {
      goodsKop: 61635, packingKop: 2000, totalKop: 63635, savingsKop: null,
      paid: null, refund: null, refundKop: null,
    });
    assert.doesNotMatch(JSON.stringify(view), /promoPricing|purchasePrice/);
  }
  const retail = presentOrder(archived, { ...order, order: [fallback] });
  assert.equal(retail.money.packingKop, 0);
  assert.equal(retail.money.totalKop, 24600);
  const discounted = { ...fallback, price: 500, quantity: 1, discount: 3 };
  const mixed = presentOrder(archived, { ...order, order: [first, discounted] });
  assert.equal(mixed.money.savingsKop, null);
  assert.equal(mixed.items[1].discount, 3);
  assert.equal(presentOrder(archived, { ...order, order: [discounted] }).money.savingsKop, 1500);
});
