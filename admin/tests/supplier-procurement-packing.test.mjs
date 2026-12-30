import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { changeOrderItems } from "../src/api/order/utils/order-item-changes.js";
import { formatProcurement } from "../src/supplier-procurement/format.js";
import { loadOrders } from "../src/supplier-procurement/orders.js";
import { prepareSupplierOrder } from "../src/supplier-procurement/prepare.js";
import { changedOrders, readSnapshot } from "../src/supplier-procurement/snapshot.js";
import { claimsApp } from "./support/claims.mjs";
import { pack, packingBasket, portion } from "./support/packing-basket.mjs";
import { SKIP_REASON } from "./support/strapi.mjs";

let app;
before(async () => {
  if (SKIP_REASON) return;
  app = await claimsApp("procurement_packing");
  app.strapi.config.set("order-report.packingFee", 20);
});
after(() => app?.stop());

const snapshot = async (orderId) => {
  const page = await readSnapshot(app.strapi, (trx) => loadOrders(app.strapi, trx, { orderId }, new Date()));
  return page.orders[0];
};

async function checkReview(orderId, items, packingUah) {
  const order = await snapshot(orderId);
  assert.deepEqual([order.disposition, order.reason, order.buyerPackingKop], ["review", "packing-pending", null]);
  const result = await prepareSupplierOrder(app.strapi, { orderId, packingUah }, new Date());
  const [view] = result.orders;
  assert.deepEqual([view.disposition, view.reason, view.buyerPackingKop], ["review", "packing-pending", null]);
  assert.deepEqual([view.primary, view.alternative, view.comparison], [null, null, null]);
  assert.deepEqual(view.manual.map(({ name, quantity }) => [name, quantity]).sort(), items);
  for (const line of view.manual) {
    assert.deepEqual([line.revenueKop, line.candidates, line.referenceOffers], [null, [], []]);
  }
  const text = formatProcurement(result);
  assert.match(text, /пакування.+не погоджено/);
  assert.doesNotMatch(text, /грн|https?:|packing-pending/);
  return order;
}

async function checkDraft(orderId, goodsKop, packingKop) {
  const order = await snapshot(orderId);
  assert.equal(order.disposition, "draft");
  assert.equal(order.buyerPackingKop, packingKop);
  assert.equal(order.lines.reduce((sum, line) => sum + line.revenueKop, 0), goodsKop);
  return order;
}

test("procurement waits for the first packing agreement even when packing is free", { skip: SKIP_REASON }, async () => {
  const { id, record, one, read, decide } = await (await packingBasket(app, { unknown: true })).reserve();
  await checkReview(id, [["Other", 1]]);
  await record(1, one(0));
  const pending = await checkReview(id, [["Other", 1]], { own: 0, kalyanchik: 0, storm: 0 });
  assert.equal((await decide((await read()).proposal)).status, 200);
  assert.deepEqual(await changedOrders(app.strapi, [pending]), new Set([id]));
  await checkDraft(id, 20000, 0);
});

test("procurement ignores the estimate and keeps the agreed split until a new approval", { skip: SKIP_REASON }, async () => {
  const { id, receipt, record, split, one, read, decide } = await (await packingBasket(app)).reserve();
  assert.equal(receipt.totalKop, 82000);
  const items = [["Coal", 2], ["Other", 1]];
  await checkReview(id, items);
  await record(1, split);
  await checkReview(id, items, { kalyanchik: 35 });
  assert.equal((await decide((await read()).proposal)).status, 200);
  await checkDraft(id, 80000, 3500);
  await record((await read()).revision, one(4507));
  const previous = await checkDraft(id, 80000, 3500);
  assert.equal((await decide((await read()).proposal)).status, 200);
  assert.deepEqual(await changedOrders(app.strapi, [previous]), new Set([id]));
  await checkDraft(id, 80000, 4507);
});

test("procurement follows the current basket when an at-cost item is added and removed", { skip: SKIP_REASON }, async () => {
  const { id, other, read, decide, record } = await (await packingBasket(app, { ordinaryStart: true })).reserve();
  const original = await checkDraft(id, 75800, 0);
  const added = await changeOrderItems(app.strapi, id, {
    kind: "add", lines: [{ compositeId: other.compositeId, odId: other.odId, quantity: 1 }],
  });
  assert.equal((await decide(added.proposal)).status, 200);
  assert.deepEqual(await changedOrders(app.strapi, [original]), new Set([id]));
  const items = [["Coal", 2], ["Other", 1]];
  await checkReview(id, items);
  await record((await read()).revision, [pack("first", 3500, [portion(1, 2), portion(2)])]);
  await checkReview(id, items);
  assert.equal((await decide((await read()).proposal)).status, 200);
  await checkDraft(id, 95800, 3500);
  const removed = await changeOrderItems(app.strapi, id, {
    kind: "remove", reason: "client_refused", lines: [{ position: 2, quantity: 1 }],
  });
  assert.equal((await decide(removed.proposal)).status, 200);
  await checkDraft(id, 75800, 0);
});
