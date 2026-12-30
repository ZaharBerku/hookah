import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { portalApp } from "./support/portal.mjs";
import { priceFixture, consent } from "./support/customer-pricing.mjs";

let app;
before(async () => { app = await portalApp("customer_quote"); });
after(() => app?.stop());

test("quotes require the current session and only take public line and delivery fields", async () => {
  const { request, quoteFor, buyer, items, promo, coal } = await priceFixture(app);
  const other = await app.account();
  assert.equal((await request({ sessionVersion: other.sessionVersion })).status, 409);
  assert.equal((await request({}, {})).status, 401);
  for (const bad of [{ percent: 100 }, { owner: buyer.email }, { delivery: { deliveryType: "courier", packingKop: 0 } },
    { lines: [{ ...items[0], purchasePrice: 1 }] }, { lines: [{ ...items[0], quantity: 21 }] }]) {
    assert.equal((await request(bad)).status, 400);
  }
  assert.equal((await quoteFor({ promocode: promo }, other)).goodsKop, 143700);
  assert.equal((await quoteFor({ promocode: promo })).goodsKop, 140200);
  const excess = await app.f.createPromocode({ minAmount: 1549 });
  assert.equal((await request({ promocode: excess.name })).body.error, "PROMOCODE_MIN_AMOUNT");
  assert.equal((await request({ promocode: "missing" })).body.error, "PROMOCODE_INVALID");
  await app.f.setStock(coal, 0);
  assert.equal((await request({})).body.error, "OUT_OF_STOCK");
});

async function mixedCart() {
  const { quoteFor, buyer, rule, coal, category, accessory } = await priceFixture(app);
  const { pod } = await app.f.sharedRecords();
  const device = await app.f.createProduct({
    name: "Device", ruName: "Device", category: "pod", price: 251.75, discount: 15, purchasePrice: 150.25, stock: 20,
  });
  const items = [{ compositeId: coal.compositeId, quantity: 1 }, { compositeId: device.compositeId, quantity: 2 }];
  const quote = (promocode, choice) => quoteFor({ lines: items, promocode, choice });
  const prepare = (q, promocode) => app.prepare({ items, expectedTotal: undefined, ...consent(q), promocode }, undefined, buyer);
  return { items, device, coal, category, accessory, podCategory: pod.documentId, quote, prepare, rule };
}

test("a public percentage on pods leaves personal pricing limited to approved items", async () => {
  const { quote, prepare, rule, items, device, coal, podCategory, accessory } = await mixedCart();
  const percent = async (category) => (await app.f.createPromocode({
    categories: [category], discount: 20, minAmount: 902,
  })).name;
  const promocode = await percent(podCategory);
  await rule(22);
  const plain = await quote();
  assert.equal(plain.totalKop, 73700);
  assert.equal(plain.alternatives.find((a) => a.choice === "ordinary").totalKop, 80500);
  const outside = await quote(await percent(accessory.documentId));
  assert.deepEqual(outside.lines, plain.lines);
  const signed = await quote(promocode);
  assert.equal(signed.totalKop, 71300);
  assert.equal(signed.personalSavingsKop, 6800);
  const line = signed.lines.find((l) => l.compositeId === device.compositeId);
  assert.deepEqual([line.unitKop, line.lineKop, line.benefitLabel], [20100, 40200, "promo"]);
  const ordinary = await quote(promocode, "ordinary");
  assert.equal(ordinary.totalKop, 78100);
  assert.doesNotMatch(JSON.stringify(signed), /purchasePrice|purchaseKop|supplier|eligib|privateTerms|customerId|margin/i);

  const draft = await prepare(signed, promocode);
  const { receipt } = await draft.submit();
  assert.equal(receipt.value, 713);
  assert.equal(receipt.items.find((item) => item.item_id === device.compositeId).price, 201);
  const guest = await app.prepare({ items, promocode, expectedTotal: 781 });
  const publicReceipt = (await guest.submit()).receipt;
  assert.equal(publicReceipt.value, 781);
  const alternative = await (await prepare(ordinary, promocode)).submit();
  assert.deepEqual(alternative.receipt.items, publicReceipt.items);
  assert.equal(alternative.receipt.value, 781);
  const stale = await prepare(await quote(promocode), promocode);
  await rule(0);
  await assert.rejects(stale.submit(), /TOTAL_CHANGED/);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  const standard = await quote(promocode);
  assert.deepEqual(standard.lines, ordinary.lines);
  const saved = await (await prepare(standard, promocode)).submit();
  assert.deepEqual(saved.receipt.items, publicReceipt.items);
  assert.equal(saved.receipt.value, 781);
  assert.deepEqual(await app.f.stock(device), Array(4).fill(12));
  assert.deepEqual(await app.f.stock(coal), Array(4).fill(16));
});

test("public cost on both categories charges once and keeps maximum pricing separate", async () => {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { quote, prepare, rule, items, device, category, podCategory } = await mixedCart();
  await app.f.linkSupplier(device);
  const { name: promocode } = await app.f.createPromocode({
    categories: [category.documentId, podCategory], usePurchasePrice: true, minAmount: 902,
  });
  const combined = await quote(promocode);
  assert.deepEqual([combined.goodsKop, combined.packingKop, combined.totalKop, combined.personalSavingsKop],
    [60075, 2000, 62075, 0]);
  await rule("at_cost");
  const maximum = await quote(promocode);
  assert.equal(maximum.excludesCostCode, true);
  assert.equal(maximum.packingState, "estimated");
  assert.equal(maximum.totalKop, 74625);
  assert.equal(maximum.lines.find((l) => l.compositeId === device.compositeId).benefitLabel, "product");
  const code = await quote(promocode, "code");
  assert.equal(code.packingState, "fixed");
  assert.equal(code.totalKop, 62075);
  const { quoteId } = await quotePromocode(app.strapi, { name: promocode, items });
  const guest = await app.prepare({ items, promocode, expectedTotal: 620.75, promoQuoteId: quoteId });
  const { receipt } = await (await prepare(code, promocode)).submit();
  assert.deepEqual([receipt.value, receipt.packing], [620.75, 20]);
  assert.deepEqual(receipt.items, (await guest.submit()).receipt.items);
  assert.deepEqual(await app.f.stock(device), Array(4).fill(16));
});

test("the agreement version is stable per session and changes with scope or delivery at the same total", async () => {
  const { buyer, quoteFor, category, accessory, rule } = await priceFixture(app);
  const first = await quoteFor();
  assert.match(first.termsVersion, /^[a-f0-9]{64}$/);
  assert.equal((await quoteFor()).termsVersion, first.termsVersion);
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const sessionDigest = await app.login(buyer.email);
  const other = { sessionDigest, ...await resolveCustomer(app.strapi, sessionDigest) };
  assert.notEqual((await quoteFor({}, other)).termsVersion, first.termsVersion);
  assert.notEqual((await quoteFor({ delivery: { deliveryType: "courier" } })).termsVersion, first.termsVersion);
  await rule(10, [category, accessory]);
  const scoped = await quoteFor();
  assert.deepEqual(scoped.lines, first.lines);
  assert.notEqual(scoped.termsVersion, first.termsVersion);
});

test("another session, a changed delivery, expiry and an inactive rule force review", async () => {
  const { quoteFor, buyer, items, rule } = await priceFixture(app);
  const { strapi, f } = app;
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const { purgeExpired } = await import("../src/customer-account/expiry.js");
  const second = await app.login(buyer.email);
  const user = { sessionDigest: second, ...await resolveCustomer(strapi, second) };
  const q = await quoteFor();
  assert.equal(q.expiresAt - q.issuedAt, 600_000);
  const form = { ...consent(q), items, expectedTotal: undefined };
  const before = await f.orderCount();
  await assert.rejects(app.prepare({ ...form, expectedTotal: 1418 }, undefined, buyer), /INVALID_ORDER/);
  await assert.rejects(app.prepare({ ...form, promoQuoteId: "a".repeat(64) }, undefined, buyer), /INVALID_ORDER/);
  for (const [changes, actor] of [[{}, user], [{ deliveryType: "courier", street: "St", house: "2" }, buyer]]) {
    const draft = await app.prepare({ ...form, ...changes }, undefined, actor);
    await assert.rejects(draft.submit(), (e) => e.message === "TOTAL_CHANGED" && !!e.details.quote.quoteId);
  }
  const table = strapi.db.query("api::customer-quote.customer-quote");
  await table.updateMany({ where: {}, data: { expiresAt: Date.now() - 1000 } });
  let replacement;
  await assert.rejects((await app.prepare(form, undefined, buyer)).submit(), (e) => {
    replacement = e.details?.quote;
    return e.message === "TOTAL_CHANGED" && replacement?.expiresAt > Date.now();
  });
  assert.equal(await f.orderCount(), before);
  await purgeExpired(strapi);
  assert.deepEqual((await table.findMany({})).map((row) => row.quoteId), [replacement.quoteId]);
  await assert.rejects((await app.prepare(form, undefined, buyer)).submit(), /TOTAL_CHANGED/);
  const valid = await quoteFor();
  await rule(0);
  await assert.rejects((await app.prepare({ ...form, ...consent(valid) }, undefined, buyer)).submit(),
    (e) => e.message === "TOTAL_CHANGED" && e.details.quote.goodsKop === 149300);
  assert.equal(await f.orderCount(), before);
});

test("maximum pricing reserves with an estimate, code and ordinary remain independent", async () => {
  const { quoteFor, buyer, rule, items, cost } = await priceFixture(app);
  await rule("at_cost");
  const attempt = async (choice) => {
    const q = await quoteFor({ promocode: cost, choice });
    return app.prepare({ items, expectedTotal: undefined, ...consent(q), promocode: cost }, undefined, buyer);
  };
  const { receipt } = await (await attempt("personal")).submit();
  assert.equal(receipt.packingState, "estimated");
  assert.equal(receipt.totalKop, 124200);
  assert.equal((await (await attempt("code")).submit()).receipt.value, 1355.5);
  assert.equal((await (await attempt("ordinary")).submit()).receipt.value, 1493);
});

test("a cost-code preview reuses the pricing transaction and reserves only on locked confirmation", async (t) => {
  const { buyer, quoteFor, cost, items, coal } = await priceFixture(app);
  const { strapi, f } = app;
  const queries = [];
  const collect = ({ sql, __knexUid, __knexTxId }) => queries.push({ sql, connection: __knexUid, transaction: __knexTxId });
  strapi.db.connection.on("query", collect);
  t.after(() => strapi.db.connection.off("query", collect));
  const checkPricing = (locked) => {
    const supplier = queries.filter(({ sql }) => /"supplier_links"/i.test(sql));
    const approval = queries.find(({ sql }) => /"customer_price_eligibilities"/i.test(sql));
    assert.ok(approval?.transaction);
    assert.equal(supplier.length, 1);
    assert.equal(supplier[0].transaction, approval.transaction);
    assert.equal(supplier[0].connection, approval.connection);
    assert.equal(queries.some(({ sql }) => /"products".*for update/i.test(sql)), locked);
    assert.equal(queries.some(({ sql }) => /"promocodes".*for update/i.test(sql)), locked);
    assert.equal(queries.some(({ sql }) => /pg_advisory_xact_lock.*unnest/i.test(sql)), locked);
  };
  const quote = await quoteFor({ promocode: cost });
  assert.equal(quote.totalKop, 132050);
  assert.equal(quote.packingKop, 2000);
  checkPricing(false);
  assert.deepEqual(await f.stock(coal), Array(4).fill(20));
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(quote), promocode: cost }, undefined, buyer);
  queries.length = 0;
  const { receipt } = await draft.submit();
  assert.equal(receipt.value, 1320.5);
  checkPricing(true);
  assert.deepEqual(await f.stock(coal), Array(4).fill(18));
});

test("draft terms reject mixed money, client prices and private line data", async () => {
  const { buyer, items, quoteFor } = await priceFixture(app);
  const form = { ...consent(await quoteFor()), expectedTotal: undefined, items };
  for (const changes of [
    { items: [{ ...items[0], price: 1 }] }, { items: [{ ...items[0], salePricing: {} }] },
    { packingState: "none", expectedTotalKop: 1 }, { customerId: "someone" }
  ]) await assert.rejects(app.prepare({ ...form, ...changes }, undefined, buyer), /INVALID_ORDER/);
});
