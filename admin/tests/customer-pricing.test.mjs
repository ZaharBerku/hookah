import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { portalApp } from "./support/portal.mjs";
import { priceFixture } from "./support/customer-pricing.mjs";

let app;
before(async () => { app = await portalApp("customer_pricing"); });
after(() => app?.stop());

test("best per line with independent approvals, product, code and personal prices", async () => {
  const { quoteFor, promo, other, coal, pod, approve, buyer, rule, items } = await priceFixture(app);
  const quote = await quoteFor({ promocode: promo });
  assert.equal(quote.goodsKop, 140200);
  assert.equal(quote.savingsKop, 14600);
  assert.equal(quote.personalSavingsKop, 3500);
  assert.equal(quote.totalKop, 140200);
  assert.equal(quote.packingState, "none");
  const line = (product) => quote.lines.find((l) => l.compositeId === product.compositeId);
  assert.equal(line(coal).unitKop, 35100);
  assert.equal(line(coal).lineKop, 70200);
  assert.equal(line(other).benefitLabel, "personal");
  assert.equal(line(pod).lineKop, 25000);
  assert.equal((await quoteFor()).goodsKop, 141800);
  assert.equal((await quoteFor({ choice: "ordinary", promocode: promo })).goodsKop, 143700);
  const weak = (await app.f.createPromocode({ discount: 2, categories: [(await app.f.sharedRecords()).coal.documentId] })).name;
  await rule(1);
  const better = await quoteFor({ promocode: weak });
  assert.equal(better.goodsKop, 149300);
  assert.equal(better.personalSavingsKop, 0);
  assert.equal(better.lines.find((l) => l.compositeId === coal.compositeId).benefitLabel, "product");
  await rule(10);
  await approve(coal, "revoked");
  assert.equal((await quoteFor({ promocode: weak })).goodsKop, 148200);
  await rule(0);
  const sale = await app.prepare({ items, promocode: weak, expectedTotal: 1517 }, undefined, buyer);
  assert.equal((await sale.submit()).receipt.value, 1517);
});

test("missing cost is ordinary, as are zero, conflicting and higher costs", async () => {
  const { quoteFor, approve, rule } = await priceFixture(app);
  await rule("at_cost");
  for (const price of [null, 0, 380.50, 200]) {
    const sku = await app.f.createProduct({ name: "Fallback", ruName: "Fallback", price: 360, discount: 20, purchasePrice: price });
    await approve(sku);
    if (price === 200) await app.f.products().where({ document_id: sku.documentId, locale: "ru" }).update({ purchase_price: 201 });
    const q = await quoteFor({ lines: [{ compositeId: sku.compositeId, quantity: 1 }] });
    assert.equal(q.goodsKop, 28800);
    assert.equal(q.lines[0].notice, "ordinary");
    assert.equal(q.packingKop, 0);
    assert.equal(q.packingState, "none");
    assert.doesNotMatch(JSON.stringify(q), /purchasePrice|supplier|margin|missing|conflict|higher/i);
  }
});

test("cost in kopecks, independent choices and one fixed charge", async () => {
  const { quoteFor, coal, cost, approve, rule } = await priceFixture(app);
  const combined = await quoteFor({ promocode: cost });
  assert.equal(combined.goodsKop, 130050);
  assert.equal(combined.packingKop, 2000);
  assert.equal(combined.totalKop, 132050);
  assert.equal(combined.regularKop, 141800);
  assert.equal(combined.personalSavingsKop, 3500);
  const sku = await app.f.createProduct({ name: "Low", ruName: "Low", price: 200, purchasePrice: 194.05 });
  await approve(sku);
  const floor = await quoteFor({ lines: [{ compositeId: sku.compositeId, quantity: 1 }] });
  assert.equal(floor.totalKop, 19405);
  assert.equal(floor.packingState, "none");
  await rule("at_cost");
  const q = await quoteFor();
  assert.equal(q.goodsKop, 122200);
  assert.equal(q.lines.find((l) => l.compositeId === coal.compositeId).lineKop, 60050);
  assert.equal(q.totalKop, 124200);
  assert.equal(q.packingKop, 2000);
  assert.equal(q.packingState, "estimated");
  assert.equal(q.canSubmit, true);
  const options = await quoteFor({ promocode: cost });
  assert.equal(options.goodsKop, 122200);
  assert.equal(options.alternatives.find((a) => a.choice === "code").totalKop, 135550);
  const code = await quoteFor({ promocode: cost, choice: "code" });
  assert.equal(code.totalKop, 135550);
  assert.equal(code.packingKop, 2000);
  assert.equal(code.canSubmit, true);
});

test("only a current scope needs consent and an unavailable cost code cannot hide a personal saving", async () => {
  const { quoteFor, buyer, customerId, items, category, other, rule, cost, coal } = await priceFixture(app);
  await rule(10, [{ documentId: category.documentId, name: "coal" }]);
  await app.f.products().where({ document_id: coal.documentId }).update({ purchase_price: null });
  const preview = await quoteFor({ promocode: cost });
  const line = preview.lines.find((item) => item.compositeId === coal.compositeId);
  assert.equal(line.benefitLabel, "personal");
  assert.equal(line.notice, null);
  assert.equal(preview.lines.find((item) => item.compositeId === other.compositeId).unitKop, 48500);
  assert.equal(preview.packingKop, 0);
  const { PRICE_RULE } = await import("../src/customer-account/types.js");
  await app.strapi.db.query(PRICE_RULE).update({
    where: { customerId },
    data: { categories: [{ documentId: "retired", name: "coal" }] }
  });
  assert.equal((await quoteFor()).choice, "ordinary");
  const accepted = await (await app.prepare({ items, expectedTotal: 1493 }, undefined, buyer)).submit();
  assert.equal(accepted.receipt.value, 1493);
});
