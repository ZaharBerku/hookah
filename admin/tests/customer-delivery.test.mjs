import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDelivery } from "../src/customer-account/delivery.js";

const city = {
  settlementRef: "e718a680-4b33-11e4-ab6d-005056801329",
  deliveryCityRef: "8d5a980d-391c-11dd-90d9-001a92567626",
  cityLabel: "м. Київ, Київська обл.",
};
const branch = { warehouseRef: "1ec09d88-e1c2-11e3-8c4a-0050568002cf", warehouseLabel: "Відділення №1: вул. Пирогівський шлях, 135" };
const address = { street: "вул. Хрещатик", house: "1А", apartment: "12" };
const warehouse = { deliveryType: "warehouse", ...city, ...branch };
const courier = { deliveryType: "courier", ...city, ...address };

test("each delivery type keeps only its own fields", () => {
  assert.deepEqual(validateDelivery(warehouse), warehouse);
  assert.deepEqual(validateDelivery(courier), courier);
  assert.deepEqual(validateDelivery({ ...warehouse, ...address, comment: "extra" }), warehouse);
  assert.deepEqual(validateDelivery({ ...courier, ...branch, phone: "0671234567" }), courier);
});

test("addresses are trimmed and the apartment is optional", () => {
  const { apartment, ...house } = courier;
  assert.ok(apartment);
  for (const empty of [undefined, null, "", "  "]) {
    assert.deepEqual(validateDelivery({ ...house, apartment: empty }), house);
  }
  assert.deepEqual(validateDelivery({ ...courier, street: "  вул.   Хрещатик " }), courier);
});

test("missing, incomplete and oversized deliveries are rejected as a whole", () => {
  for (const value of [undefined, null, "", "warehouse", [], [warehouse], {}, city]) {
    assert.equal(validateDelivery(value), null);
  }
  for (const key of ["deliveryType", ...Object.keys(city), ...Object.keys(branch)]) {
    assert.equal(validateDelivery({ ...warehouse, [key]: " " }), null, key);
    assert.equal(validateDelivery({ ...warehouse, [key]: undefined }), null, key);
    assert.equal(validateDelivery({ ...warehouse, [key]: { $ne: null } }), null, key);
  }
  for (const key of ["street", "house"]) assert.equal(validateDelivery({ ...courier, [key]: "" }), null, key);
  for (const change of [
    { deliveryType: "pickup" }, { street: "a".repeat(201) }, { house: "1".repeat(51) }, { apartment: "1".repeat(51) },
    { apartment: 12 }, { cityLabel: "a".repeat(201) }, { settlementRef: "a".repeat(101) }, { settlementRef: "../orders" },
    { street: "вул.\u0000" },
  ]) {
    assert.equal(validateDelivery({ ...courier, ...change }), null, JSON.stringify(change).slice(0, 60));
  }
  assert.equal(validateDelivery({ ...warehouse, warehouseLabel: "a".repeat(301) }), null);
  assert.ok(validateDelivery({ ...courier, street: "a".repeat(200), house: "1".repeat(50), apartment: "1".repeat(50) }));
});
