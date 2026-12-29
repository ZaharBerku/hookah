import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CONFIRMED, PROCESSING } from "./order-fixtures.mjs";
import { ACCESS, EVENT, INDEX, portalApp } from "./support/portal.mjs";
import { digest } from "./support/customer.mjs";

let app;
before(async () => { app = await portalApp("portal_submit"); });
after(() => app?.stop());

test("noCall reserves once under parallel submissions and records a system confirmation", async () => {
  const { f, strapi } = app;
  const product = await f.catalog.coal();
  const { submit } = await app.prepare({ contactMode: "noCall", items: [{ compositeId: product.compositeId, quantity: 1 }] });
  const responses = await Promise.all([submit(), submit()]);
  assert.equal(responses.filter((r) => r.replayed).length, 1);
  assert.equal(responses[0].ref, responses[1].ref);
  assert.equal(responses[0].status, CONFIRMED);
  const row = await f.orders().where({ id: responses[0].receipt.transaction_id }).first();
  assert.equal(row.status_changed_by, "system");
  assert.equal(row.stock_reserved, true);
  assert.deepEqual(await f.stock(product), [1, 1, 1, 1]);
  for (const uid of [INDEX, EVENT, ACCESS]) {
    assert.equal(await strapi.db.query(uid).count({ where: { orderDocumentId: row.document_id } }), 1);
  }
});

test("call keeps processing and paused recovery uses the accepted receipt", async () => {
  const { submit } = await app.prepare();
  await assert.rejects(submit(undefined, undefined, {}, { paused: true }), /ORDERS_PAUSED/);
  const saved = await submit();
  assert.equal(saved.status, PROCESSING);
  assert.equal(saved.receipt.value, 100);
  assert.deepEqual((await submit(undefined, undefined, {}, { paused: true })).receipt, saved.receipt);
  for (const quote of [{ expectedTotal: 900 }, { expectedTotal: 0 }, { locale: "ru" }]) {
    const replay = await submit(undefined, undefined, quote);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.receipt, saved.receipt);
  }
  for (const field of [{ paymentMethod: "transfer" }, { comment: "Changed" }, { name: "Changed" },
    { phone: "+380 67 555 67 89" }, { items: [{ compositeId: saved.receipt.items[0].item_id, quantity: 2 }] },
    { contactMode: "noCall" }, { terms: { accepted: true, revision: "changed", locale: "uk" } },
    { otherRecipient: { name: "Recipient", lastName: "Other", phone: "+380 67 888 88 88" } }]) {
    await assert.rejects(submit(undefined, undefined, field), /ATTEMPT_CHANGED/);
  }
});

test("rollback after reserve discards order, owner, reports, guest right and event", async () => {
  const { strapi, f } = app;
  const product = await f.catalog.coal(5);
  const counts = async () => Promise.all([f.orderCount(), ...[INDEX, ACCESS, EVENT].map((uid) => strapi.db.query(uid).count())]);
  const before = await counts();
  const reports = [];
  strapi.orderReportSinks = [{ name: "test", run: async (_, id) => reports.push(id) }];
  try {
    for (const uid of [INDEX, ACCESS, EVENT]) {
      const { submit } = await app.prepare({ items: [{ compositeId: product.compositeId, quantity: 1 }] });
      const unsubscribe = strapi.db.lifecycles.subscribe({
        models: [uid], beforeCreate() { throw new Error("forced failure"); },
      });
      try {
        await assert.rejects(submit(), /forced failure/);
      } finally {
        unsubscribe();
      }
      assert.deepEqual(await counts(), before);
      assert.deepEqual(await f.stock(product), [5, 5, 5, 5]);
    }
    assert.deepEqual(reports, []);
  } finally {
    delete strapi.orderReportSinks;
  }
});

test("TOTAL_CHANGED and competing buyers of the last item leave exactly one reservation", async () => {
  const { f } = app;
  const product = await f.catalog.coal(1);
  const items = [{ compositeId: product.compositeId, quantity: 1 }];
  const changed = await app.prepare({ items, expectedTotal: 99 });
  const before = await f.orderCount();
  await assert.rejects(changed.submit(), /TOTAL_CHANGED/);
  await assert.rejects(changed.submit(), /ATTEMPT_UNUSED/);
  assert.deepEqual(await f.stock(product), [1, 1, 1, 1]);
  const buyers = await Promise.all([app.prepare({ items }), app.prepare({ items })]);
  const results = await Promise.allSettled(buyers.map((buyer) => buyer.submit()));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.findIndex((r) => r.status === "rejected");
  assert.equal(results[loser].reason.details.code, "OUT_OF_STOCK");
  await assert.rejects(buyers[loser].submit(), /ATTEMPT_UNUSED/);
  assert.equal(await f.orderCount(), before + 1);
  assert.deepEqual(await f.stock(product), [0, 0, 0, 0]);
});

test("a change of identity before first acceptance cannot turn a private or guest draft into another purchase", async () => {
  const a = await app.account();
  const b = await app.account();
  const guest = digest();
  const body = await app.form();
  const { prepareCheckout } = await import("../src/order-portal/submit.js");
  const before = await app.f.orderCount();
  await assert.rejects(prepareCheckout(app.strapi, body, guest, b.sessionDigest, a.sessionVersion), /SESSION_CHANGED/);
  await assert.rejects(prepareCheckout(app.strapi, body, guest, undefined, a.sessionVersion), /SESSION_CHANGED/);
  const privateOrder = await app.prepare({}, guest, a);
  await assert.rejects(privateOrder.submit(guest, b.sessionDigest), /SESSION_CHANGED/);
  const asGuest = await app.prepare({}, guest);
  await assert.rejects(asGuest.submit(guest, a.sessionDigest), /SESSION_CHANGED/);
  const expired = await app.prepare({}, guest, a);
  await app.ok("logout", {}, { sessionDigest: a.sessionDigest });
  await assert.rejects(expired.submit(), /SESSION_CHANGED/);
  assert.equal(await app.f.orderCount(), before);
});

test("lost checkout response after a committed transaction is verified and survives a status change", async () => {
  const { strapi, f } = app;
  const { submit } = await app.prepare();
  const before = await f.orderCount();
  const original = strapi.db.transaction;
  let lost = false;
  strapi.db.transaction = async function (...args) {
    const outer = !this.inTransaction();
    const result = await original.apply(this, args);
    if (outer && !lost) {
      lost = true;
      throw new Error("Simulated lost acknowledgement");
    }
    return result;
  };
  let accepted;
  try {
    accepted = await submit();
  } finally {
    strapi.db.transaction = original;
  }
  assert.equal(lost, true);
  const row = await f.orderRow({ id: accepted.receipt.transaction_id });
  await f.updateOrder({ documentId: row.document_id }, { orderStatus: CONFIRMED });
  const recovered = await submit();
  assert.equal(recovered.status, CONFIRMED);
  assert.deepEqual(recovered.receipt, accepted.receipt);
  assert.equal(await f.orderCount(), before + 1);
});

test("a refused PostgreSQL commit returns no receipt or queued effect and the same attempt can finish", async () => {
  const { strapi, f } = app;
  const { checkout, submit } = await app.prepare();
  const before = await f.orderCount();
  const reports = [];
  const db = strapi.db.connection;
  strapi.orderReportSinks = [{ name: "test", run: async (_, id) => reports.push(id) }];
  try {
    await db.raw("create function reject_event_commit() returns trigger language plpgsql as $$ begin raise exception 'rejected event'; end $$");
    await db.raw("create constraint trigger reject_event_commit after insert on order_events deferrable initially deferred for each row execute function reject_event_commit()");
    try {
      await assert.rejects(submit(), /rejected event/);
      await strapi.db.settleTransactionHooks();
      assert.equal(await f.orderCount(), before);
      assert.deepEqual(reports, []);
      assert.deepEqual(await f.stock(checkout.items[0].compositeId), [2, 2, 2, 2]);
    } finally {
      await db.raw("drop trigger reject_event_commit on order_events");
      await db.raw("drop function reject_event_commit()");
    }
    const accepted = await submit();
    await strapi.db.settleTransactionHooks();
    assert.equal(await f.orderCount(), before + 1);
    assert.deepEqual(reports.map(String), [accepted.receipt.transaction_id]);
    assert.equal((await submit()).replayed, true);
    await strapi.db.settleTransactionHooks();
    assert.equal(reports.length, 1);
  } finally {
    delete strapi.orderReportSinks;
  }
});

test("the original purchase context survives a later change of the index holder", async () => {
  const { strapi } = app;
  const original = await app.account();
  const other = await app.account();
  const { submit, guest } = await app.prepare({}, digest(), original);
  const saved = await submit();
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const next = await resolveCustomer(strapi, other.sessionDigest);
  await strapi.db.query(INDEX).update({ where: { ref: saved.ref }, data: { customerId: next.customerId } });
  await assert.rejects(submit(guest, other.sessionDigest), /ATTEMPT_CHANGED|ORDER_ACCESS/);
  await assert.rejects(submit(), /ORDER_ACCESS/);
});

test("an alternate recipient cannot bypass the buyer limit or change the indexed phone", async () => {
  const { strapi, f } = app;
  const { searchFields } = await import("../src/customer-account/order-index.js");
  const phone = "+380 67 500 88 11";
  const recipient = { name: "Other", lastName: "Person", phone: "+380 99 600 77 00" };
  const previous = process.env.ORDER_LIMIT_PER_HOUR;
  try {
    process.env.ORDER_LIMIT_PER_HOUR = "1";
    const { submit } = await app.prepare({ phone, otherRecipient: recipient });
    const saved = await submit();
    const indexed = await strapi.db.query(INDEX).findOne({ where: { ref: saved.ref } });
    assert.equal(indexed.phoneDigest, searchFields(phone, strapi.config.get("order-portal")).phoneDigest);
    const second = await app.prepare({ phone, otherRecipient: null });
    await assert.rejects(second.submit(), (error) => error.details?.code === "ORDER_LIMIT");
    const row = await f.orderRow({ id: saved.receipt.transaction_id });
    assert.equal(row.phone_number, phone);
    assert.equal((await submit()).ref, saved.ref);
  } finally {
    if (previous === undefined) delete process.env.ORDER_LIMIT_PER_HOUR;
    else process.env.ORDER_LIMIT_PER_HOUR = previous;
  }
});

test("the agreed promocode threshold, consent and confirmed price survive later changes", async () => {
  const { f, strapi } = app;
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [coal.documentId], minAmount: 80 });
  const terms = { accepted: true, locale: "uk", revision: "spring" };
  const { submit } = await app.prepare({ terms, promocode: promo.name, expectedTotal: 80 });
  const first = await submit();
  const item = await strapi.db.query("api::order.order").findOne({ where: { id: Number(first.receipt.transaction_id) } });
  assert.equal(item.promocodeSnapshot.minAmount, 80);
  assert.equal(item.promocodeSnapshot.discount, 20);
  assert.equal(item.termsSnapshot.revision, "spring");
  assert.ok(Date.parse(item.termsSnapshot.acceptedAt));
  await strapi.documents("api::promocode.promocode").update({
    documentId: promo.documentId, data: { minAmount: 500 }, status: "published",
  });
  const translated = { ...terms, locale: "ru" };
  const recovered = await submit(undefined, undefined, { expectedTotal: 100, locale: "ru", terms: translated });
  assert.deepEqual(recovered.receipt, first.receipt);
  await assert.rejects(submit(undefined, undefined, { terms: { ...terms, revision: "new" } }), /ATTEMPT_CHANGED/);
});

test("only the preparing actor can retire an unused attempt and a late original cannot commit", async () => {
  const { f } = app;
  const owner = await app.account();
  const other = await app.account();
  const before = await f.orderCount();
  for (const edit of [{ city: "New city" }, { expectedTotal: 90 }, { locale: "ru" }]) {
    const { submit, guest, checkout } = await app.prepare({}, digest(), owner);
    await assert.rejects(submit(guest, undefined, {}, { paused: true }), /ORDERS_PAUSED/);
    await assert.rejects(submit(digest(), undefined, edit), /ORDER_ACCESS/);
    await assert.rejects(submit(guest, other.sessionDigest, edit), /SESSION_CHANGED/);
    await assert.rejects(submit(guest, undefined, edit), /ATTEMPT_UNUSED/);
    await assert.rejects(submit(), /ATTEMPT_UNUSED/);
    assert.deepEqual(await f.stock(checkout.items[0].compositeId), [2, 2, 2, 2]);
  }
  assert.equal(await f.orderCount(), before);
});

test("expiry cleanup keeps proof of recent uncommitted attempts only for their device", async () => {
  const { ATTEMPT } = await import("../src/order-portal/types.js");
  const { purgeExpired } = await import("../src/customer-account/expiry.js");
  const { checkout, submit } = await app.prepare();
  const attempts = app.strapi.db.query(ATTEMPT);
  const where = { attemptKey: checkout.idempotencyKey };
  await attempts.update({ where, data: { expiresAt: Date.now() - 60_000 } });
  await purgeExpired(app.strapi);
  await assert.rejects(submit(digest()), /ORDER_ACCESS/);
  await assert.rejects(submit(), /ATTEMPT_UNUSED/);
  await attempts.update({ where, data: { expiresAt: Date.now() - 2 * 86400000 } });
  await purgeExpired(app.strapi);
  await assert.rejects(submit(), /ORDER_ACCESS/);
});

test("a correction racing the original cannot report an unused key for a committed order", async () => {
  const { f } = app;
  for (const first of [true, false]) {
    const { submit, checkout } = await app.prepare();
    const before = await f.orderCount();
    const edit = () => submit(undefined, undefined, { city: "Different" });
    const results = await Promise.allSettled(first ? [edit(), submit()] : [submit(), edit()]);
    const [original, changed] = first ? results.reverse() : results;
    assert.equal(changed.status, "rejected");
    if (original.status === "fulfilled") {
      assert.match(changed.reason.message, /ATTEMPT_CHANGED/);
      assert.deepEqual((await submit()).receipt, original.value.receipt);
      assert.equal(await f.orderCount(), before + 1);
    } else {
      assert.match(changed.reason.message, /ATTEMPT_UNUSED/);
      assert.match(original.reason.message, /ATTEMPT_UNUSED/);
      await assert.rejects(submit(), /ATTEMPT_UNUSED/);
      assert.equal(await f.orderCount(), before);
      assert.deepEqual(await f.stock(checkout.items[0].compositeId), [2, 2, 2, 2]);
    }
  }
});

test("disabled accounts require an explicit guest review and never change a prepared owner", async () => {
  const { prepareCheckout, submitOrder } = await import("../src/order-portal/submit.js");
  const { strapi } = app;
  const owner = await app.account();
  const guest = digest();
  const privateDraft = await app.prepare({}, guest, owner);
  const publicDraft = await app.prepare({}, guest);
  const body = await app.form();
  const review = (asGuest) => prepareCheckout(strapi, body, guest, owner.sessionDigest, undefined, { asGuest });
  strapi.config.set("customer-account.enabled", false);
  try {
    await assert.rejects(privateDraft.submit(), /SESSION_CHANGED/);
    await assert.rejects(publicDraft.submit(guest, owner.sessionDigest), /SESSION_CHANGED/);
    await assert.rejects(review(false), /SESSION_CHANGED/);
    const draft = await review(true);
    const saved = await submitOrder(strapi, { ...body, idempotencyKey: draft.idempotencyKey }, guest, owner.sessionDigest);
    const index = await strapi.db.query(INDEX).findOne({ where: { ref: saved.ref } });
    assert.equal(index.customerId, null);
    assert.equal(index.source, "guest");
  } finally {
    strapi.config.set("customer-account.enabled", true);
  }
  await assert.rejects(review(true), /SESSION_CHANGED/);
  const disabledWeb = { accountCookiePresent: true };
  await assert.rejects(publicDraft.submit(guest, undefined, {}, disabledWeb), /SESSION_CHANGED/);
  await assert.rejects(prepareCheckout(strapi, body, guest, undefined, undefined, disabledWeb), /SESSION_CHANGED/);
  const explicit = await prepareCheckout(strapi, body, guest, undefined, undefined, { ...disabledWeb, asGuest: true });
  const guestCheckout = { ...body, idempotencyKey: explicit.idempotencyKey };
  await assert.rejects(submitOrder(strapi, guestCheckout, guest, owner.sessionDigest), /SESSION_CHANGED/);
  const accepted = await submitOrder(strapi, guestCheckout, guest, undefined, disabledWeb);
  const index = await strapi.db.query(INDEX).findOne({ where: { ref: accepted.ref } });
  assert.equal(index.customerId, null);
  assert.equal(index.source, "guest");
});

test("a rejected retirement commit cannot grant permission to start over", async () => {
  const { strapi, f } = app;
  const { submit } = await app.prepare();
  const db = strapi.db.connection;
  const before = await f.orderCount();
  await db.raw("create function reject_retirement() returns trigger language plpgsql as $$ begin raise exception 'rejected retirement'; end $$");
  try {
    await db.raw("create constraint trigger reject_retirement after update on order_attempts deferrable initially deferred for each row execute function reject_retirement()");
    await assert.rejects(submit(undefined, undefined, { city: "Other" }), /rejected retirement/);
  } finally {
    await db.raw("drop trigger if exists reject_retirement on order_attempts");
    await db.raw("drop function reject_retirement()");
  }
  assert.equal(await f.orderCount(), before);
  assert.equal((await submit()).replayed, false);
});

async function quotedCart() {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { f, strapi } = app;
  const coal = await f.createProduct({ name: "Coal", price: 399, discount: 5, purchasePrice: 300.25, stock: 8 });
  const other = await f.createProduct({ name: "Other", price: 500, discount: 3, stock: 8 });
  const restricted = await f.createProduct({ name: "Pod", category: "pod", price: 250, purchasePrice: 12, stock: 8 });
  await f.linkSupplier(coal);
  const { name } = await f.createPromocode({
    categories: [(await f.sharedRecords()).coal.documentId], usePurchasePrice: true, minAmount: 1298,
  });
  const unit = (product) => ({ compositeId: product.compositeId, quantity: 1 });
  const items = [unit(restricted), unit(other), unit(coal), unit(coal)];
  const quote = () => quotePromocode(strapi, { name, items });
  const { quoteId, totalKop } = await quote();
  assert.equal(totalKop, 135550);
  return { coal, quote, checkout: { items: items.reverse(), promocode: name, promoQuoteId: quoteId, expectedTotal: 1355.5 } };
}

test("a valid cost receipt lookup without its code conflicts while malformed pairs stay invalid", async () => {
  const { SCOPES } = await import("./support/portal.mjs");
  const { checkout, coal } = await quotedCart();
  const token = await app.makeToken(SCOPES);
  const draft = await app.prepare({ ...checkout, terms: { accepted: true, revision: "one", locale: "uk" } });
  const { receipt } = await draft.submit();
  const lookup = (extra, sessionDigest = draft.guest) => app.post("submit", {
    sessionDigest, replayOnly: true,
    checkout: { ...draft.checkout, promoQuoteId: undefined, expectedTotal: 0, ...extra },
  }, token);
  const translated = { locale: "ru", terms: { accepted: true, locale: "ru", revision: "one" } };
  assert.deepEqual((await lookup(translated)).body.receipt, receipt);
  assert.equal((await lookup({ promocode: null }, digest())).status, 403);
  const invalid = await lookup({ promocode: null, promoQuoteId: checkout.promoQuoteId });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, "INVALID_ORDER");
  for (const changes of [
    { promocode: null }, { promocode: "Different" }, { items: checkout.items.slice(1) },
    { ...translated, terms: { ...translated.terms, revision: "two" } },
    { pricingVersion: 1, quoteId: "a".repeat(43), expectedGoodsKop: 135550, expectedTotalKop: 135550,
      packingState: "none", expectedTotal: undefined },
  ]) {
    const result = await lookup(changes);
    assert.equal(result.status, 409);
    assert.equal(result.body.error, "ATTEMPT_CHANGED");
  }
  assert.deepEqual(await app.f.stock(coal), [6, 6]);
});

test("both owners recover their accepted cost receipt after price and order edits without reserving again", async () => {
  const { SCOPES } = await import("./support/portal.mjs");
  const { REASON } = await import("../src/order-telegram/texts.js");
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { f, strapi } = app;
  const token = await app.makeToken(SCOPES);
  const stranger = await app.account();
  for (const buyer of [undefined, await app.account()]) {
    const { checkout, coal, quote } = await quotedCart();
    const guest = digest();
    const actor = { sessionDigest: guest, customerSessionDigest: buyer?.sessionDigest, sessionVersion: buyer?.sessionVersion };
    const body = await app.form(checkout);
    const session = await app.post("session", { ...actor, checkout: body, create: true }, token);
    assert.equal(session.status, 200, JSON.stringify(session.body));
    const { idempotencyKey } = session.body;
    const submit = (updates, credentials = actor) => app.post("submit", {
      ...credentials, checkout: { ...body, idempotencyKey, ...updates },
    }, token);
    const before = await f.orderCount();
    const replies = await Promise.all([submit(), submit({ items: [...body.items].reverse() })]);
    assert.deepEqual(replies.map((r) => r.status), [200, 200], JSON.stringify(replies.map((r) => r.body.error)));
    assert.equal(replies.filter((r) => r.body.replayed).length, 1);
    const { receipt, ref, notification } = replies[0].body;
    assert.equal(receipt.packing, 20);
    assert.equal(receipt.value, 1355.5);
    assert.equal(receipt.items.length, 3);
    assert.equal(receipt.items.find((item) => item.item_id === coal.compositeId).price, 300.25);
    assert.equal(notification.order.find((item) => item.compositeId === coal.compositeId).promoPricing.packingKop, 2000);
    assert.doesNotMatch(JSON.stringify(receipt), /promoPricing|quoteId|purchasePrice/i);
    assert.deepEqual(await f.stock(coal), [6, 6]);
    const detail = async () => (await app.post("query", { ...actor, kind: "detail", ref }, token)).body;
    const view = await detail();
    assert.equal(view.money.goodsKop, 133550);
    assert.equal(view.money.totalKop, 135550);
    assert.equal(view.money.packingKop, 2000);
    assert.equal(view.money.savingsKop, null);
    const list = await app.post("query", { ...actor, kind: "list" }, token);
    assert.deepEqual(list.body.items.find((item) => item.ref === ref).money, view.money);
    assert.doesNotMatch(JSON.stringify(view), /promoTerms|promoPricing|promocodeSnapshot|purchasePrice|quoteId/i);
    const id = Number(receipt.transaction_id);
    const position = receipt.items.findIndex((item) => item.item_id === coal.compositeId) + 1;
    const change = await changeOrderItems(strapi, id, {
      kind: "remove", reason: REASON.clientRefused, lines: [{ position, quantity: 1 }],
    });
    assert.equal(change.outcome, "changed");
    await f.products().where({ document_id: coal.documentId }).update({ purchase_price: 200 });
    const updated = await quote();
    const replay = await submit({ promoQuoteId: updated.quoteId, expectedTotal: updated.totalKop / 100, locale: "ru" });
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.receipt, receipt);
    assert.deepEqual((await submit({ promoQuoteId: undefined, expectedTotal: 0 })).body.receipt, receipt);
    assert.equal((await submit({ name: "Changed" })).body.error, "ATTEMPT_CHANGED");
    assert.equal((await submit({}, { sessionDigest: digest(), customerSessionDigest: stranger.sessionDigest })).status, 403);
    const edited = await detail();
    assert.equal(edited.money.totalKop, 105525);
    assert.equal(edited.originalItems[position - 1].lineKop, 60050);
    assert.equal(edited.items[position - 1].lineKop, 30025);
    assert.equal(await f.orderCount(), before + 1);
    assert.deepEqual(await f.stock(coal), [7, 7]);
    const row = await f.orderRow({ id });
    assert.equal(await strapi.db.query(EVENT).count({ where: { orderDocumentId: row.document_id, kind: "created" } }), 1);
  }
});

test("a changed cost quote retires the attempt even when the replacement total is identical", async () => {
  const { SCOPES } = await import("./support/portal.mjs");
  const { checkout, coal, quote } = await quotedCart();
  const { f } = app;
  const token = await app.makeToken(SCOPES);
  const stale = await app.prepare(checkout);
  const before = await f.orderCount();
  await f.products().where({ document_id: coal.documentId }).update({ price: 400 });
  const current = await quote();
  assert.notEqual(current.quoteId, checkout.promoQuoteId);
  assert.equal(current.totalKop, 135550);
  const response = await app.post("submit", { sessionDigest: stale.guest, checkout: stale.checkout }, token);
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "PROMOCODE_CHANGED" });
  await assert.rejects(stale.submit(), /ATTEMPT_UNUSED/);
  const rechecked = { ...checkout, promoQuoteId: current.quoteId };
  const tampered = await app.prepare({ ...rechecked, expectedTotal: 1355.49 });
  await assert.rejects(tampered.submit(), (error) => error.message === "TOTAL_CHANGED" && error.details.expectedTotal === 1355.5);
  await assert.rejects(tampered.submit(), /ATTEMPT_UNUSED/);
  const swapped = await app.prepare(rechecked);
  await assert.rejects(swapped.submit(undefined, undefined, { promoQuoteId: checkout.promoQuoteId }), /ATTEMPT_UNUSED/);
  await assert.rejects(swapped.submit(), /ATTEMPT_UNUSED/);
  assert.equal(await f.orderCount(), before);
  assert.deepEqual(await f.stock(coal), [8, 8]);
  const fresh = await app.prepare(rechecked);
  assert.equal((await fresh.submit()).receipt.value, 1355.5);
  assert.equal(await f.orderCount(), before + 1);
});

test("protected cost totals must be numbers in exact kopecks", async () => {
  for (const expectedTotal of ["12.34", 12.349, -0.01, { toString: null }]) {
    await assert.rejects(app.prepare({ expectedTotal }), (error) =>
      error.message === "INVALID_ORDER" && error.details.fields[0] === "expectedTotal");
  }
});

test("a protected lookup can retire its own unused attempt but cannot create or retire another owner's", async () => {
  const { submit } = await app.prepare();
  const count = await app.f.orderCount();
  await assert.rejects(submit(digest(), undefined, {}, { replayOnly: true }), /ORDER_ACCESS/);
  await assert.rejects(submit(undefined, undefined, {}, { replayOnly: true }), /ATTEMPT_UNUSED/);
  await assert.rejects(submit(), /ATTEMPT_UNUSED/);
  assert.equal(await app.f.orderCount(), count);
});
