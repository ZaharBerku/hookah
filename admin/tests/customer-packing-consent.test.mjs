import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, CONFIRMED, ORDER_UID, SHIPPED } from "./order-fixtures.mjs";
import { claimsApp } from "./support/claims.mjs";
import { consent, priceFixture } from "./support/customer-pricing.mjs";
import { createPricedSheet } from "./support/priced-sheet.mjs";
import { LIMIT } from "../src/customer-account/types.js";
import { readPricing } from "../src/customer-account/pricing-snapshot.js";
import { reconcileOrders } from "../src/order-report/reconcile.js";

let app;
before(async () => { app = await claimsApp("customer_packing"); });
beforeEach(async () => {
  await app.strapi.db.query(LIMIT).deleteMany({ where: {} });
  app.strapi.config.set("order-report.packingFee", 20);
});
after(() => app?.stop());

const portion = (lineId, quantity = 1) => ({ lineId, quantity });
const pack = (parcelId, costKop, allocations, paidBy = "store") => ({ parcelId, costKop, allocations, paidBy });

async function basket({ floor = false, unknown = false, paymentMethod = "cod", usePromo = false } = {}) {
  const { f, strapi } = app;
  const fixture = await priceFixture(app);
  const { buyer, quoteFor, rule, coal, other, token } = fixture;
  await rule("at_cost");
  await f.products().where({ document_id: coal.documentId }).update({ purchase_price: 300 });
  await f.products().where({ document_id: other.documentId }).update({ purchase_price: 200 });
  const items = fixture.items.slice(0, 2);
  if (unknown) items.shift();
  if (floor) {
    const product = await f.createProduct({ name: "Low", ruName: "Low", price: 200, purchasePrice: 194.05, stock: 20 });
    await fixture.approve(product);
    await f.linkSupplier(product);
    items.splice(0, items.length, { compositeId: product.compositeId, quantity: 1 });
  }
  const promocode = usePromo ? fixture.promo : null;
  const quote = await quoteFor({ lines: items, promocode });
  const prepare = (price) => app.prepare({
    items, promocode, expectedTotal: undefined, ...consent(price), contactMode: "noCall", paymentMethod,
  }, undefined, buyer);
  const draft = await prepare(quote);
  const reserve = async () => {
    const { ref, receipt } = await draft.submit();
    const id = Number(receipt.transaction_id);
    const current = () => strapi.db.query(ORDER_UID).findOne({ where: { id } });
    const order = await current();
    const { documentId } = order;
    const snapshot = (revision) => readPricing(strapi, documentId, revision);
    const read = async () => (await app.post("query", {
      ref, sessionVersion: buyer.sessionVersion, kind: "detail", customerSessionDigest: buyer.sessionDigest,
    }, token)).body;
    const staff = (kind, expectedRevision, fields = {}) => app.staff("order-money", {
      documentId, kind, expectedRevision, ...(kind && { actionId: randomUUID() }), ...fields,
    });
    const record = (expectedRevision, parcels) => staff("recordPacking", expectedRevision, { parcels });
    const decide = (p, decision = "accept", actor = buyer) => app.post("action", {
      customerSessionDigest: actor.sessionDigest, command: {
        kind: "decideProposal", ref, sessionVersion: actor.sessionVersion, expectedRevision: p.revision,
        proposalId: p.proposalId, decision,
      },
    }, token);
    const a = quote.lines.find((line) => line.compositeId === coal.compositeId)?.lineId;
    const b = quote.lines.find((line) => line.compositeId === other.compositeId)?.lineId;
    const split = [pack("first", 2000, [portion(a)]), pack("second", 1500, [portion(a), portion(b)])];
    const one = (cost, payer) => [pack("first", cost, quote.lines.map(({ lineId, quantity }) => portion(lineId, quantity)), payer)];
    const ship = () => f.updateOrder(order, { orderStatus: SHIPPED });
    return { ...fixture, receipt, id, documentId, order, current, snapshot, ref, draft, read, staff, record, decide, split, one, ship };
  };
  return { ...fixture, items, quote, prepare, draft, reserve };
}

test("split after estimate requires one decision and a fresh contents check before COD dispatch", async () => {
  const checkout = await basket();
  const { quote } = checkout;
  assert.equal(quote.goodsKop, 80000);
  assert.equal(quote.totalKop, 82000);
  const { order, record, split, staff, draft, receipt, read, decide, ship, current } = await checkout.reserve();
  assert.equal(order.orderStatus, CONFIRMED);
  const proposed = await record(1, split);
  assert.equal(proposed.totalKop, 83500);
  const canShipBeforeDecision = await ship().then(() => true, () => false);
  assert.equal(canShipBeforeDecision, false);
  const { proposal, money } = await read();
  assert.equal(proposal.proposalId, proposed.proposalId);
  assert.deepEqual([proposal.previousTotalKop, proposal.totalKop, proposal.packingKop], [82000, 83500, 3500]);
  assert.equal(money.dueKop, null);
  assert.equal((await decide(proposal, "accept", await app.account())).status, 403);
  const results = await Promise.all([decide(proposal), decide(proposal)]);
  assert.deepEqual(results.map(({ status }) => status), [200, 200]);
  assert.equal((await decide(proposal, "decline")).status, 409);
  const agreed = await read();
  assert.equal(agreed.money.totalKop, 83500);
  assert.equal(agreed.proposal, undefined);
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await staff("checkContents", agreed.revision);
  const checked = await current();
  assert.equal(checked.checkedRevision, checked.contentRevision);
  await ship();
  assert.equal((await decide(proposal)).status, 200);
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

test("reservation freezes the estimate, rejects changed fees and releases stock only once", async () => {
  const { draft, quote, items, quoteFor, prepare, coal } = await basket();
  assert.equal(quote.canSubmit, true);
  assert.equal(quote.packingState, "estimated");
  app.strapi.config.set("order-report.packingFee", 22);
  await assert.rejects(draft.submit(), /TOTAL_CHANGED/);
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(20));
  const retry = await prepare(await quoteFor({ lines: items }));
  const { receipt } = await retry.submit();
  assert.equal(receipt.totalKop, 82200);
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(18));
  app.strapi.config.set("customer-account.atCostEnabled", false);
  app.strapi.config.set("order-report.packingFee", 44);
  assert.deepEqual((await retry.submit()).receipt, receipt);
  const order = await app.strapi.db.query(ORDER_UID).findOne({ where: { id: Number(receipt.transaction_id) } });
  await app.f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual((await retry.submit()).receipt, receipt);
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(20));
});

test("unknown is not free and pending sales cannot starve the reconciliation queue", async () => {
  const { strapi } = app;
  const since = Date.now() + 10 * 24 * 60 * 60 * 1000;
  const sales = [];
  for (const unknown of [true, false, true]) {
    const checkout = await basket({ unknown });
    assert.equal(checkout.quote.canSubmit, true);
    assert.equal(checkout.quote.packingKop, unknown ? null : 2000);
    const sale = await checkout.reserve();
    assert.equal(sale.receipt.value, unknown ? null : 820);
    assert.equal((await sale.read()).money.collectibleKop, null);
    await assert.rejects(sale.ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    sales.push(sale);
  }
  const { items, buyer, quoteFor } = await basket();
  const ordinary = await quoteFor({ lines: items, choice: "ordinary" });
  const { receipt } = await (await app.prepare({ items, expectedTotal: undefined, ...consent(ordinary) }, undefined, buyer)).submit();
  await app.f.orders().whereIn("id", [...sales.map((s) => s.id), Number(receipt.transaction_id)]).update({ updated_at: new Date(since) });
  const { client } = createPricedSheet(strapi);
  const sync = () => reconcileOrders(strapi, { client, pauseMs: 0, now: new Date(since) });
  const result = await sync();
  assert.deepEqual([result.total, result.synced, result.failed, result.stopped], [4, 1, 0, false]);
  for (const { record, one, read, decide } of sales) {
    const result = await record(1, one(0));
    if (result.proposalId) assert.equal((await decide((await read()).proposal)).status, 200);
    assert.deepEqual([(await read()).money.packingState, (await read()).money.packingKop], ["final", 0]);
  }
  await app.f.orders().whereIn("id", sales.map((s) => s.id)).update({ updated_at: new Date(since) });
  assert.equal((await sync()).synced, 3);
  assert.equal((await sync()).unchanged, 4);
});

for (const [cost, payer, total] of [[1500, "store", 81500], [2000, "store", 82000], [3100, "carrier", 80000]]) {
  test(`an estimate settles without another decision for ${cost} paid by ${payer}`, async () => {
    const { record, one, read, staff, ship, documentId, current } = await (await basket()).reserve();
    const action = { documentId, actionId: randomUUID(), expectedRevision: 1, kind: "recordPacking", parcels: one(cost, payer) };
    const [a, b] = await Promise.all([app.staff("order-money", action), app.staff("order-money", action)]);
    assert.deepEqual(a, b);
    assert.equal(a.proposalId, null);
    assert.equal(a.totalKop, total);
    assert.equal((await read()).money.totalKop, total);
    assert.equal((await staff()).packingCostKop, payer === "store" ? cost : 0);
    assert.equal((await app.admin("order-money", { ...action, parcels: one(9900) })).status, 409);
    assert.equal((await record(a.revision, one(cost, payer))).revision, a.revision);
    assert.equal((await current()).contentRevision, 2);
    await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    await staff("checkContents", a.revision);
    await ship();
  });
}

test("cheaper ordinary basket preserves the real expense after the buyer changes terms", async () => {
  const { record, read, decide, one, staff, current, snapshot } = await (await basket({ floor: true })).reserve();
  const result = await record(1, one(2000));
  assert.equal(result.totalKop, 21405);
  const { proposal } = await read();
  assert.equal(proposal.ordinary.totalKop, 20000);
  assert.equal((await decide(proposal, "ordinary")).status, 200);
  assert.equal((await decide(proposal)).status, 409);
  const { money } = await read();
  assert.deepEqual([money.totalKop, money.goodsKop, money.packingKop, money.packingState], [20000, 20000, 0, "none"]);
  assert.equal((await staff()).packingCostKop, 2000);
  const saved = await current();
  assert.equal(saved.order[0].salePricing.unitKop, 20000);
  assert.equal((await snapshot(saved.contentRevision)).quote.choice, "ordinary");
});

test("an unchanged ordinary promotion remains available on a more expensive mixed offer", async () => {
  const { record, read, decide, one, staff, snapshot, current } = await (await basket({ usePromo: true })).reserve();
  await record(1, one(40000));
  const { proposal } = await read();
  assert.equal(proposal.totalKop, 120000);
  assert.equal(proposal.ordinary.totalKop, 118700);
  assert.deepEqual(proposal.ordinary.lines.map((line) => line.benefitLabel), ["promo", "product"]);
  assert.equal((await decide(proposal, "ordinary")).status, 200);
  const sale = await snapshot((await current()).contentRevision);
  assert.equal(sale.quote.totalKop, 118700);
  assert.equal(sale.quote.packingKop, 0);
  assert.equal(sale.privateTerms.promo.discount, 12);
  assert.equal((await staff()).packingCostKop, 40000);
});

test("a zero supplier estimate is not an explicit confirmation of free packing", async () => {
  app.strapi.config.set("order-report.packingFee", 0);
  const { quote } = await basket();
  assert.deepEqual([quote.packingState, quote.packingKop, quote.totalKop], ["unknown", null, null]);
});

test("a change request is distinct from refusal until the packing is revised", async () => {
  const { staffProposalStates } = await import("../src/order-portal/changes.js");
  const { record, split, one, read, decide, staff, ship, current, documentId } = await (await basket()).reserve();
  const label = async () => (await staffProposalStates(app.strapi, [await current()])).get(documentId);
  await record(1, split);
  const { proposal } = await read();
  assert.equal((await decide(proposal, "change")).status, 200);
  assert.equal((await read()).packing.decision, "change");
  assert.equal((await staff()).packing.state, "change");
  assert.equal(await label(), "changeRequested");
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await record((await current()).revision, one(1500));
  assert.equal((await staff()).packing.canCheck, true);
  assert.notEqual((await staff()).packing.state, "change");
  assert.equal(await label(), "superseded");
  assert.equal((await read()).packing.decision, null);
});

test("declined COD increase blocks dispatch, payment, checking and acceptance of an older allocation", async () => {
  const { documentId, record, one, read, decide, split, ship, current } = await (await basket()).reserve();
  await record(1, split);
  const older = (await read()).proposal;
  await record(older.revision, one(4500));
  assert.equal((await decide(older)).status, 409);
  const { proposal } = await read();
  assert.equal((await decide(proposal, "decline")).status, 200);
  assert.equal((await decide(proposal)).status, 409);
  assert.equal((await read()).proposal, undefined);
  for (const kind of ["checkContents", "payment", "packingCost"]) {
    const response = await app.admin("order-money", {
      documentId, actionId: randomUUID(), expectedRevision: (await current()).revision, kind,
      ...(kind !== "checkContents" && { amountKop: 100 }),
    });
    assert.ok([400, 409].includes(response.status));
  }
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
});

test("an unknown reservation needs explicit approval even for zero, and a cancellation restores only its units", async () => {
  const { record, one, read, decide, other, draft, receipt, current } = await (await basket({ unknown: true })).reserve();
  await record(1, one(0));
  const { proposal } = await read();
  assert.equal(proposal.previousTotalKop, null);
  assert.equal(proposal.totalKop, 20000);
  for (let i = 0; i < 2; i++) assert.equal((await decide(proposal, "cancel")).status, 200);
  assert.equal((await current()).orderStatus, CANCELLED);
  assert.deepEqual(await app.f.stock(other), Array(4).fill(20));
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

test("packing a paid order again requires consent for a top-up and exposes a smaller refund only once", async () => {
  const { record, one, split, staff, read, decide, current, ship } = await (await basket({ paymentMethod: "transfer" })).reserve();
  await record(1, one(2000));
  await staff("checkContents", 2);
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await staff("payment", 3, { amountKop: 82000 });
  await record(4, split);
  assert.equal((await current()).checkedRevision, null);
  const awaiting = await read();
  assert.equal(awaiting.money.paidKop, 82000);
  assert.equal(awaiting.money.totalKop, 82000);
  assert.equal((await decide(awaiting.proposal)).status, 200);
  const accepted = await read();
  assert.equal(accepted.money.collectibleKop, 1500);
  await staff("checkContents", accepted.revision);
  await staff("payment", accepted.revision + 1, { amountKop: 1500 });
  await record((await current()).revision, one(1500));
  const reduced = await read();
  assert.equal(reduced.money.refundDueKop, 2000);
  assert.equal(reduced.money.refundedKop, 0);
  await staff("checkContents", reduced.revision);
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await staff("refund", reduced.revision + 1, { amountKop: 2000 });
  await ship();
  assert.equal((await read()).money.netReceivedKop, 81500);
});

let messageId = 8000000;
async function packingTracking({ id }) {
  const { applyTracking } = await import("../src/order-tracking/operations.js");
  const { parseTracking } = await import("../src/order-tracking/commands.js");
  const { syncOrder } = await import("../src/order-tracking/sync.js");
  const { strapi, f } = app;
  const now = Date.parse("2026-12-20T12:00:00Z");
  await f.orders().where({ id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
  const track = (text) => applyTracking(strapi, id, parseTracking(text), {
    messageId: ++messageId, actor: "admin", admin: true, now: () => new Date(now),
  });
  const correct = async (text) => {
    const pending = await track(text);
    assert.equal(pending.outcome, "pending");
    assert.equal((await track(pending.text.match(/confirm [a-f0-9]+$/)[0])).outcome, "tracking");
  };
  const observe = async (codes) => {
    const previous = strapi.config.get("order-tracking");
    strapi.config.set("order-tracking", { mode: "live", apiKey: "test", verified: true });
    try {
      const response = await syncOrder(strapi, id, {
        now: () => now,
        fetchImpl: async (_, options) => {
          const { Documents } = JSON.parse(options.body).methodProperties;
          return Response.json({ success: true, data: Documents.map(({ DocumentNumber, Phone }, i) => ({
            Number: DocumentNumber, PhoneRecipient: Phone, StatusCode: String(codes[i]),
            OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "", DateCreated: "18-12-2026 13:00:00",
            RecipientDateTime: codes[i] === 9 ? "20.12.2026 12:00:00" : "",
          })) });
        },
      });
      await strapi.db.settleTransactionHooks();
      return response.outcome;
    } finally {
      strapi.config.set("order-tracking", previous);
    }
  };
  const number = () => String(99000000000000 + ++messageId);
  return { track, correct, observe, first: number(), second: number(), third: number() };
}

for (const [issued, firstKop, secondKop] of [[1, 32000, 51500], [2, 51500, 32000]]) {
  test("split quantities follow the physical parcel through a corrected and moved waybill, first " + issued, async () => {
    const sale = await (await basket()).reserve();
    const { record, split, read, decide, staff, current, documentId, draft, receipt } = sale;
    const { track, correct, first, second, third, observe } = await packingTracking(sale);
    const ledger = async () => (await app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
      where: { orderDocumentId: documentId, kind: "collection" }, orderBy: { id: "asc" },
    })).map((row) => Number(row.amountKop));
    await record(1, split);
    assert.equal((await track("1/2 " + first)).outcome, "rejected");
    assert.equal((await decide((await read()).proposal)).status, 200);
    assert.equal((await track("1/2 " + first)).outcome, "rejected");
    await staff("checkContents", (await current()).revision);
    assert.equal((await track(first)).outcome, "rejected");
    assert.equal((await track("1/2 " + first + ":" + split[1].allocations[1].lineId)).outcome, "rejected");
    assert.equal((await track("1/2 " + first + ":" + split[0].allocations[0].lineId)).outcome, "tracking");
    assert.equal((await track("2/2 " + second + ":" + split[1].allocations.map((item) => item.lineId))).outcome, "tracking");
    await observe(issued === 1 ? [9, 5] : [5, 9]);
    assert.deepEqual(await ledger(), [firstKop]);
    await correct("replace " + issued + "/2 " + third);
    await observe(issued === 1 ? [9, 5] : [5, 9]);
    assert.deepEqual(await ledger(), [firstKop]);
    await correct("remove 1");
    await correct("remove 2");
    assert.equal((await track("1/2 " + second)).outcome, "tracking");
    assert.equal((await track("2/2 " + first)).outcome, "tracking");
    await observe(issued === 1 ? [5, 9] : [9, 5]);
    assert.deepEqual(await ledger(), [firstKop]);
    assert.equal(await observe([9, 9]), "done");
    const delivered = (await current()).revision;
    await observe([9, 9]);
    assert.equal((await current()).revision, delivered);
    assert.deepEqual(await ledger(), [firstKop, secondKop]);
    const detail = await read();
    assert.equal(detail.money.paidKop, 83500);
    assert.doesNotMatch(JSON.stringify(detail), /parcelId|confirmedBy|confirmedAt|costKop|privateTerms/);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

test("packing withdrawal cannot erase a shortage, an unagreed charge or a previous handoff", async () => {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { record, one, read, decide, id, documentId, staff, current, ship, split } = await (await basket()).reserve();
  await record(1, one(2000));
  await staff("checkContents", 2);
  const remove = (reason) => changeOrderItems(app.strapi, id, {
    kind: "remove", lines: [{ position: split[0].allocations[0].lineId, quantity: 1 }], reason,
  });
  const first = (await remove("client_refused")).proposal;
  assert.equal((await staff()).packing.canWithdraw, true);
  await staff("withdrawProposal", first.revision);
  assert.equal((await decide(first)).status, 409);
  assert.equal((await read()).proposal, undefined);
  const second = (await remove("supplier_out")).proposal;
  assert.equal((await app.admin("order-money", { documentId, expectedRevision: second.revision,
    kind: "withdrawProposal", actionId: randomUUID() })).status, 409);
  assert.equal((await decide(second)).status, 200);
  assert.equal((await current()).checkedRevision, null);
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  const pending = await read();
  assert.equal(pending.money.goodsKop, 50000);
  assert.equal(pending.money.collectibleKop, null);
  assert.deepEqual((await staff()).packing.parcels, []);
});

test("private transfer details and the reminder require the current verified paid amount and owner", async () => {
  const { strapi } = app;
  const { ref, buyer, read, staff, record, split, one, decide, id, token } =
    await (await basket({ paymentMethod: "transfer" })).reserve();
  const details = (expectedRevision, intent = "view", actor = buyer) => app.post("action", {
    customerSessionDigest: actor.sessionDigest, command: {
      kind: "paymentDetails", ref, expectedRevision, intent, sessionVersion: actor.sessionVersion,
    },
  }, token);
  const sample = "SYNTHETIC TRANSFER";
  strapi.config.set("order-portal.paymentDetails", sample);
  try {
    assert.equal((await details(1)).status, 409);
    await record(1, one(1500));
    assert.equal((await details(2, "copy")).status, 409);
    await staff("checkContents", 2);
    assert.equal((await details(3, "view", await app.account())).status, 403);
    const view = await read();
    assert.equal(JSON.stringify(view).includes(sample), false);
    assert.equal(view.transfer.amountKop, 81500);
    assert.equal(view.transfer.reminder, false);
    assert.equal((await details(3)).body.details, sample);
    assert.equal((await details(3, "copy")).body.amountKop, 81500);
    await app.f.orders().where({ id }).update({ checked_at: new Date(Date.now() - 25 * 3600000) });
    assert.equal((await read()).transfer.reminder, true);
    assert.equal((await staff()).packing.reminder, true);
    await record(3, split);
    assert.equal((await details(3, "copy")).status, 409);
    assert.equal((await details(4)).status, 409);
    assert.equal((await read()).transfer, undefined);
    assert.equal((await staff()).packing.reminder, false);
    const { proposal } = await read();
    assert.deepEqual(proposal.parcels.map(({ packingKop }) => packingKop), [2000, 1500]);
    assert.equal(JSON.stringify(proposal.parcels).includes("parcelId"), false);
    await decide(proposal);
    await staff("checkContents", 5);
    assert.equal((await read()).transfer.reminder, false);
    await app.f.orders().where({ id }).update({ checked_at: new Date(Date.now() - 25 * 3600000) });
    assert.equal((await staff()).packing.reminder, true);
    const pay = async (revision, amountKop) => {
      const fields = { amountKop, actionId: randomUUID() };
      const result = await staff("payment", revision, fields);
      assert.equal(result.packingCostKop, 3500);
      assert.equal(result.packing.reminder, false);
      assert.deepEqual(await staff("payment", revision, fields), result);
      assert.deepEqual(await staff(), result);
    };
    await pay(6, 82000);
    assert.equal((await details(7)).body.amountKop, 1500);
    assert.equal((await read()).transfer.reminder, false);
    await pay(7, 1500);
    assert.equal((await details(8)).status, 409);
    assert.equal((await read()).transfer, undefined);
  } finally {
    strapi.config.set("order-portal.paymentDetails", "");
  }
});

test("a simultaneous destination edit cannot release an old check or keep it across cancellation", async () => {
  const { record, one, staff, order, current, ship } = await (await basket()).reserve();
  await record(1, one(1500));
  await staff("checkContents", 2);
  await assert.rejects(app.f.updateOrder(order, { name: "Edited", orderStatus: SHIPPED }),
    { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await app.f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
  await app.f.updateOrder(order, { orderStatus: CONFIRMED });
  assert.equal((await current()).checkedRevision, null);
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await staff("checkContents", (await current()).revision);
  await ship();
});

for (const ordinary of [true, false]) {
  test("staff post tracks the original reservation and the " + (ordinary ? "ordinary fallback" : "final packing"), async () => {
    const { join } = await import("node:path");
    const { load, SRC } = await import("./support/storefront-modules.mjs");
    const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
    const { displayMatchesOrder } = await import("../src/order-telegram/posts.js");
    const { patchPostTexts } = await import("../src/order-telegram/post-body.js");
    const { readPostDisplay } = await import("../src/order-telegram/post-display.js");
    const { orderViewOf } = await import("../src/api/order/utils/order-item-changes.js");
    const { record, current, read, one, decide, order, id } = await (await basket({ floor: ordinary })).reserve();
    const posts = buildStoredOrderPosts(order, id);
    const base = posts.map(({ text }) => text);
    const display = readPostDisplay(posts.map((post, i) => ({ ...post, messageId: i + 1 })));
    assert.ok(await displayMatchesOrder(app.strapi, display, order));
    assert.doesNotMatch(base.join(""), /До сплати/);
    await record(1, one(1500));
    if (ordinary) await decide((await read()).proposal, "ordinary");
    const sale = await current();
    assert.deepEqual(buildStoredOrderPosts(sale, id), posts);
    assert.ok(await displayMatchesOrder(app.strapi, display, sale));
    const view = await orderViewOf(app.strapi, sale, app.strapi.db.connection);
    const refreshed = patchPostTexts(base, view, { display }).join("");
    assert.match(refreshed, ordinary ? /До сплати.*200 грн/ : /До сплати.*815 грн/);
    assert.match(refreshed, ordinary ? /Пакування.* 0 грн/ : /Пакування.* 15 грн/);
  });
}

test("recovery with only a private attempt key retains the original transfer and contact choices", async () => {
  const { receipt, draft, buyer, token } = await (await basket({ paymentMethod: "transfer" })).reserve();
  const { pricingVersion, quoteId, expectedTotalKop, expectedGoodsKop, packingState, paymentMethod, ...fields } = draft.checkout;
  const checkout = { ...fields, contactMode: "call", expectedTotal: 0 };
  const lookup = (change, replayOnly = true) => app.post("submit", {
    checkout: { ...checkout, ...change }, sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest, replayOnly,
  }, token);
  const replay = await lookup();
  assert.deepEqual(replay.body.receipt, receipt);
  assert.equal(replay.body.noCall, true);
  assert.equal((await lookup({ city: "Other" })).status, 409);
  assert.equal((await lookup({}, false)).status, 409);
});
