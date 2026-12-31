import assert from "node:assert/strict";
import { test } from "node:test";

const lines = [
  { lineId: 1, quantity: 2, lineKop: 60000, benefitLabel: "at_cost" },
  { lineId: 2, quantity: 1, lineKop: 20000, benefitLabel: "base" },
];
const portion = (lineId, quantity = 1) => ({ lineId, quantity });
const parcel = (parcelId, costKop, allocations, paidBy = "store") => ({ parcelId, costKop, allocations, paidBy });
const all = [portion(1, 2), portion(2)];
const calculate = async (...args) => (await import("../src/order-portal/packing.js")).calculatePacking(...args);

test("one mixed parcel carries one expense and ordinary-only parcels cost the buyer nothing", async () => {
  assert.deepEqual(await calculate(lines, [parcel("one", 1500, all)]), { packingState: "final", packingKop: 1500, totalKop: 81500 });
  const groups = [parcel("one", 1500, [portion(1, 2)]), parcel("two", 2000, [portion(2)])];
  assert.equal((await calculate(lines, groups)).packingKop, 1500);
  assert.deepEqual(await calculate(lines.slice(1)), { packingState: "none", packingKop: 0, totalKop: 20000 });
});

test("carrier already charged, estimated, unknown and a confirmed free parcel are distinct", async () => {
  for (const [fee, paidBy] of [[1700, "carrier"], [0, "store"]]) {
    assert.deepEqual(await calculate(lines, [parcel("one", fee, all, paidBy)]), { packingState: "final", packingKop: 0, totalKop: 80000 });
  }
  assert.deepEqual(await calculate(lines), { packingState: "unknown", packingKop: null, totalKop: null });
  assert.deepEqual(await calculate(lines, undefined, 2000), { packingState: "estimated", packingKop: 2000, totalKop: 82000 });
  assert.equal((await calculate(lines, undefined, 0)).packingState, "unknown");
});

test("missing, duplicated, excessive and invalid allocations or prices are rejected", async () => {
  for (const group of [
    [], [parcel("one", -1, all)], [parcel("one", null, all)], [parcel("one", 1.1, all)], [parcel("one", 0, all, "unknown")],
    [parcel("one", 0, [portion(1)])], [parcel("one", 0, [portion(1, 3), portion(2)])], [parcel("one", 0, [...all, portion(3)])],
    [parcel("one", 1, [portion(1), portion(1), portion(2)])], [parcel("one", 1, [portion(1)]), parcel("one", 2, [portion(1), portion(2)])],
    [parcel("one", 0, [...all, portion(3, 0)])], [parcel("one", 0, [portion(1, 0.5), portion(2)])], [parcel("", 2, all)],
  ]) await assert.rejects(calculate(lines, group), /INVALID_PACKING/);
});
