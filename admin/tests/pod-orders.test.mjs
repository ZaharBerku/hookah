import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PRODUCT_UID, PROMOCODE_UID, assertRejected, createOrderFixtures } from "./order-fixtures.mjs";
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

const refusedPod = (error) => {
  assert.equal(error.name, "ValidationError", error.stack);
  assert.equal(error.message, "Promocodes cannot include pod products.");
  assert.deepEqual(error.details.errors[0].path, ["categories"]);
  return true;
};

test("pod lines do not count toward the promocode minimum and get no discount", async () => {
  const { tobacco } = await f.sharedRecords();
  const promocode = await f.createPromocode({ minAmount: 1000, discount: 20, categories: [tobacco.documentId] });
  const hookah = await f.createProduct({ name: "Hookah low", price: 600, category: "tobacco" });
  const pod = await f.createProduct({ name: "Pod low", price: 900, category: "pod" });
  await assertRejected(
    f.createOrder(
      [
        { compositeId: hookah.compositeId, quantity: 1 },
        { compositeId: pod.compositeId, quantity: 1 },
      ],
      { promocode: promocode.name }
    ),
    "PROMOCODE_INVALID"
  );
  const bigHookah = await f.createProduct({ name: "Hookah big", price: 1100, category: "tobacco" });
  const { data } = await f.createOrder(
    [
      { compositeId: bigHookah.compositeId, quantity: 1 },
      { compositeId: pod.compositeId, quantity: 1 },
    ],
    { promocode: promocode.name }
  );
  assert.deepEqual(discountsOf(data), { [bigHookah.compositeId]: 20, [pod.compositeId]: 0 });
});

test("a stored product discount on a pod is ignored", async () => {
  const pod = await f.createProduct({ name: "Pod stored", price: 500, category: "pod" });
  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { documentId: pod.documentId },
    data: { discount: 15 },
  });
  const { data } = await f.createOrder([{ compositeId: pod.compositeId, quantity: 1 }]);
  assert.deepEqual(discountsOf(data), { [pod.compositeId]: 0 });
});

test("a promocode that reaches pod through the database still leaves pods undiscounted", async () => {
  const { tobacco, pod: podCategory } = await f.sharedRecords();
  const promocode = await f.createPromocode({ minAmount: 0, categories: [tobacco.documentId] });
  const stored = await strapi.db.query(PROMOCODE_UID).findOne({
    where: { documentId: promocode.documentId, publishedAt: { $notNull: true } },
    populate: { categories: true },
  });
  await strapi.db.query(PROMOCODE_UID).update({
    where: { id: stored.id },
    data: { categories: [...stored.categories, podCategory].map(({ id }) => ({ id })) },
  });
  const pod = await f.createProduct({ name: "Pod bypass", price: 500, category: "pod" });
  const { data } = await f.createOrder([{ compositeId: pod.compositeId, quantity: 1 }], { promocode: promocode.name });
  assert.deepEqual(discountsOf(data), { [pod.compositeId]: 0 });
});

test("promocodes cannot be linked to pod", async () => {
  const { tobacco, pod } = await f.sharedRecords();
  const promocodes = strapi.documents(PROMOCODE_UID);
  const data = (categories) => ({
    name: `POD-${Date.now()}-${Math.random()}`,
    discount: 10,
    categories,
  });
  const before = await strapi.db.query(PROMOCODE_UID).count();
  await assert.rejects(promocodes.create({ data: data([pod.documentId]) }), refusedPod);
  assert.equal(await strapi.db.query(PROMOCODE_UID).count(), before);

  const created = await promocodes.create({ data: data([tobacco.documentId]) });
  await assert.rejects(
    promocodes.update({ documentId: created.documentId, data: { categories: [tobacco.documentId, pod.documentId] } }),
    refusedPod
  );
  const stored = await strapi.db.query(PROMOCODE_UID).findOne({
    where: { documentId: created.documentId },
    populate: { categories: true },
  });
  assert.deepEqual(stored.categories.map((item) => item.name), ["tobacco"]);
});

test("pods never contribute to the quote minimum or receive an at-cost price or a packing charge", async () => {
  const { quotePromocode } = await import("../src/api/order/utils/order-pricing.js");
  const { coal, pod } = await f.sharedRecords();
  const promo = await f.createPromocode({ usePurchasePrice: true, minAmount: 200, categories: [coal.documentId] });
  const stored = await strapi.db.query(PROMOCODE_UID).findOne({
    where: { documentId: promo.documentId, publishedAt: { $notNull: true } },
  });
  await strapi.db.query(PROMOCODE_UID).update({
    where: { id: stored.id }, data: { categories: [{ id: coal.id }, { id: pod.id }] },
  });
  const product = await f.createProduct({ name: "Pod cost", price: 300, category: "pod", purchasePrice: 150 });
  await f.linkSupplier(product);
  const regular = await f.createProduct({ name: "Non-pod", price: 100, purchasePrice: 70 });
  const items = [{ compositeId: product.compositeId, quantity: 1 }, { compositeId: regular.compositeId, quantity: 1 }];
  await assertRejected(quotePromocode(strapi, { name: promo.name, items }), "PROMOCODE_MIN_AMOUNT");
  items[1].quantity = 2;
  const quote = await quotePromocode(strapi, { name: promo.name, items });
  assert.deepEqual([quote.goodsKop, quote.packingKop, quote.totalKop], [44000, 0, 44000]);
  assert.equal(quote.lines.find((entry) => entry.compositeId === product.compositeId).status, "regular");
  const { data } = await f.createOrder([{ ...items[0], promoQuoteId: quote.quoteId }, items[1]], { promocode: promo.name });
  assert.deepEqual(data.order.find((entry) => entry.compositeId === product.compositeId).promoPricing, {
    status: "regular", packingKop: 0,
  });
});
