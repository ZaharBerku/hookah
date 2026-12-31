import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { readPostDisplay } from "../../admin/src/order-telegram/post-display.js";
import { load, src } from "./helpers/load-ts.mjs";

const { buildOrderReceipt } = load(resolve(src, "lib/orderReceipt.ts"));
const { buildStoredOrderPosts } = load(resolve(src, "lib/orderNotifier.ts"));

const item = {
  compositeId: "floor",
  name: "Item",
  id: 11,
  price: 194.05,
  discount: 0,
  quantity: 1,
  salePricing: { unitKop: 19405, baseKop: 20000, exact: true }
};
const stored = {
  name: "Test",
  address: "Test city",
  phoneNumber: "123",
  order: [item]
};

test("receipt retry once keeps the exact original price and valid structured delivery", () => {
  const [post] = buildStoredOrderPosts(stored, 9);
  assert.equal(post.snapshot.version, 3);
  assert.match(post.text, /194\.05 грн/);
  const registered = [{ ...post, messageId: 1 }];
  assert.deepEqual(readPostDisplay(registered).totals, [200, 194.05]);
  const corrupted = structuredClone(registered);
  corrupted[0].snapshot.lines[0].salePricing.unitKop = 19400;
  assert.equal(readPostDisplay(corrupted), null);
  const receipt = buildOrderReceipt(9, [{ ...item, quantity: 2 }], [item]);
  assert.equal(receipt.value, 194.05);
  assert.equal(receipt.items[0].price, 194.05);
  assert.doesNotMatch(JSON.stringify(receipt), /salePricing|baseKop/);
  assert.equal(
    buildOrderReceipt(9, [
      { ...item, salePricing: { ...item.salePricing, privateTerms: {} } }
    ]),
    null
  );
});

test("legacy totals untouched, including integer line floors without a discount", () => {
  const old = { ...item };
  delete old.salePricing;
  assert.equal(buildOrderReceipt(9, [old]).value, 194);
  assert.equal(
    buildStoredOrderPosts(
      { ...stored, order: [old], originalItems: "unavailable" },
      9
    )[0].snapshot.version,
    1
  );
});

test("estimated and unknown receipts cannot become purchase events", () => {
  const { readReceipt } = load(resolve(src, "lib/cartAnalytics.ts"));
  const receipt = buildOrderReceipt(9, [item]);
  for (const packingState of ["estimated", "unknown"]) {
    assert.equal(readReceipt({ ...receipt, packingState }), null);
  }
});
