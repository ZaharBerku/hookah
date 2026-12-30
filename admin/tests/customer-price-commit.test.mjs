import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { LIMIT } from "../src/customer-account/types.js";
import { setTimeout as delay } from "node:timers/promises";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, PROMOCODE_UID } from "./order-fixtures.mjs";
import { portalApp, EVENT, INDEX } from "./support/portal.mjs";
import { consent, priceFixture, saleFixture } from "./support/customer-pricing.mjs";

let app;
before(async () => { app = await portalApp("customer_price_commit"); });
beforeEach(() => app.strapi.db.query(LIMIT).deleteMany({ where: {} }));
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

test("a private cost update preserves consent and freezes procurement once at the sale", async () => {
  const { f, strapi } = app;
  const { readPricing } = await import("../src/customer-account/pricing-snapshot.js");
  const fixture = await priceFixture(app);
  const { coal, quoteFor } = fixture;
  const q = await quoteFor();
  const attempt = await priced(fixture, q);
  const update = (purchase_price) => f.products().where({ document_id: coal.documentId }).update({ purchase_price });
  await update(311.35);
  const fresh = await quoteFor();
  assert.deepEqual(fresh.lines, q.lines);
  assert.equal(fresh.termsVersion, q.termsVersion);
  const { receipt } = await attempt.submit();
  assert.equal(receipt.value, 1418);
  const { document_id } = await f.orderRow({ id: receipt.transaction_id });
  const snapshot = () => readPricing(strapi, document_id, 1);
  const first = await snapshot();
  assert.equal(first.privateTerms.lines.find((line) => line.compositeId === coal.compositeId).purchaseKop, 31135);
  await update(333);
  assert.deepEqual((await attempt.submit()).receipt, receipt);
  assert.deepEqual(await snapshot(), first);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
});

test("a republished SKU and repeated identical approvals retain the agreement but use current rows", async () => {
  const { strapi, f } = app;
  const fixture = await priceFixture(app);
  const { quoteFor, rule, approve, coal } = fixture;
  const q = await quoteFor();
  const activeId = async () => (await f.rowsOf(coal.documentId)).find((row) => row.published_at && row.locale === "uk").id;
  const previous = await activeId();
  await strapi.documents("api::product.product").publish({ documentId: coal.documentId, locale: "uk" });
  assert.notEqual(await activeId(), previous);
  await approve(coal);
  await rule(10);
  assert.equal((await quoteFor()).termsVersion, q.termsVersion);
  const sale = await (await priced(fixture, q)).submit();
  const order = await strapi.db.query(ORDER_UID).findOne({ where: { id: Number(sale.receipt.transaction_id) } });
  assert.equal(order.order.find((l) => l.compositeId === coal.compositeId).id, await activeId());
  const { readPricing } = await import("../src/customer-account/pricing-snapshot.js");
  const { privateTerms } = await readPricing(strapi, order.documentId, 1);
  assert.equal(privateTerms.rule.version, 2);
  assert.equal(privateTerms.lines.find((l) => l.compositeId === coal.compositeId).eligibilityVersion, 2);
});

test("changes in eligibility, rule scope or an alternative still block a sale at the same total", async () => {
  const fixture = await priceFixture(app);
  const { f } = app;
  const { category, accessory, quoteFor, rule, coal, approve, cost } = fixture;
  const before = await f.orderCount();
  await rule(1);
  for (const [input, change] of [
    [{}, () => rule(1, [category, accessory])],
    [{}, () => approve(coal, "revoked")],
    [{ choice: "ordinary", promocode: cost }, () => f.products().where({ document_id: coal.documentId }).update({ purchase_price: 322 })],
  ]) {
    const quote = await quoteFor(input);
    const draft = await priced(fixture, quote, { promocode: input.promocode });
    await change();
    const next = await quoteFor(input);
    assert.equal(next.totalKop, quote.totalKop);
    assert.notEqual(next.termsVersion, quote.termsVersion);
    await assert.rejects(draft.submit(), /TOTAL_CHANGED/);
  }
  assert.equal(await f.orderCount(), before);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
});

test("offsetting changes in unit costs cannot pass as the same code agreement", async () => {
  const fixture = await priceFixture(app);
  const { coal, other, quoteFor, category, accessory } = fixture;
  const { f } = app;
  const promo = await f.createPromocode({ categories: [category.documentId, accessory.documentId], usePurchasePrice: true });
  const input = { promocode: promo.name, choice: "code" };
  const q = await quoteFor(input);
  const draft = await priced(fixture, q, { promocode: promo.name });
  await f.products().where({ document_id: coal.documentId }).update({ purchase_price: 301.25 });
  await f.products().where({ document_id: other.documentId }).update({ purchase_price: 369.50 });
  const fresh = await quoteFor(input);
  assert.equal(fresh.totalKop, q.totalKop);
  assert.notDeepEqual(fresh.lines, q.lines);
  await assert.rejects(draft.submit(), /TOTAL_CHANGED/);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
});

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
  const mixed = await app.post("submit", { ...body, checkout: { ...reconstructed, promoQuoteId: "a".repeat(64) }, replayOnly: true }, token);
  assert.equal(mixed.status, 409);
  assert.equal(mixed.body.error, "ATTEMPT_CHANGED");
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

const changeFixture = (promo) => saleFixture(app, promo);

async function markPaid(order) {
  const { saveComment, describeMessage } = await import("../src/order-telegram/comments.js");
  const { runOrderCommand } = await import("../src/api/order/utils/order-commands.js");
  const message = { message_id: 9901, date: Math.floor(Date.now() / 1000), from: { id: 42, first_name: "Staff" }, text: "💳" };
  const comment = await saveComment(app.strapi, order.id, describeMessage(message, -1009876543210));
  const result = await runOrderCommand(app.strapi, order.id, {
    comment, author: { commentMessageId: message.message_id }, admin: true, command: { type: "payment", action: "paid" },
  });
  assert.equal(result.outcome, "payment");
}

test("added units freeze current cost only on acceptance and retain the existing sale facts", async () => {
  const { f, strapi } = app;
  const { other, propose, accept, snapshot, order, approve } = await changeFixture();
  const original = await snapshot(1);
  const { proposal } = await propose("add", [{ compositeId: other.compositeId, odId: other.odId, quantity: 1 }]);
  assert.equal(proposal.totalKop, 186800);
  await f.products().where({ document_id: other.documentId }).update({ purchase_price: 382.43 });
  await strapi.documents("api::product.product").publish({ documentId: other.documentId, locale: "uk" });
  await approve(other);
  await accept(proposal);
  await accept(proposal);
  assert.deepEqual(await snapshot(1), original);
  const accepted = await snapshot(2);
  const lines = accepted.privateTerms.lines.filter((line) => line.compositeId === other.compositeId);
  assert.deepEqual(lines.map(({ purchaseKop, eligibilityVersion }) => [purchaseKop, eligibilityVersion]), [[37150, 1], [38243, 2]]);
  assert.equal(accepted.quote.totalKop, 186800);
  assert.equal((await f.storedItems(order)).length, 4);
  assert.deepEqual(await f.stock(other), Array(4).fill(18));
  assert.equal(await snapshot(3), null);
});

test("reapproving a different variant at the same price requires fresh consent on an addition", async () => {
  const { f } = app;
  const { coal, propose, decide, approve, read, snapshot } = await changeFixture();
  const { proposal } = await propose("add", [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 1 }]);
  await f.products().where({ document_id: coal.documentId, locale: "ru" }).update({ name: "New variant name" });
  await approve(coal);
  assert.equal((await decide(proposal)).status, 409);
  assert.equal((await read()).body.proposal.totalKop, proposal.totalKop);
  assert.equal(await snapshot(2), null);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
});

test("a different index holder cannot accept the original buyer's offer", async () => {
  const { f, strapi } = app;
  const { coal, order, propose, decide, snapshot } = await changeFixture();
  const { proposal } = await propose("add", [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 1 }]);
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const other = await app.account();
  const { customerId } = await resolveCustomer(strapi, other.sessionDigest);
  await strapi.db.query(INDEX).update({ where: { orderDocumentId: order.documentId }, data: { customerId } });
  assert.equal((await decide(proposal)).status, 403);
  assert.equal((await decide(proposal, "accept", other)).status, 403);
  assert.equal(await snapshot(2), null);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
});

for (const replaced of ["document", "variant"]) {
  test(`a restoration cannot reserve another ${replaced} with the same stock identifiers`, async () => {
    const { f } = app;
    const { coal, q, propose, accept, decide, read, snapshot, approve } = await changeFixture();
    const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
    const change = [{ position, quantity: 1 }];
    await accept((await propose("remove", change, "client_refused")).proposal);
    const { proposal } = await propose("restore", change);
    const rows = f.products().where({ document_id: coal.documentId });
    if (replaced === "document") await rows.update({ document_id: "replacementdocument" });
    else {
      await rows.where({ locale: "ru" }).update({ name: "Another variant" });
      await approve(coal);
    }
    assert.equal((await decide(proposal)).status, 409);
    assert.equal((await read()).body.proposal.unavailable, true);
    const refusal = await propose("restore", change);
    assert.equal(refusal.outcome, "rejected");
    assert.deepEqual(refusal.productProblems, [{ compositeId: coal.compositeId, code: "changed" }]);
    assert.equal(await snapshot(3), null);
    assert.deepEqual(await f.stock(coal.compositeId), Array(4).fill(19));
  });
}

for (const edit of ["published color", "document", "name", "draft color", "price"]) {
  test(`reopening a priced order checks the agreed variant under a change to ${edit}`, async () => {
    const { f, strapi } = app;
    const { order, coal, other, q, snapshot } = await changeFixture();
    const { documentId, compositeId } = coal;
    const original = await snapshot(1);
    await f.updateOrder(order, { orderStatus: CANCELLED });
    const before = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
    const events = await strapi.db.query(EVENT).count();
    if (edit === "document") {
      await f.products().where({ document_id: documentId }).update({ document_id: "differentskudocument" });
    } else {
      const color = edit.endsWith("color") && await strapi.documents("api::color.color").create({
        data: { name: edit, slug: edit.replace(" ", "-") }, status: "published",
      });
      const data = color ? { additionalInfo: [{ __component: "additional.color", colors: [color.documentId] }] }
        : edit === "name" ? { name: "Renamed" } : { price: 620, purchasePrice: 400 };
      for (const locale of ["uk", "ru"]) {
        await strapi.documents("api::product.product").update({
          documentId, locale, data, status: edit === "draft color" ? "draft" : "published",
        });
      }
    }
    assert.deepEqual(await f.stock(compositeId), Array(4).fill(20));
    const reopen = () => f.updateOrder(order, { orderStatus: PROCESSING });
    if (edit === "price" || edit === "draft color") {
      await reopen();
      assert.deepEqual(await f.stock(compositeId), Array(4).fill(18));
      assert.equal((await snapshot(1)).quote.totalKop, q.totalKop);
    } else {
      await assert.rejects(reopen(), /new order/i);
      assert.deepEqual(await f.stock(compositeId), Array(4).fill(20));
      assert.deepEqual(await f.stock(other), Array(4).fill(20));
      assert.deepEqual(await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } }), before);
      assert.equal(await strapi.db.query(EVENT).count(), events);
    }
    assert.deepEqual(await snapshot(1), original);
  });
}

test("reopening checks each active agreement before combining quantities of the same stock item", async () => {
  const { f } = app;
  const { order, other, propose, accept, approve, snapshot } = await changeFixture();
  const { documentId, compositeId, odId } = other;
  await f.products().where({ document_id: documentId, locale: "ru" }).update({ name: "Another variant" });
  await approve(other);
  await accept((await propose("add", [{ compositeId, odId, quantity: 1 }])).proposal);
  const terms = (await snapshot(2)).privateTerms.lines.filter((line) => line.compositeId === compositeId);
  assert.notEqual(terms[0].variantKey, terms[1].variantKey);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await assert.rejects(f.updateOrder(order, { orderStatus: PROCESSING }), /new order/i);
  assert.deepEqual(await f.stock(other), Array(4).fill(20));
});

async function queueState(order) {
  const { loadActiveOrders } = await import("../src/order-telegram/active-pages.js");
  const active = await loadActiveOrders(app.strapi, new Date());
  return active.find((entry) => entry.id === order.id)?.proposalState;
}

test("a pending proposal follows status, payment and contact revisions with explicit fresh consent", async () => {
  const { f, strapi } = app;
  const { order, propose, read, decide, snapshot, q, coal } = await changeFixture();
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const { proposal } = await propose("remove", [{ position, quantity: 1 }], "client_refused");
  const original = (await read()).body.proposal;
  let current = original;
  for (const change of [
    () => f.updateOrder(order, { orderStatus: CONFIRMED }),
    () => markPaid(order),
    () => f.updateOrder(order, { address: "Different city" }),
  ]) {
    await change();
    assert.equal((await decide(current)).status, 409);
    assert.equal((await decide(current, "decline")).status, 409);
    const next = (await read()).body.proposal;
    assert.deepEqual(next, { ...original, revision: current.revision + 1 });
    current = next;
  }
  assert.equal((await snapshot(2)).quote.totalKop, q.totalKop);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
  const events = await strapi.db.query(EVENT).count();
  const replies = await Promise.all([decide(current), decide(current)]);
  assert.deepEqual(replies.map((r) => r.status), [200, 200]);
  assert.equal((await decide(current, "decline")).status, 409);
  assert.equal(await strapi.db.query(EVENT).count(), events + 1);
  assert.equal((await snapshot(3)).quote.totalKop, proposal.totalKop);
  assert.deepEqual(await f.stock(coal), Array(4).fill(19));
  assert.equal((await read()).body.proposal, undefined);
  assert.equal(await queueState(order), "accepted");
});

test("a closed order retires its live proposal and cannot revive it by reopening", async () => {
  const { PROPOSAL } = await import("../src/customer-account/types.js");
  const { f, strapi } = app;
  for (const orderStatus of [CANCELLED, DONE]) {
    const { propose, decide, order, read } = await changeFixture();
    const { proposal } = await propose("remove", [{ position: 1, quantity: 1 }], "client_refused");
    if (orderStatus === DONE) {
      await assert.rejects(f.updateOrder(order, { orderStatus }), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
      const { updateOrderStatus } = await import("../src/api/order/utils/order-status.js");
      await updateOrderStatus(strapi, order, { orderStatus }, { actor: "carrier" });
    } else await f.updateOrder(order, { orderStatus });
    const stored = await strapi.db.query(PROPOSAL).findOne({ where: { proposalId: proposal.proposalId } });
    assert.equal(stored.state, "superseded");
    assert.equal((await read()).body.proposal, undefined);
    assert.equal((await decide(proposal)).status, 409);
    await f.updateOrder(order, { orderStatus: PROCESSING });
    assert.equal((await read()).body.proposal, undefined);
    assert.equal((await decide(proposal, "decline")).status, 409);
  }
});

test("the staff queue and post keep the shortage visible across decisions without exposing the offer", async (t) => {
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const { registerOrderPosts } = await import("../src/order-telegram/posts.js");
  const { loadActiveOrders, buildActivePages } = await import("../src/order-telegram/active-pages.js");
  const { f, strapi } = app;
  const { propose, decide, accept, order, q, pod, other, read } = await changeFixture(true);
  const channelId = -1001234567890;
  const config = strapi.config.get("order-telegram");
  const edits = [];
  const client = strapi.orderTelegramClient;
  t.after(async () => {
    await strapi.db.settleTransactionHooks();
    strapi.config.set("order-telegram", config);
    strapi.orderTelegramClient = client;
  });
  strapi.orderTelegramClient = { async call(method, params) {
    if (method === "editMessageText") edits.push(params.text);
  } };
  strapi.config.set("order-telegram", {
    botToken: "test-token", webhookSecret: "test-secret", channelId: String(channelId),
    groupId: "-1009876543210", publicUrl: "https://admin.example.test", timeoutMs: 1000,
  });
  const [post] = buildStoredOrderPosts({ ...order, name: "", phoneNumber: "" }, order.id);
  await registerOrderPosts(strapi, order.id, [{ ...post, messageId: 5533 }]);
  await strapi.db.settleTransactionHooks();
  const lines = [{ position: q.lines.find((l) => l.compositeId === other.compositeId).lineId, quantity: 1 }];
  const { proposal } = await propose("remove", lines, "supplier_out");
  const check = async (label, closed = false) => {
    await strapi.db.settleTransactionHooks();
    const orders = (await loadActiveOrders(strapi, new Date())).filter((entry) => entry.id === order.id);
    const page = buildActivePages(channelId, orders)[0]([]);
    if (closed) {
      assert.equal(orders.length, 0);
      assert.doesNotMatch(edits.at(-1) ?? "", /бракує товару/iu);
    } else assert.match(page, label);
    assert.match(edits.at(-1) ?? "", label);
    for (const text of [page, ...edits]) {
      assert.equal(text.includes(proposal.proposalId), false);
      assert.doesNotMatch(text, /purchasePrice|privateTerms|Buyer|\+380/);
    }
  };
  await check(/Чекаємо згоди.*бракує товару/iu);
  assert.equal((await decide(proposal, "decline")).status, 200);
  await check(/Зміну відхилено.*бракує товару/iu);
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  assert.equal((await read()).body.proposal, undefined);
  await check(/Зміну відхилено.*бракує товару/iu);
  const position = q.lines.find((line) => line.compositeId === pod.compositeId).lineId;
  await accept((await propose("remove", [{ position, quantity: 1 }], "client_refused")).proposal);
  await check(/Зміну погоджено.*бракує товару/iu);
  const replacement = await propose("remove", lines, "client_refused");
  await check(/Чекаємо згоди.*бракує товару/iu);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await check(/Пропозиція застаріла/, true);
  assert.equal((await decide(replacement.proposal)).status, 409);
  assert.deepEqual(await f.stock(other), Array(4).fill(0));
});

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

test("a buyer removal counts every frozen base price at the exact code minimum", async () => {
  const { f, strapi } = app;
  const { propose, accept, snapshot, draft, q, other, pod } = await changeFixture("cost");
  const original = await snapshot(1);
  const { receipt } = await draft.submit();
  await strapi.documents(PROMOCODE_UID).update({
    documentId: original.privateTerms.promo.documentId, status: "published",
    data: { categories: [(await f.sharedRecords()).pod.documentId], minAmount: 1 },
  });
  const extra = await f.createProduct({
    name: "Extra", ruName: "Extra", category: "pod", price: 250.99, discount: 15, purchasePrice: 100,
  });
  const added = await propose("add", [{ compositeId: extra.compositeId, odId: extra.odId, quantity: 1 }]);
  assert.equal(added.proposal.totalKop, 153350);
  await accept(added.proposal);
  const remove = (sku) => propose("remove", [{
    position: q.lines.find((line) => line.compositeId === sku.compositeId).lineId, quantity: 1,
  }], "client_refused");
  const exact = await remove(other);
  assert.equal(exact.proposal.minimumLost, false);
  assert.equal(exact.proposal.totalKop, 108350);
  assert.equal(exact.proposal.packingKop, 2000);
  await accept(exact.proposal);
  const below = await remove(pod);
  assert.equal(below.proposal.minimumLost, true);
  assert.equal(below.proposal.totalKop, 93100);
  assert.equal(below.proposal.packingKop, 0);
  assert.equal((await snapshot(3)).quote.totalKop, 108350);
  assert.deepEqual(await f.stock(pod), Array(4).fill(19));
  await accept(below.proposal);
  assert.equal((await snapshot(4)).quote.totalKop, 93100);
  assert.deepEqual(await f.stock(pod), Array(4).fill(20));
  assert.deepEqual(await snapshot(1), original);
  assert.deepEqual((await draft.submit()).receipt, receipt);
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
    assert.equal(await queueState(order), "unavailable");
    await assert.rejects(f.updateOrder(order, { orderStatus: DONE }), { details: { code: "ORDER_DISPATCH_BLOCKED" } });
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
  const { propose, accept, order, q, coal, read } = await changeFixture();
  const all = q.lines.map(({ lineId: position, quantity }) => ({ position, quantity }));
  const removed = await propose("remove", all, "client_refused");
  assert.equal(removed.outcome, "proposed");
  assert.equal((await read()).body.statusCode, "processing");
  await accept(removed.proposal);
  await accept(removed.proposal);
  assert.equal((await read()).body.status, CANCELLED);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
  await f.updateOrder(order, { orderStatus: CONFIRMED });
  await f.updateOrder(order, { orderStatus: DONE });
  const add = await propose("add", [{ compositeId: coal.compositeId, odId: coal.odId, quantity: 1 }]);
  assert.equal(add.outcome, "rejected");
});
