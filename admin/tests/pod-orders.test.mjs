import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PROMOCODE_UID, assertRejected, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";

let app;
let strapi;
let f;

before(async () => {
  app = await startStrapi({ name: "pod_orders" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

const discountsOf = (data) =>
  Object.fromEntries(data.order.map((item) => [item.compositeId, item.discount]));

test("a pod outside the code scope counts toward the minimum and keeps its discount", async () => {
  const { tobacco } = await f.sharedRecords();
  const promo = await f.createPromocode({ minAmount: 1500, discount: 20, categories: [tobacco.documentId] });
  const tobaccoItem = await f.createProduct({ name: "Tobacco", price: 600, category: "tobacco" });
  const pod = await f.createProduct({ name: "Pod", price: 900, category: "pod", discount: 15 });
  const items = [tobaccoItem, pod].map(({ compositeId }) => ({ compositeId, quantity: 1 }));
  await assertRejected(f.createOrder(items.slice(0, 1), { promocode: promo.name }), "PROMOCODE_INVALID");
  const { data } = await f.createOrder(items, { promocode: promo.name });
  assert.deepEqual(discountsOf(data), { [tobaccoItem.compositeId]: 20, [pod.compositeId]: 15 });
});

test("a percentage code replaces a pod's own discount only when applied", async () => {
  const { pod } = await f.sharedRecords();
  const { compositeId } = await f.createProduct({ name: "Device", price: 500, category: "pod", discount: 15 });
  const items = [{ compositeId, quantity: 1 }];
  const ordinary = await f.createOrder(items);
  assert.deepEqual(discountsOf(ordinary.data), { [compositeId]: 15 });
  const promo = await f.createPromocode({ categories: [pod.documentId], discount: 20 });
  const discounted = await f.createOrder(items, { promocode: promo.name });
  assert.deepEqual(discountsOf(discounted.data), { [compositeId]: 20 });
});

test("a code can be saved, updated and published with the pod category", async () => {
  const { tobacco, pod } = await f.sharedRecords();
  const promocodes = strapi.documents(PROMOCODE_UID);
  const { documentId } = await promocodes.create({
    data: { name: "POD-TEST", discount: 10, categories: [pod.documentId] },
  });
  await promocodes.update({ documentId, data: { categories: [tobacco.documentId, pod.documentId] } });
  await promocodes.publish({ documentId });
  const stored = await promocodes.findOne({ documentId, status: "published", populate: ["categories"] });
  assert.deepEqual(stored.categories.map(({ name }) => name).sort(), ["pod", "tobacco"]);
});

test("a pod qualifies for a purchase-price quote with one packing charge", async () => {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { pod } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, minAmount: 600, categories: [pod.documentId] });
  const product = await f.createProduct({ name: "Pod cost", price: 300, category: "pod", purchasePrice: 150 });
  await f.linkSupplier(product);
  const items = [{ compositeId: product.compositeId, quantity: 2 }];
  const quote = await quotePromocode(strapi, { name: promo.name, items });
  assert.deepEqual([quote.goodsKop, quote.packingKop, quote.totalKop], [30000, 2000, 32000]);
  assert.equal(quote.lines[0].status, "cost");
  const order = await f.createOrder([{ ...items[0], promoQuoteId: quote.quoteId }], { promocode: promo.name });
  const [line] = await f.storedItems(order);
  assert.equal(line.price, 150);
  assert.deepEqual(line.promoPricing, { status: "cost", packingKop: 2000 });
  assert.deepEqual(order.data.promoTerms.categoryIds, [pod.documentId]);
});

test("a pod keeps its own discount when it beats the purchase price", async () => {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { pod } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, categories: [pod.documentId] });
  const product = await f.createProduct({ name: "Device", price: 600, category: "pod", discount: 20, purchasePrice: 500 });
  await f.linkSupplier(product);
  const items = [{ compositeId: product.compositeId, quantity: 1 }];
  const quote = await quotePromocode(strapi, { name: promo.name, items });
  assert.equal(quote.lines[0].status, "fallback");
  assert.deepEqual([quote.goodsKop, quote.packingKop, quote.totalKop], [48000, 0, 48000]);
  const order = await f.createOrder([{ ...items[0], promoQuoteId: quote.quoteId }], { promocode: promo.name });
  const [line] = await f.storedItems(order);
  assert.deepEqual([line.price, line.discount], [600, 20]);
  assert.deepEqual(line.promoPricing, { status: "fallback", packingKop: 0 });
});
