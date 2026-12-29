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
  const excess = await app.f.createPromocode({ minAmount: 1299 });
  assert.equal((await request({ promocode: excess.name })).body.error, "PROMOCODE_MIN_AMOUNT");
  assert.equal((await request({ promocode: "missing" })).body.error, "PROMOCODE_INVALID");
  await app.f.setStock(coal, 0);
  assert.equal((await request({})).body.error, "OUT_OF_STOCK");
});

test("another session, a changed delivery, expiry and an inactive rule force review", async () => {
  const { quoteFor, buyer, items, rule } = await priceFixture(app);
  const { strapi, f } = app;
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const { purgeExpired } = await import("../src/customer-account/expiry.js");
  const second = await app.login(buyer.email);
  const user = { sessionDigest: second, ...await resolveCustomer(strapi, second) };
  const q = await quoteFor();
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
  await purgeExpired(strapi);
  assert.equal(await table.count(), 0);
  await assert.rejects((await app.prepare(form, undefined, buyer)).submit(), /TOTAL_CHANGED/);
  const valid = await quoteFor();
  await rule(0);
  await assert.rejects((await app.prepare({ ...form, ...consent(valid) }, undefined, buyer)).submit(),
    (e) => e.message === "TOTAL_CHANGED" && e.details.quote.goodsKop === 149300);
  assert.equal(await f.orderCount(), before);
});

test("maximum pricing cannot reserve until packing consent exists, code and ordinary remain independent", async () => {
  const { quoteFor, buyer, rule, items, cost } = await priceFixture(app);
  await rule("at_cost");
  const attempt = async (choice) => {
    const q = await quoteFor({ promocode: cost, choice });
    return app.prepare({ items, expectedTotal: undefined, ...consent(q), promocode: cost }, undefined, buyer);
  };
  await assert.rejects((await attempt("personal")).submit(), /TOTAL_CHANGED/);
  assert.equal((await (await attempt("code")).submit()).receipt.value, 1355.5);
  assert.equal((await (await attempt("ordinary")).submit()).receipt.value, 1493);
});

test("draft terms reject mixed money, client prices and private line data", async () => {
  const { buyer, items, quoteFor } = await priceFixture(app);
  const form = { ...consent(await quoteFor()), expectedTotal: undefined, items };
  for (const changes of [
    { items: [{ ...items[0], price: 1 }] }, { items: [{ ...items[0], salePricing: {} }] },
    { packingState: "none", expectedTotalKop: 1 }, { customerId: "someone" }
  ]) await assert.rejects(app.prepare({ ...form, ...changes }, undefined, buyer), /INVALID_ORDER/);
});
