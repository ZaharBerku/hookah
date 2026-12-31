import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, SHIPPED } from "./order-fixtures.mjs";
import { claimsApp } from "./support/claims.mjs";
import { consent } from "./support/customer-pricing.mjs";
import { createPricedSheet } from "./support/priced-sheet.mjs";
import { LIMIT } from "../src/customer-account/types.js";
import { pack, packingBasket, portion } from "./support/packing-basket.mjs";
import { reconcileOrders } from "../src/order-report/reconcile.js";

let app;
before(async () => { app = await claimsApp("customer_packing"); });
beforeEach(async () => {
  await app.strapi.db.query(LIMIT).deleteMany({ where: {} });
  app.strapi.config.set("order-report.packingFee", 20);
});
after(() => app?.stop());

const basket = (options) => packingBasket(app, options);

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
  const track = (text, matchesPost) => applyTracking(strapi, id, parseTracking(text), {
    messageId: ++messageId, actor: "admin", admin: true, now: () => new Date(now), matchesPost,
  });
  const correct = async (text) => {
    const pending = await track(text);
    assert.equal(pending.outcome, "pending");
    assert.equal((await track(pending.text.match(/📦(👍 \d{15})$/u)[1])).outcome, "tracking");
  };
  const observe = async (codes, phone, fields = {}) => {
    const previous = strapi.config.get("order-tracking");
    strapi.config.set("order-tracking", { mode: "live", apiKey: "test", verified: true });
    try {
      const response = await syncOrder(strapi, id, {
        now: () => now,
        fetchImpl: async (_, options) => {
          const { Documents } = JSON.parse(options.body).methodProperties;
          return Response.json({ success: true, data: Documents.map(({ DocumentNumber, Phone }, i) => ({
            Number: DocumentNumber, PhoneRecipient: phone ?? Phone, StatusCode: String(codes[i]),
            OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "", DateCreated: "18-12-2026 13:00:00",
            RecipientDateTime: codes[i] === 9 ? "20.12.2026 12:00:00" : "", ...fields,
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

async function checkedParcels(split = false) {
  const sale = await (await basket()).reserve();
  const { record, one, decide, read, staff, current, documentId } = sale;
  const tracking = await packingTracking(sale);
  await record(1, split ? sale.split : one(1500));
  if (split) await decide((await read()).proposal);
  await staff("checkContents", (await current()).revision);
  const { track, first, second } = tracking;
  assert.equal((await track(split ? "1/2 " + first : first)).outcome, "tracking");
  if (split) assert.equal((await track("2/2 " + second)).outcome, "tracking");
  const ledger = async () => (await app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
    where: { orderDocumentId: documentId }, orderBy: { id: "asc" },
  })).map((row) => [row.kind, Number(row.amountKop)]);
  const edit = (data) => app.f.updateOrder(sale.order, data);
  return { ...sale, ...tracking, ledger, edit };
}

test("a corrected recipient after handoff requires fresh carrier evidence and collects once", async () => {
  const { edit, observe, staff, current, ledger, read, track, second } = await checkedParcels();
  assert.equal(await observe([5]), "shipped");
  await edit({ lastName: "Corrected" });
  assert.equal((await read()).parcels[0].ttn, undefined);
  assert.equal((await staff()).packing.canCheck, false);
  const replies = [];
  for (const command of [second, "replace 1/1 " + second]) {
    const result = await track(command);
    assert.equal(result.outcome, "rejected");
    replies.push(result.text);
    assert.equal((await current()).orderStatus, SHIPPED);
    assert.equal((await read()).parcels[0].ttn, undefined);
  }
  assert.equal(await observe([9], "380671111111"), "problem");
  assert.deepEqual(await ledger(), []);
  await edit({ lastName: "Verified" });
  assert.equal(await observe([9]), "done");
  await observe([9]);
  assert.deepEqual(await ledger(), [["collection", 81500]]);
  assert.equal((await current()).orderStatus, DONE);
  assert.equal((await staff()).money.paid, true);
  for (const text of replies) {
    assert.match(text, /ТТН не змінено/);
    assert.match(text, /отримувача.*менеджером.*перевізником/);
    assert.doesNotMatch(text, /зніми|поверни статус/);
  }
});

test("a corrected recipient after dispatch permits manual completion and actual payment", async () => {
  const { edit, observe, staff, current, ledger } = await checkedParcels();
  assert.equal(await observe([5]), "shipped");
  await edit({ lastName: "Corrected" });
  await edit({ orderStatus: DONE });
  assert.deepEqual(await ledger(), []);
  await staff("payment", (await current()).revision, { amountKop: 81500 });
  assert.deepEqual(await ledger(), [["payment", 81500]]);
});

test("a partial handoff preserves checked allocations across a correction and cancellation", async () => {
  const { edit, observe, ledger, staff, current, ship, correct } = await checkedParcels(true);
  assert.equal(await observe([5, 1]), "waiting");
  await edit({ lastName: "Corrected" });
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await observe([9, 1]);
  assert.deepEqual(await ledger(), [["collection", 32000]]);
  await edit({ orderStatus: CANCELLED });
  await edit({ orderStatus: CONFIRMED });
  await correct("resume");
  await observe([9, 5]);
  assert.equal((await staff()).packing.canEdit, false);
  assert.equal(await observe([9, 9]), "done");
  assert.equal((await current()).paid, true);
  assert.deepEqual(await ledger(), [["collection", 32000], ["collection", 51500]]);
});

test("a later contents check cannot erase an earlier verified handoff during a second correction", async () => {
  const { edit, observe, ledger, staff, current, ship } = await checkedParcels(true);
  assert.equal(await observe([5, 1]), "waiting");
  await edit({ lastName: "Corrected" });
  assert.equal((await staff()).packing.canCheck, true);
  await staff("checkContents", (await current()).revision);
  await edit({ lastName: "Verified" });
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  await observe([9, 1]);
  assert.deepEqual(await ledger(), [["collection", 32000]]);
  await observe([9, 9]);
  assert.deepEqual(await ledger(), [["collection", 32000], ["collection", 51500]]);
});

test("an unverified label cannot preserve payment or dispatch permissions on a recipient edit", async () => {
  const { edit, observe, staff, ship, current, ledger, documentId } = await checkedParcels();
  assert.equal(await observe([5], "380671111111"), "problem");
  await edit({ lastName: "Corrected" });
  await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
  assert.equal((await app.admin("order-money", { documentId, kind: "payment", actionId: randomUUID(),
    expectedRevision: (await current()).revision, amountKop: 5 })).status, 400);
  assert.equal((await staff()).packing.checked, false);
  assert.deepEqual(await ledger(), []);
});

test("ordinary terms allow measured parcels to change without moving the agreed sale", async () => {
  const sale = await (await basket({ usePromo: true })).reserve();
  const { record, split, one, read, decide, staff, current, snapshot } = sale;
  const { track, first, observe } = await packingTracking(sale);
  await record(1, [{ ...split[0], costKop: 40000 }, split[1]]);
  await decide((await read()).proposal, "ordinary");
  const ordinary = await snapshot((await current()).contentRevision);
  await staff("checkContents", (await current()).revision);
  assert.equal((await app.admin("order-money", {
    documentId: sale.documentId, expectedRevision: (await current()).revision, kind: "recordPacking", actionId: randomUUID(),
    parcels: [{ ...split[0], costKop: Number.MAX_SAFE_INTEGER }, split[1]],
  })).status, 400);
  const revised = await record((await current()).revision, one(2150));
  assert.equal(revised.packing.canEdit, true);
  assert.equal(revised.proposalId, null);
  assert.equal(revised.packingCostKop, 2150);
  assert.equal((await current()).checkedRevision, null);
  assert.deepEqual((await snapshot((await current()).contentRevision)).quote, ordinary.quote);
  assert.equal((await read()).money.packingKop, 0);
  assert.equal((await track(first)).outcome, "rejected");
  await staff("checkContents", revised.revision);
  assert.equal((await track(first)).outcome, "tracking");
  assert.equal(await observe([9]), "done");
  assert.equal((await read()).money.paidKop, 118700);
});

test("an explicit personal choice keeps a decrease over the same ordinary alternative", async () => {
  const { record, read, decide, one, staff, current } = await (await basket({ floor: true })).reserve();
  await record(1, one(2000));
  const { proposal } = await read();
  assert.equal(proposal.ordinary.totalKop, 20000);
  await decide(proposal);
  await staff("checkContents", (await current()).revision);
  for (const cost of [1500, 1300]) {
    const updated = await record((await current()).revision, one(cost));
    assert.equal(updated.proposalId, null);
    assert.equal(updated.packing.canCheck, true);
    assert.equal((await read()).money.totalKop, 19405 + cost);
    assert.equal((await read()).proposal, undefined);
  }
  await record((await current()).revision, one(1700));
  assert.equal((await read()).proposal.ordinary.totalKop, 20000);
});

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
    const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
    const { SHEET: { income } } = await import("../src/order-report/layout.js");
    const sheet = createPricedSheet(app.strapi);
    await syncOrderToSheet(app.strapi, sheet.client, sale.id);
    assert.deepEqual(["G", "I", "W", "AG", "Z", "AB", "AE", "AF"].map((key) => sheet.cell(income, key + "2")),
      [835, "Частково", 0, 35, 35, 0, firstKop / 100, 0]);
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
    await syncOrderToSheet(app.strapi, sheet.client, sale.id);
    assert.deepEqual(["I", "W", "AB", "AE"].map((key) => sheet.cell(income, key + "2")), ["Так", undefined, 0, 835]);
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

for (const [stage, paymentMethod, unknown] of [
  ["unmeasured", "transfer", false], ["unmeasured", "transfer", true],
  ["unmeasured", "cod", false], ["unmeasured", "cod", true],
  ["measured", "transfer", false], ["checked", "cod", false],
]) {
  test(`removing the final at-cost line requires a fresh check: ${stage}, ${paymentMethod}, unknown=${unknown}`, async (t) => {
    const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
    const checkout = await basket({ mixed: true, paymentMethod, unknown });
    const { id, record, one, decide, staff, current, read, ship } = await checkout.reserve();
    app.strapi.config.set("order-portal.paymentDetails", "TEST ACCOUNT");
    t.after(() => app.strapi.config.set("order-portal.paymentDetails", ""));
    if (stage !== "unmeasured") await record(1, one(1500));
    if (stage === "checked") await staff("checkContents", 2);
    const lines = checkout.quote.lines.filter((line) => line.benefitLabel === "at_cost")
      .map(({ lineId, quantity }) => ({ position: lineId, quantity }));
    const changes = paymentMethod === "cod" ? lines.map((line) => [line]) : [lines];
    for (const group of changes) {
      const { proposal } = await changeOrderItems(app.strapi, id, {
        kind: "remove", reason: "client_refused", lines: group,
      });
      assert.equal((await decide(proposal)).status, 200);
    }
    const detail = await read();
    assert.deepEqual([detail.money.totalKop, detail.money.packingKop, detail.transfer], [25000, 0, undefined]);
    assert.equal((await current()).checkedRevision, null);
    await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    const view = await staff();
    assert.equal(view.packing.canCheck, true);
    assert.equal(view.packing.personal, false);
    assert.deepEqual(view.packing.parcels, []);
    assert.equal(view.paymentHeld, true);
    await staff("checkContents", (await current()).revision);
    assert.equal((await staff()).paymentHeld, false);
    if (paymentMethod === "transfer") {
      assert.equal((await read()).transfer.amountKop, 25000);
      await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
      assert.equal((await staff("payment", (await current()).revision, { amountKop: 25000 })).money.paid, true);
    }
    await ship();
  });
}

test("an unchecked sale remains held for staff after the last at-cost line is removed", async () => {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { id, record, one, decide, split, staff, current } = await (await basket({ mixed: true })).reserve();
  await record(1, one(1500));
  await staff("checkContents", 2);
  const { proposal } = await changeOrderItems(app.strapi, id, {
    kind: "remove", reason: "client_refused",
    lines: [{ position: split[0].allocations[0].lineId, quantity: 2 },
      { position: split[1].allocations[1].lineId, quantity: 1 }],
  });
  assert.equal((await decide(proposal)).status, 200);
  const view = await staff();
  assert.equal(view.packing.personal, false);
  assert.deepEqual(view.packing.parcels, []);
  assert.equal(view.paymentHeld, true);
  await staff("checkContents", (await current()).revision);
  assert.equal((await staff()).paymentHeld, false);
  assert.equal((await staff("payment", (await current()).revision, { amountKop: 25000 })).money.paid, true);
});

for (const decision of ["change", "cancel"]) {
  test("a simple packing decline allows only a fresh owner request to " + decision, async () => {
    const { record, split, read, decide, other, current } = await (await basket()).reserve();
    await record(1, split);
    const { proposal } = await read();
    assert.equal((await decide(proposal, "decline")).status, 200);
    const declined = await read();
    assert.equal(declined.proposal, undefined);
    assert.equal(declined.packing.followUp.proposalId, proposal.proposalId);
    const follow = { ...declined.packing.followUp, revision: declined.revision };
    assert.equal((await decide(proposal, decision)).status, 409);
    assert.equal((await decide(follow)).status, 409);
    assert.equal((await decide(follow, decision, await app.account())).status, 403);
    for (let i = 0; i < 2; i++) assert.equal((await decide(follow, decision)).status, 200);
    assert.equal((await read()).packing.followUp, undefined);
    assert.equal((await decide(follow, decision === "change" ? "cancel" : "change")).status, 409);
    assert.equal((await current()).orderStatus, decision === "cancel" ? CANCELLED : CONFIRMED);
    assert.deepEqual(await app.f.stock(other), Array(4).fill(decision === "cancel" ? 20 : 19));
  });
}

test("a later packing offer invalidates all follow-up actions from the earlier decline", async () => {
  const { record, split, read, decide, one } = await (await basket()).reserve();
  await record(1, split);
  const { proposal } = await read();
  await decide(proposal, "decline");
  const declined = await read();
  await record(declined.revision, one(2700));
  const current = await read();
  assert.equal(current.packing.followUp, undefined);
  for (const revision of [declined.revision, current.revision]) {
    for (const action of ["change", "cancel", "accept", "ordinary"]) {
      assert.equal((await decide({ ...proposal, revision }, action)).status, 409);
    }
  }
  assert.equal((await decide(current.proposal)).status, 200);
});

test("a moved label leaves its old slot open only to unambiguous free positions", async () => {
  const sale = await (await basket({ mixed: true })).reserve();
  const { record, read, decide, staff, current, split } = sale;
  const { track, first, second, third, correct } = await packingTracking(sale);
  const a = split[0].allocations[0].lineId;
  const b = split[1].allocations[1].lineId;
  const c = sale.order.order.find((item) => item.compositeId === sale.pod.compositeId).lineId;
  await record(1, [pack("a", 2000, [portion(a, 2)]), pack("b", 1000, [portion(b)]), pack("c", 100, [portion(c)])]);
  await decide((await read()).proposal);
  await staff("checkContents", (await current()).revision);
  assert.equal((await track("1/3 " + first)).outcome, "tracking");
  await correct("remove 1");
  assert.equal((await track("2/3 " + first)).outcome, "tracking");
  assert.equal((await track("1/3 " + second)).outcome, "rejected");
  assert.equal((await track("1/3 " + second + ":" + a)).outcome, "rejected");
  assert.equal((await track("1/3 " + second + ":" + b)).outcome, "tracking");
  assert.equal((await track("3/3 " + third + ":" + b)).outcome, "rejected");
  assert.equal((await track("3/3 " + third + ":" + c)).outcome, "tracking");
});

test("a moved label cannot select between two free parcels with the same positions", async () => {
  const sale = await (await basket()).reserve();
  const { record, read, decide, staff, current, split } = sale;
  const { track, first, second, correct } = await packingTracking(sale);
  const a = split[0].allocations[0].lineId;
  const b = split[1].allocations[1].lineId;
  await record(1, [pack("b", 1000, [portion(b)]), pack("a1", 1000, [portion(a)]), pack("a2", 1000, [portion(a)])]);
  await decide((await read()).proposal);
  await staff("checkContents", (await current()).revision);
  assert.equal((await track("1/3 " + first)).outcome, "tracking");
  await correct("remove 1");
  assert.equal((await track("2/3 " + first)).outcome, "tracking");
  assert.equal((await track("1/3 " + second + ":" + a)).outcome, "rejected");
});

async function rejectPackedWaybill(t, sale, slot, register) {
  const { registerOrderPosts, recordThread, linesMatchPost } = await import("../src/order-telegram/posts.js");
  const { readReviews, claimReview, finishReview } = await import("../src/order-tracking/reviews.js");
  const { decideReview } = await import("../src/order-tracking/decisions.js");
  const { strapi, f } = app;
  const { id, read } = sale;
  const labels = await packingTracking(sale);
  await f.orders().where({ id }).update({ address: "Київ", department: "Відділення №1" });
  const chat = { channelId: -100101, groupId: -100102 };
  const telegram = strapi.config.get("order-telegram");
  const tracking = strapi.config.get("order-tracking");
  t.after(() => {
    strapi.config.set("order-telegram", telegram);
    strapi.config.set("order-tracking", tracking);
  });
  strapi.config.set("order-telegram", chat);
  const channelMessageId = ++messageId;
  const threadId = ++messageId;
  const { join } = await import("node:path");
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const [post] = buildStoredOrderPosts(sale.order, id);
  await registerOrderPosts(strapi, id, [{ ...post, messageId: channelMessageId }]);
  await recordThread(strapi, { channelMessageId, threadMessageId: threadId });
  const received = (await read()).money.netReceivedKop;
  assert.equal(received, sale.order.paymentMethod === "transfer" ? 81500 : 0);
  await register(labels);
  assert.equal(await labels.observe([9], undefined, { CityRecipient: "Київ", WarehouseRecipientNumber: "5" }), "problem");
  strapi.config.set("order-tracking", { mode: "live", apiKey: "test", verified: true });
  const entry = (await readReviews(strapi, f.db, [id])).get(id)?.get(slot);
  assert.equal(entry?.evidence?.phase, "pending");
  const prompt = await claimReview(strapi, entry.id);
  const target = ++messageId;
  assert.equal(await finishReview(strapi, prompt, { messageId: target }), true);
  const buttons = await claimReview(strapi, entry.id);
  assert.equal(await finishReview(strapi, buttons, {}), true);
  const vote = { ...chat, threadId, messageId: target, token: buttons.token, actorId: 501, action: "no" };
  assert.equal((await decideReview(strapi, vote)).outcome, "rejected");
  assert.equal((await decideReview(strapi, vote)).outcome, "stale");
  assert.equal((await read()).money.netReceivedKop, received);
  const track = (text) => labels.track(text, (order) => linesMatchPost(strapi, order));
  return { ...labels, track, retry: (action) => decideReview(strapi, { ...vote, action }) };
}

test("rejecting a moved waybill reserves its physical parcel even with identical positions", async (t) => {
  const sale = await (await basket()).reserve();
  const { record, read, decide, staff, current, split } = sale;
  const a = split[0].allocations[0].lineId;
  const b = split[1].allocations[1].lineId;
  await record(1, [pack("b", 1000, [portion(b)]), pack("a1", 1000, [portion(a)]), pack("a2", 2000, [portion(a)])]);
  await decide((await read()).proposal);
  await staff("checkContents", (await current()).revision);
  const { track, first, second, third, observe } = await rejectPackedWaybill(t, sale, 3, async ({ track, first, correct }) => {
    assert.equal((await track("2/3 " + first)).outcome, "tracking");
    await correct("remove 2");
    assert.equal((await track("3/3 " + first)).outcome, "tracking");
  });
  assert.equal((await track("2/3 " + first)).outcome, "rejected");
  assert.equal((await track("2/3 " + second)).outcome, "rejected");
  assert.equal((await track("3/3 " + third)).outcome, "tracking");
  await observe([9]);
  await observe([9]);
  assert.equal((await read()).money.netReceivedKop, 31000);
});

async function rejectedPacking(t, { split = false, paymentMethod = "cod" } = {}) {
  const sale = await (await basket({ paymentMethod })).reserve();
  await sale.record(1, split ? sale.split : sale.one(1500));
  if (split) assert.equal((await sale.decide((await sale.read()).proposal)).status, 200);
  const check = async () => sale.staff("checkContents", (await sale.current()).revision);
  await check();
  if (paymentMethod === "transfer") {
    await sale.staff("payment", (await sale.current()).revision, { amountKop: (await sale.read()).money.dueKop });
  }
  const labels = await rejectPackedWaybill(t, sale, split ? 2 : 1, async ({ track, first }) => {
    assert.equal((await track((split ? "2/2 " : "") + first)).outcome, "tracking");
  });
  return { ...sale, ...labels, check };
}

for (const repack of [false, true]) {
  test("one rejected parcel can be replaced exactly once after a contents check, repack " + repack, async (t) => {
    const { one, record, decide, read, current, check, first, second, track, retry, observe, other, documentId } =
      await rejectedPacking(t);
    const stock = await app.f.stock(other);
    const pending = await track("➖ 1");
    assert.equal(pending.outcome, "pending");
    const confirm = pending.text.match(/📦(👍 \d{15})$/u)[1];
    const parcels = one(repack ? 1800 : 1500);
    if (repack) parcels[0].parcelId = "repacked";
    await record((await current()).revision, parcels);
    if (repack) {
      assert.equal((await track(second)).outcome, "rejected");
      assert.equal((await decide((await read()).proposal)).status, 200);
      assert.equal((await track(second)).outcome, "rejected");
      await check();
    }
    assert.equal((await track(first)).outcome, "rejected");
    assert.equal((await track(second)).outcome, "tracking");
    assert.equal((await track(confirm)).outcome, "rejected");
    for (const action of ["yes", "no"]) assert.equal((await retry(action)).outcome, "stale");
    const amount = (await read()).money.dueKop;
    assert.equal(amount, repack ? 81800 : 81500);
    assert.equal(await observe([9]), "done");
    await observe([9]);
    const ledger = await app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
      where: { orderDocumentId: documentId, kind: "collection" },
    });
    assert.deepEqual(ledger.map(({ amountKop }) => Number(amountKop)), [amount]);
    assert.equal((await read()).money.dueKop, 0);
    assert.deepEqual(await app.f.stock(other), stock);
  });
}

test("a confirmed repack invalidates an earlier reservation removal before replacement", async (t) => {
  const { record, current, one, track, check, first, second } = await rejectedPacking(t);
  const pending = await track("➖ 1");
  assert.equal(pending.outcome, "pending");
  await record((await current()).revision, one(1200));
  await check();
  assert.equal((await track(pending.text.match(/📦(👍 \d{15})$/u)[1])).outcome, "rejected");
  assert.equal((await track(first)).outcome, "rejected");
  assert.equal((await track(second)).outcome, "tracking");
});

test("a lower price on the same repacked goods holds replacement until the refund", async (t) => {
  const { record, current, one, track, check, staff, second } = await rejectedPacking(t, { paymentMethod: "transfer" });
  await record((await current()).revision, one(1200));
  await check();
  const blocked = await track(second);
  assert.equal(blocked.outcome, "rejected");
  assert.doesNotMatch(blocked.text, /📦➖/u);
  await staff("refund", (await current()).revision, { amountKop: 300 });
  assert.equal((await track(second)).outcome, "tracking");
});

for (const single of [false, true]) {
  test("reassigned split goods require confirmed release of the reserved slot, merged " + single, async (t) => {
    const { record, current, one, split, check, track, correct, first, second, third, retry, read, decide, observe } =
      await rejectedPacking(t, { split: true });
    const revised = single ? one(1200) : split.map((parcel, i) => ({ ...parcel, allocations: split[1 - i].allocations }));
    await record((await current()).revision, revised);
    const { proposal } = await read();
    if (proposal) assert.equal((await decide(proposal)).status, 200);
    await check();
    const prefix = single ? "" : "1/2 ";
    assert.equal((await track(prefix + first)).outcome, "rejected");
    const refused = await track(prefix + second);
    assert.equal(refused.outcome, "rejected");
    assert.match(refused.text, /📦➖ 2.*підтверд/iu);
    assert.doesNotMatch(refused.text, /📦➖ 1/u);
    await correct("➖ 2");
    assert.equal((await track(prefix + second)).outcome, "tracking");
    if (!single) assert.equal((await track("2/2 " + third)).outcome, "tracking");
    assert.equal((await retry("yes")).outcome, "stale");
    assert.equal(await observe(single ? [9] : [9, 9]), "done");
    assert.equal((await read()).money.dueKop, 0);
  });
}

test("one repacked parcel with the same line numbers but fewer units needs an explicit release", async (t) => {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { id, record, one, current, split, decide, check, track, second } = await rejectedPacking(t);
  const position = split[0].allocations[0].lineId;
  const { proposal } = await changeOrderItems(app.strapi, id, {
    kind: "remove", reason: "client_refused", lines: [{ position, quantity: 1 }],
  });
  assert.equal((await decide(proposal)).status, 200);
  const parcels = one(1200);
  parcels[0].allocations.find(({ lineId }) => lineId === position).quantity = 1;
  await record((await current()).revision, parcels);
  await check();
  const refused = await track(second);
  assert.equal(refused.outcome, "rejected");
  assert.match(refused.text, /📦➖ 1.*підтверд/iu);
});

test("only one sender can claim a new reserved noCall order without parts", async () => {
  const { claimOrderNotification } = await import("../src/api/order/utils/order-notification.js");
  const { id } = await (await basket()).reserve();
  const claim = () => claimOrderNotification(app.strapi, id);
  const results = await Promise.all([claim(), claim()]);
  assert.equal(results.filter((result) => result.claimed).length, 1);
});

for (const accepted of [true, false]) {
  test("noCall recovery sends the correct pending staff post once, agreement " + accepted, async () => {
    const { join } = await import("node:path");
    const { load, SRC } = await import("./support/storefront-modules.mjs");
    const { createOrderNotifier } = load(join(SRC, "lib/orderNotifier.ts"));
    const { claimDelivery, recordPart } = await import("../src/order-telegram/delivery.js");
    const { postsOf } = await import("../src/order-telegram/post-reads.js");
    const { fakeClient } = await import("./support/telegram-client.mjs");
    const { strapi } = app;
    strapi.orderTelegramClient = fakeClient();
    strapi.config.set("order-telegram", { channelId: -100101, groupId: -100102 });
    const { buyer, draft, token, reserve } = await basket({ paymentMethod: "transfer" });
    const submit = async () => (await app.post("submit", {
      checkout: draft.checkout, sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest,
    }, token)).body;
    const first = await submit();
    const id = Number(first.receipt.transaction_id);
    const messages = [];
    const notify = () => createOrderNotifier({
      delivery: {
        claimNotification: (key, data) => claimDelivery(strapi, Number(key), data),
        recordPart: (key, data) => recordPart(strapi, Number(key), data),
        timeLeft: () => 60000, callMs: 2000,
        sendPart: async (text) => { messages.push(text); return ++messageId; },
      },
    }).notifyOrder(first.notification, id);
    const recovered = await submit();
    assert.deepEqual(recovered.receipt, first.receipt);
    assert.deepEqual(recovered.notification, first.notification);
    await Promise.all([notify(), notify()]);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /^👌 Підтверджено.*без дзвінка.*суму не погоджено/);
    assert.match(messages[0], /пакування.*картці/i);
    assert.match(messages[0], /Зарезервовані товари.*800 грн/);
    assert.doesNotMatch(messages[0], /До сплати/);
    assert.equal((await submit()).notification, undefined);
    await strapi.db.settleTransactionHooks();
    assert.equal((await postsOf(strapi, id)).length, 1);
    const { refreshOrderHeader } = await import("../src/order-telegram/header.js");
    const header = async () => {
      await strapi.db.settleTransactionHooks();
      await refreshOrderHeader(strapi, id);
      const [post] = await postsOf(strapi, id);
      const firstLine = post.text.split("\n")[0];
      assert.match(firstLine, /^👌 Підтверджено · без дзвінка/);
      assert.doesNotMatch(firstLine, /system/);
      assert.ok(firstLine.length <= 120);
      return firstLine;
    };
    assert.match(await header(), /суму не погоджено.*пакування.*картці/);
    const { record, read, decide, split, staff } = await reserve();
    await record(1, split);
    if (accepted) {
      await decide((await read()).proposal);
      assert.match(await header(), /перевір комплектацію/);
      await staff("checkContents", (await read()).revision);
      assert.doesNotMatch(await header(), /не погоджено|перевір/);
      await record((await read()).revision, [{ ...split[0], costKop: 2500 }, split[1]]);
      const pending = await header();
      assert.match(pending, /Чекаємо згоди/);
      assert.doesNotMatch(pending, /перевір комплектацію/);
    }
    await decide((await read()).proposal, "cancel");
    for (let i = 0; i < 2; i++) {
      await strapi.db.settleTransactionHooks();
      await refreshOrderHeader(strapi, id);
      const [cancelled] = await postsOf(strapi, id);
      assert.match(cancelled.text, /Скасовано/);
      assert.match(cancelled.text, accepted ? /Погоджено.*835 грн/ : /Товари.*800 грн/);
      assert.doesNotMatch(cancelled.text, /Пакування уточнюється|system/);
      assert.doesNotMatch(cancelled.text, /До сплати|Зарезервовані товари|Чекаємо згоди|перевір комплектацію/);
      assert.deepEqual(cancelled.baseText.split("\n").slice(1), messages[0].split("\n").slice(1));
    }
  });
}

for (const decision of ["change", "cancel"]) {
  test("a contact correction keeps only the current unpaid decline open to " + decision, async () => {
    const { order, current, split, record, read, decide, coal, draft, receipt } = await (await basket()).reserve();
    await record(1, split);
    const { proposal } = await read();
    await decide(proposal, "decline");
    const stale = { ...proposal, revision: (await read()).revision };
    await app.f.updateOrder(order, { lastName: "Corrected" });
    const fresh = await read();
    assert.equal(fresh.revision, stale.revision + 1);
    assert.equal(fresh.packing.followUp?.proposalId, proposal.proposalId);
    const follow = { ...fresh.packing.followUp, revision: fresh.revision };
    assert.equal((await decide(stale, decision)).status, 409);
    assert.equal((await decide(follow, decision, await app.account())).status, 403);
    assert.equal((await decide(follow)).status, 409);
    assert.equal((await decide(follow, decision)).status, 200);
    assert.equal((await decide(follow, decision)).status, 200);
    assert.equal((await current()).revision, fresh.revision + 1);
    assert.equal((await read()).packing.followUp, undefined);
    assert.deepEqual(await app.f.stock(coal), Array(4).fill(decision === "cancel" ? 20 : 18));
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const [amount, decision] of [[83500, "change"], [83500, "cancel"], [81500, "change"], [81500, "cancel"]]) {
  test(`a refused increase after ${amount} unpaid still allows ${decision} after a contact edit`, async () => {
    const { order, staff, record, read, decide, one, split, current, coal, ship } = await (await basket()).reserve();
    if (amount === 83500) {
      await record(1, split);
      assert.equal((await decide((await read()).proposal)).status, 200);
    } else await record(1, one(1500));
    assert.equal((await read()).money.totalKop, amount);
    await record((await read()).revision, one(4500));
    const { proposal } = await read();
    assert.equal(proposal.totalKop, 84500);
    assert.equal((await decide(proposal, "decline")).status, 200);
    const declined = await read();
    assert.equal(declined.packing.followUp?.proposalId, proposal.proposalId);
    await app.f.updateOrder(order, { lastName: "Corrected" });
    const detail = await read();
    assert.equal(detail.packing.followUp?.proposalId, proposal.proposalId);
    assert.equal(detail.money.totalKop, amount);
    assert.equal((await staff()).paymentHeld, true);
    await assert.rejects(ship(), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
    const follow = { ...detail.packing.followUp, revision: detail.revision };
    assert.equal((await decide({ ...follow, revision: declined.revision }, decision)).status, 409);
    assert.equal((await decide(follow, decision, await app.account())).status, 403);
    assert.equal((await decide(follow, "accept")).status, 409);
    for (let i = 0; i < 2; i++) assert.equal((await decide(follow, decision)).status, 200);
    assert.equal((await current()).revision, detail.revision + 1);
    assert.equal((await read()).packing.followUp, undefined);
    assert.deepEqual(await app.f.stock(coal), Array(4).fill(decision === "cancel" ? 20 : 18));
  });
}

test("a refused amendment to a paid sale cannot revive cancellation after a contact edit", async () => {
  const { staff, order, record, read, decide, one, split } = await (await basket()).reserve();
  await record(1, one(1500));
  await staff("checkContents", (await read()).revision);
  await staff("payment", (await read()).revision, { amountKop: 81500 });
  await record((await read()).revision, split);
  const { proposal } = await read();
  await decide(proposal, "decline");
  await app.f.updateOrder(order, { lastName: "Corrected" });
  const detail = await read();
  assert.equal(detail.packing.followUp, undefined);
  for (const decision of ["change", "cancel"]) {
    assert.equal((await decide({ ...proposal, revision: detail.revision }, decision)).status, 409);
  }
  assert.equal(detail.money.paidKop, 81500);
});

for (const scenario of ["cancel", "decline", "revised", "unknown", "unmeasured"]) {
  test("cancelled packing keeps only agreed charges and real expenses after " + scenario, async () => {
    const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
    const { buildReportAmounts } = await import("../src/order-report/model.js");
    const { SHEET: { income } } = await import("../src/order-report/layout.js");
    const { record, read, decide, order, one, split, staff, receipt, draft, current, snapshot } =
      await (await basket({ unknown: scenario === "unknown" })).reserve();
    const sheet = createPricedSheet(app.strapi);
    const sync = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
    const cells = (...cols) => cols.map((key) => sheet.cell(income, key + "2") ?? "");
    const agreed = scenario === "revised";
    if (scenario !== "unmeasured") {
      const mixed = [{ ...split[0], costKop: 2350 }, { ...split[1], costKop: 4900, paidBy: "carrier" }];
      await record(1, scenario === "unknown" ? one(0) : scenario === "decline" ? mixed : split);
      assert.equal((await sync()).income, "deferred");
      if (agreed) {
        await decide((await read()).proposal);
        await record((await read()).revision, [{ ...split[0], costKop: 3000 }, split[1]]);
      }
    }
    if (scenario === "decline" || scenario === "unmeasured") {
      if (scenario === "decline") await decide((await read()).proposal, "decline");
      await app.f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
    } else assert.equal((await decide((await read()).proposal, "cancel")).status, 200);
    const view = await read();
    const admin = await staff();
    assert.equal(view.settledPurchase, undefined);
    const expense = { cancel: 3500, decline: 2350, revised: 4500, unknown: 0, unmeasured: null }[scenario];
    assert.deepEqual(view.money, admin.money);
    assert.deepEqual([view.money.totalKop, view.money.packingKop], agreed ? [83500, 3500] : [null, null]);
    assert.equal(view.money.collectibleKop, 0);
    assert.equal(view.money.paidKop, 0);
    assert.equal(admin.packingCostKop, expense);
    assert.equal(admin.packing.state, null);
    assert.equal((await sync()).income, "created");
    assert.deepEqual(cells("G", "AG", "Z", "AB", "AE"), [
      agreed ? 835 : "", agreed ? 35 : "", expense == null ? "" : expense / 100, expense == null ? "" : (0 - expense) / 100, 0,
    ]);
    const cancelled = await current();
    assert.equal(cancelled.stockReserved, false);
    assert.deepEqual(buildReportAmounts(cancelled, await snapshot(cancelled.contentRevision), null), {
      goodsCostKop: 0, revenueKop: 0, packingCostKop: expense, netKop: expense === null ? null : 0 - expense,
    });
    sheet.setCell(income, "I2", "manual");
    sheet.setCell(income, "J2", 203);
    sheet.setCell(income, "U2", 21);
    assert.equal((await sync()).income, "unchanged");
    assert.deepEqual(cells("I", "J", "U"), ["manual", 203, 21]);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const [scenario, expense] of [
  ["estimated", 3500], ["unknown", 3500], ["unmeasured", null], ["free", 0], ["carrier", 0], ["remeasured", 2145],
]) {
  test("cancellation after a basket edit retains only the latest measured packing expense: " + scenario, async () => {
    const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
    const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
    const { buildReportAmounts } = await import("../src/order-report/model.js");
    const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
    const { id, documentId, order, record, split, one, read, decide, staff, current, snapshot, draft, receipt } =
      await (await basket()).reserve();
    const sheet = createPricedSheet(app.strapi);
    const sync = () => syncOrderToSheet(app.strapi, sheet.client, id);
    if (scenario !== "unmeasured") {
      await record(1, split);
      assert.equal((await decide((await read()).proposal)).status, 200);
      await sync();
      assert.equal(sheet.cell(income, "Z2"), 35);
      if (scenario === "free") await record((await read()).revision, one(0));
      if (scenario === "carrier") await record((await read()).revision, one(4900, "carrier"));
    }
    const a = split[0].allocations[0].lineId;
    const b = split[1].allocations[1].lineId;
    const remove = async () => {
      const { proposal } = await changeOrderItems(app.strapi, id, {
        kind: "remove", reason: "client_refused", lines: [{ position: a, quantity: 1 }],
      });
      assert.equal((await decide(proposal)).status, 200);
    };
    await remove();
    if (scenario === "unknown") await remove();
    const pending = await read();
    assert.equal(pending.money.packingState, scenario === "unknown" ? "unknown" : "estimated");
    assert.equal(pending.money.packingKop, scenario === "unknown" ? null : 2000);
    assert.deepEqual((await staff()).packing.parcels, []);
    assert.equal((await sync()).income, "deferred");
    if (scenario === "remeasured") await record(pending.revision, [pack("new", 2145, [portion(a), portion(b)])]);
    await app.f.updateOrder(order, { lastName: "Corrected" });
    await app.f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: "client_refused" });
    const view = await read();
    assert.deepEqual([view.money.totalKop, view.money.packingKop, view.money.paidKop], [null, null, 0]);
    assert.doesNotMatch(JSON.stringify(view), /packingCost|parcelId|privateTerms|costKop/i);
    const admin = await staff();
    assert.equal(admin.packingCostKop, expense);
    if (scenario !== "remeasured") assert.deepEqual(admin.packing.parcels, []);
    const cancelled = await current();
    const sale = await snapshot(cancelled.contentRevision);
    assert.deepEqual(buildReportAmounts(cancelled, sale, null), {
      revenueKop: 0, goodsCostKop: 0, packingCostKop: expense, netKop: expense === null ? null : 0 - expense,
    });
    await sync();
    assert.deepEqual(["G", "AG", "Z", "AB"].map((col) => sheet.cell(income, col + "2") ?? ""), [
      "", "", expense === null ? "" : expense / 100, expense === null ? "" : (0 - expense) / 100,
    ]);
    const row = sheet.findRow(positions, "M", documentId + ":packing");
    if (row) assert.deepEqual(["F", "G", "O"].map((col) => sheet.cell(positions, col + row)), [0, 0, 0]);
    const writes = sheet.writes().length;
    assert.equal((await sync()).income, "unchanged");
    assert.equal(sheet.writes().length, writes);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

test("switching to ordinary terms clears the previous packing row but preserves actual expense", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
  const { id, documentId, record, read, decide, one, split, receipt, draft } = await (await basket({ usePromo: true })).reserve();
  const sheet = createPricedSheet(app.strapi);
  const sync = () => syncOrderToSheet(app.strapi, sheet.client, id);
  await record(1, split);
  await decide((await read()).proposal);
  await sync();
  const row = sheet.findRow(positions, "M", documentId + ":packing");
  const packing = () => ["F", "N", "O"].map((key) => sheet.cell(positions, key + row));
  assert.deepEqual(packing(), [1, 35, 35]);
  await record((await read()).revision, one(40000));
  assert.equal((await decide((await read()).proposal, "ordinary")).status, 200);
  await sync();
  assert.deepEqual(packing(), [0, 0, 0]);
  assert.deepEqual(["G", "AG", "Z", "AB"].map((key) => sheet.cell(income, key + "2")), [1187, 0, 400, -13]);
  const fresh = createPricedSheet(app.strapi);
  await syncOrderToSheet(app.strapi, fresh.client, id);
  assert.equal(fresh.findRow(positions, "M", documentId + ":packing"), 0);
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

test("a packing fee added after an ordinary checkout clears on removal without touching manual cells", async () => {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
  const { id, documentId, receipt, draft, other, read, decide, record } = await (await basket({ ordinaryStart: true })).reserve();
  const sheet = createPricedSheet(app.strapi);
  const sync = () => syncOrderToSheet(app.strapi, sheet.client, id);
  const row = () => sheet.findRow(positions, "M", documentId + ":packing");
  await sync();
  assert.equal(sheet.cell(income, "G2"), 758);
  assert.equal(row(), 0);
  const added = await changeOrderItems(app.strapi, id, {
    kind: "add", lines: [{ compositeId: other.compositeId, odId: other.odId, quantity: 1 }],
  });
  assert.equal((await decide(added.proposal)).status, 200);
  const { revision } = await read();
  await record(revision, [pack("first", 3500, [portion(1, 2), portion(2)])]);
  assert.equal((await decide((await read()).proposal)).status, 200);
  await sync();
  const packing = row();
  assert.ok(packing > 0);
  const cells = () => ["F", "G", "N", "O"].map((col) => sheet.cell(positions, col + packing));
  assert.equal(sheet.cell(income, "G2"), 993);
  assert.deepEqual(cells(), [1, 35, 35, 35]);
  sheet.setCell(positions, "J" + packing, "manual");
  sheet.setCell(income, "I2", "manual");
  sheet.setCell(income, "U2", 18);
  const removed = await changeOrderItems(app.strapi, id, {
    kind: "remove", reason: "client_refused", lines: [{ position: 2, quantity: 1 }],
  });
  assert.equal((await decide(removed.proposal)).status, 200);
  await sync();
  assert.deepEqual(["G", "AG", "I", "U"].map((col) => sheet.cell(income, col + "2")), [758, 0, "manual", 18]);
  assert.equal(row(), packing);
  assert.deepEqual(cells(), [0, 0, 0, 0]);
  assert.equal(sheet.cell(positions, "J" + packing), "manual");
  assert.equal(sheet.cell(income, "AB2"), 140);
  const writes = sheet.writes().length;
  assert.equal((await sync()).positions, 0);
  assert.equal(sheet.writes().length, writes);
  assert.deepEqual((await draft.submit()).receipt, receipt);
});
