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
  for (const field of [{ paymentMethod: "transfer" }, { comment: "Changed" }, { expectedTotal: 900 },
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
  assert.deepEqual(await f.stock(product), [1, 1, 1, 1]);
  const buyers = await Promise.all([app.prepare({ items }), app.prepare({ items })]);
  const results = await Promise.allSettled(buyers.map((buyer) => buyer.submit()));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.details.code, "OUT_OF_STOCK");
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
  assert.equal((await submit()).receipt.value, 80);
});
