import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ORDER_UID } from "./order-fixtures.mjs";
import { portalApp, EVENT } from "./support/portal.mjs";
import { consent, priceFixture } from "./support/customer-pricing.mjs";

let app;
before(async () => { app = await portalApp("customer_price_commit"); });
after(() => app?.stop());

async function together(phone, drafts) {
  const { phoneKey } = await import("../src/api/order/utils/order-limit.js");
  const db = app.strapi.db.connection;
  const gate = await db.transaction();
  const results = [];
  try {
    await gate.raw("select pg_advisory_xact_lock(?, hashtext(?))", [815200518, phoneKey(phone)]);
    for (const draft of drafts) {
      results.push(draft.submit().catch((error) => ({ error: error.details?.code ?? error.message })));
      const deadline = Date.now() + 1400;
      for (;;) {
        const { rows } = await db.raw(`select pid from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and query like '%pg_advisory_xact_lock%'`);
        if (rows.length >= results.length) break;
        assert.ok(Date.now() < deadline, "Each checkout should reach the phone lock");
        await delay(10);
      }
    }
  } finally {
    await gate.commit();
  }
  const saved = await Promise.all(results);
  assert.deepEqual(saved.map((r) => r.error ?? r.replayed), drafts.map(() => false));
  for (const [i, draft] of drafts.entries()) {
    const replay = await draft.submit();
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.receipt, saved[i].receipt);
  }
  return saved.map((r) => r.receipt.value);
}

test("ordinary and cost-code checkouts lock the same phone before stock without a deadlock", async () => {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { f, strapi } = app;
  const phone = "+380 67 121 34 56";
  const sku = await f.createProduct({ name: "Same", ruName: "Same", price: 200, purchasePrice: 123.45, stock: 8 });
  await f.linkSupplier(sku);
  const { name } = await f.createPromocode({ categories: [(await f.sharedRecords()).coal.documentId], usePurchasePrice: true });
  const items = [{ compositeId: sku.compositeId, quantity: 2 }];
  const { quoteId } = await quotePromocode(strapi, { name, items });
  const ordinary = await app.prepare({ items, phone, expectedTotal: 400 }, undefined, await app.account());
  const code = await app.prepare({ items, phone, expectedTotal: 266.9, promocode: name, promoQuoteId: quoteId });
  const before = await strapi.db.query(EVENT).count();
  assert.deepEqual(await together(phone, [ordinary, code]), [400, 266.9]);
  assert.deepEqual(await f.stock(sku), Array(4).fill(4));
  assert.equal(await strapi.db.query(EVENT).count(), before + 2);
});

const priced = (fixture, q, extra = {}) => app.prepare({
  items: fixture.items, expectedTotal: undefined, ...consent(q), ...extra,
}, undefined, fixture.buyer);

test("stale quote no reserve, explicit new consent and retirement", async () => {
  const { f, strapi } = app;
  const fixture = await priceFixture(app);
  const { quoteFor, rule, coal, items, buyer } = fixture;
  const start = await f.orderCount();
  const events = await strapi.db.query(EVENT).count();
  const draft = await priced(fixture, await quoteFor());
  await rule(15);
  const changed = await draft.submit().catch((e) => e);
  assert.equal(changed.message, "TOTAL_CHANGED");
  const q = changed.details.quote;
  assert.equal(q.goodsKop, 135300);
  await assert.rejects(draft.submit(), /ATTEMPT_UNUSED/);
  const missing = await app.prepare({ items, expectedTotal: 1493 }, undefined, buyer);
  await assert.rejects(missing.submit(), /TOTAL_CHANGED/);
  const bad = await priced(fixture, q, { expectedGoodsKop: q.goodsKop - 1, expectedTotalKop: q.totalKop - 1 });
  await assert.rejects(bad.submit(), /TOTAL_CHANGED/);
  assert.equal(await f.orderCount(), start);
  assert.equal(await strapi.db.query(EVENT).count(), events);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
  assert.equal((await (await priced(fixture, q)).submit()).receipt.value, 1353);
});

test("timeout after commit returns the exact receipt with no live quote or active rule", async () => {
  const { strapi, f } = app;
  const fixture = await priceFixture(app);
  const { quoteFor, cost, rule, coal, buyer, items, token } = fixture;
  const q = await quoteFor({ promocode: cost });
  const draft = await priced(fixture, q, { promocode: cost });
  const body = { checkout: draft.checkout, sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest };
  const first = await app.post("submit", body, token);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const { receipt } = first.body;
  assert.equal(receipt.value, 1320.5);
  assert.equal(receipt.packing, 20);
  assert.equal(receipt.items.find((l) => l.item_id === coal.compositeId).price, 300.25);
  const sale = await strapi.db.query(ORDER_UID).findOne({ where: { id: Number(receipt.transaction_id) } });
  const { readPricing, savePricing } = await import("../src/customer-account/pricing-snapshot.js");
  const snapshot = await readPricing(strapi, sale.documentId, 1);
  assert.deepEqual(snapshot.quote.lines, q.lines);
  assert.equal(snapshot.privateTerms.rule.percent, 10);
  assert.equal(snapshot.privateTerms.promo.minAmount, 1298);
  assert.equal(snapshot.privateTerms.lines.find((l) => l.compositeId === coal.compositeId).purchaseKop, 30025);
  await assert.rejects(savePricing(strapi, sale.documentId, 1, q, snapshot.privateTerms));
  await rule(0);
  await f.products().where({ document_id: coal.documentId }).update({ purchase_price: 333 });
  await strapi.db.query("api::customer-quote.customer-quote").deleteMany({ where: {} });
  strapi.config.set("customer-account.percentEnabled", false);
  const reconstructed = { ...await app.form({ items, promocode: cost, expectedTotal: 0 }), phone: draft.checkout.phone,
    locale: "ru", idempotencyKey: draft.checkout.idempotencyKey };
  const replay = await app.post("submit", { ...body, checkout: reconstructed, replayOnly: true }, token);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.replayed, true);
  assert.deepEqual(replay.body.receipt, receipt);
  await assert.rejects(draft.submit(undefined, undefined, { city: "Wrong" }), /ATTEMPT_CHANGED/);
  await assert.rejects(draft.submit(undefined, (await app.account()).sessionDigest), /ORDER_ACCESS/);
  assert.equal(await strapi.db.query(EVENT).count({ where: { orderDocumentId: sale.documentId } }), 1);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
});

test("parallel buyers, guest and mixed pricing preserve the actor, price, event and reservation", async () => {
  const { f, strapi } = app;
  const fixture = await priceFixture(app);
  const { quoteFor, items, coal, promo, cost } = fixture;
  const phone = "+380 67 123 99 99";
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { quoteId } = await quotePromocode(strapi, { name: cost, items });
  const second = await app.account();
  const drafts = [
    await app.prepare({ phone, items, expectedTotal: 1493 }, undefined, second),
    await priced(fixture, await quoteFor({ promocode: promo }), { phone, promocode: promo }),
    await app.prepare({ phone, items, expectedTotal: 1355.5, promocode: cost, promoQuoteId: quoteId }),
  ];
  const events = await strapi.db.query(EVENT).count();
  assert.deepEqual(await together(phone, drafts), [1493, 1402, 1355.5]);
  assert.deepEqual(await f.stock(coal), Array(4).fill(14));
  assert.equal(await strapi.db.query(EVENT).count(), events + 3);
});

async function changeFixture(promo = false) {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { readPricing } = await import("../src/customer-account/pricing-snapshot.js");
  const fixture = await priceFixture(app);
  const { quoteFor, buyer, token } = fixture;
  const promocode = promo === "cost" ? fixture.cost : promo ? fixture.promo : null;
  const q = await quoteFor({ promocode });
  const draft = await priced(fixture, q, { promocode });
  const { ref, receipt } = await draft.submit();
  const id = Number(receipt.transaction_id);
  const order = await app.strapi.db.query(ORDER_UID).findOne({ where: { id } });
  const snapshot = (revision) => readPricing(app.strapi, order.documentId, revision);
  const owner = { sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest };
  const read = () => app.post("query", { ...owner, ref, kind: "detail", sessionVersion: buyer.sessionVersion }, token);
  const propose = (kind, lines, reason) => changeOrderItems(app.strapi, id, { kind, lines, reason });
  const decide = (p, decision = "accept", actor = buyer) => app.post("action", {
    ...owner, customerSessionDigest: actor.sessionDigest, command: {
      kind: "decideProposal", ref, sessionVersion: actor.sessionVersion, expectedRevision: p.revision,
      proposalId: p.proposalId, decision,
    },
  }, token);
  const accept = async (p) => {
    const result = await decide(p);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.outcome.accepted, true);
  };
  return { ...fixture, propose, decide, read, accept, q, order, snapshot, draft };
}

test("explicit changes use frozen prices for restored units and current approval for new ones", async () => {
  const { f } = app;
  const { propose, decide, read, accept, q, order, snapshot, draft, coal, rule, approve } = await changeFixture();
  const position = q.lines.find((l) => l.compositeId === coal.compositeId).lineId;
  const take = [{ position, quantity: 2 }];
  const removal = await propose("remove", take, "client_refused");
  assert.equal(removal.outcome, "proposed");
  assert.equal(removal.proposal.totalKop, 70000);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
  assert.equal((await read()).body.proposal.proposalId, removal.proposal.proposalId);
  assert.equal((await decide(removal.proposal, "accept", await app.account())).status, 403);
  await accept(removal.proposal);
  await accept(removal.proposal);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
  await rule(25);
  await f.products().where({ document_id: coal.documentId }).update({ price: 450 });
  const restore = await propose("restore", take);
  assert.equal(restore.proposal.totalKop, 141800);
  await accept(restore.proposal);
  const extra = [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 1 }];
  const add = await propose("add", extra);
  assert.equal(add.proposal.totalKop, 182300);
  await approve(coal, "revoked");
  assert.equal((await decide(add.proposal)).status, 409);
  const fresh = (await read()).body.proposal;
  assert.equal(fresh.totalKop, 184500);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
  await accept(fresh);
  assert.equal((await snapshot(1)).quote.totalKop, 141800);
  assert.equal((await snapshot(2)).quote.totalKop, 70000);
  assert.equal((await snapshot(3)).quote.totalKop, 141800);
  assert.equal((await snapshot(4)).quote.totalKop, 184500);
  assert.equal((await read()).body.money.totalKop, 184500);
  assert.equal((await draft.submit()).receipt.value, 1418);
  assert.deepEqual(await f.stock(coal), Array(4).fill(17));
  await f.updateOrder(order, { address: "New city" });
  assert.equal((await snapshot(5)).quote.totalKop, 184500);
  const next = await propose("remove", [{ position: 4, quantity: 1 }], "client_refused");
  assert.equal((await decide(next.proposal, "decline")).status, 200);
  assert.equal((await decide(next.proposal)).status, 409);
  assert.equal((await read()).body.proposal, undefined);
  assert.deepEqual(await f.stock(coal), Array(4).fill(17));
});

test("a customer reduction loses the minimum explicitly, a shortage keeps it and holds stock", async () => {
  const { f } = app;
  const { propose, decide, accept, q, other, order } = await changeFixture(true);
  const lines = [{ position: q.lines.find((l) => l.compositeId === other.compositeId).lineId, quantity: 1 }];
  const own = await propose("remove", lines, "client_refused");
  assert.equal(own.outcome, "proposed");
  assert.equal(own.proposal.totalKop, 96800);
  assert.equal(own.proposal.minimumLost, true);
  await decide(own.proposal, "decline");
  const shortage = await propose("remove", lines, "supplier_out");
  assert.equal(shortage.proposal.totalKop, 95200);
  assert.deepEqual(await f.stock(other), Array(4).fill(0));
  assert.equal((await f.storedItems(order)).length, 3);
  await accept(shortage.proposal);
  assert.equal((await f.storedItems(order)).length, 2);
  assert.deepEqual(await f.stock(other), Array(4).fill(0));
});

test("new sale keeps one cost-code fee through a revision and cancellation never returns missing stock", async () => {
  const { f } = app;
  const { propose, accept, q, coal, other, order } = await changeFixture("cost");
  const line = (sku) => ({ position: q.lines.find((l) => l.compositeId === sku.compositeId).lineId, quantity: 1 });
  const shortage = await propose("remove", [line(coal)], "supplier_out");
  assert.equal(shortage.outcome, "proposed");
  assert.equal(shortage.proposal.packingKop, 2000);
  assert.equal(shortage.proposal.totalKop, 102025);
  await accept(shortage.proposal);
  const pending = await propose("remove", [line(other)], "supplier_out");
  assert.equal(pending.outcome, "proposed");
  const { CANCELLED } = await import("./order-fixtures.mjs");
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(other), Array(4).fill(0));
});

test("lost availability retires acceptance once, keeps quantities and permits decline", async () => {
  const { f, strapi } = app;
  const { propose, decide, read, coal, order } = await changeFixture(true);
  const lines = [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 2 }];
  const set = (number_of) => f.products().where({ document_id: coal.documentId }).update({ number_of });
  await set(1);
  assert.equal((await propose("add", lines)).outcome, "rejected");
  assert.equal((await read()).body.proposal, undefined);
  for (const unavailable of [() => set(1), () => f.products().where({ document_id: coal.documentId }).update({ published_at: null })]) {
    await set(2);
    const { proposal } = await propose("add", lines);
    await unavailable();
    const events = await strapi.db.query(EVENT).count();
    assert.equal((await decide(proposal)).body.error, "STALE_ORDER");
    const blocked = (await read()).body.proposal;
    assert.equal(blocked.unavailable, true);
    assert.equal(blocked.revision, proposal.revision + 1);
    assert.notEqual(blocked.proposalId, proposal.proposalId);
    assert.equal((await decide(proposal)).status, 409);
    assert.equal((await decide(blocked)).status, 409);
    assert.equal(await strapi.db.query(EVENT).count(), events + 1);
    assert.equal((await decide(blocked, "decline")).status, 200);
    assert.equal((await f.storedItems(order)).length, 3);
  }
});

test("supplier shortages retire on a fresh reservation and follow the affected position", async () => {
  const { CANCELLED, PROCESSING } = await import("./order-fixtures.mjs");
  const { f } = app;
  const { propose, accept, decide, q, coal, other, order } = await changeFixture(true);
  const line = (sku, quantity = 1) => ({ position: q.lines.find((l) => l.compositeId === sku.compositeId).lineId, quantity });
  const decline = async (lines) => {
    const { proposal } = await propose("remove", lines, "supplier_out");
    assert.equal((await decide(proposal, "decline")).status, 200);
  };
  await decline([line(other)]);
  const reduced = await propose("remove", [line(other)], "client_refused");
  assert.equal(reduced.proposal.totalKop, 95200);
  await accept(reduced.proposal);
  assert.deepEqual(await f.stock(other), Array(4).fill(0));
  await accept((await propose("add", [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 2 }])).proposal);
  await decline([line(coal, 2), { position: 4, quantity: 1 }]);
  await accept((await propose("remove", [line(coal)], "client_refused")).proposal);
  assert.deepEqual(await f.stock(coal), Array(4).fill(0));
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(coal), Array(4).fill(1));
  await f.products().where({ document_id: coal.documentId }).update({ number_of: 6 });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  assert.deepEqual(await f.stock(coal), Array(4).fill(3));
  await f.updateOrder(order, { orderStatus: CANCELLED });
  assert.deepEqual(await f.stock(coal), Array(4).fill(6));
});

test("cards and detail read the same sale, including the fee and savings after catalog changes", async () => {
  const { post, f } = app;
  const { buyer, token, q, coal, read, propose, accept, snapshot } = await changeFixture("cost");
  const list = async () => {
    const response = await post("query", { customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion, kind: "list" }, token);
    assert.equal(response.status, 200);
    return response.body.items[0];
  };
  await f.products().where({ document_id: coal.documentId }).update({ price: 551, purchase_price: 510 });
  const card = await list();
  const detail = (await read()).body;
  assert.deepEqual(card.money, detail.money);
  assert.deepEqual(card.items, detail.items.slice(0, 2));
  assert.equal(card.money.savingsKop, q.savingsKop);
  assert.equal(card.money.totalKop, q.totalKop);
  const removal = await propose("remove", [{ position: 1, quantity: 1 }], "client_refused");
  await accept(removal.proposal);
  assert.equal((await list()).money.goodsKop, (await snapshot(2)).quote.goodsKop);
  assert.deepEqual((await list()).money, (await read()).body.money);
});

test("closed sales refuse additions and empty proposals cancel only on explicit agreement", async () => {
  const { f } = app;
  const { CONFIRMED, DONE, CANCELLED } = await import("./order-fixtures.mjs");
  const { propose, accept, order, q, coal, read } = await changeFixture();
  const all = q.lines.map(({ lineId: position, quantity }) => ({ position, quantity }));
  const removed = await propose("remove", all, "client_refused");
  assert.equal(removed.outcome, "proposed");
  assert.equal((await read()).body.statusCode, "processing");
  await accept(removed.proposal);
  assert.equal((await read()).body.status, CANCELLED);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  await f.updateOrder(order, { orderStatus: DONE });
  const add = await propose("add", [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 1 }]);
  assert.equal(add.outcome, "rejected");
});
