import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const {
  SERVICE_TYPES,
  cacheSeconds,
  dispatchDates,
  formatRange,
  isCityRef,
  readDeliveryDate,
  toRange
} = load(resolve(src, "lib/deliveryEstimate.ts"));

const answer = (date) => ({
  success: true,
  data: [{ DeliveryDate: { date, timezone_type: 3, timezone: "Europe/Kyiv" } }]
});

test("dispatch days are tomorrow and the day after by the Kyiv calendar", () => {
  assert.deepEqual(dispatchDates(new Date("2026-12-22T10:00:00Z")), [
    "23.12.2026",
    "24.12.2026"
  ]);
  assert.deepEqual(dispatchDates(new Date("2026-12-22T22:30:00Z")), [
    "24.12.2026",
    "25.12.2026"
  ]);
});

test("dispatch days roll over the month and the year", () => {
  assert.deepEqual(dispatchDates(new Date("2026-12-30T10:00:00Z")), [
    "31.12.2026",
    "01.01.2027"
  ]);
});

test("the carrier's delivery date is read as a calendar day", () => {
  assert.equal(
    readDeliveryDate(answer("2026-12-24 15:00:00.000000")),
    "2026-12-24"
  );
});

test("a failed or malformed carrier answer gives no date", () => {
  assert.equal(readDeliveryDate({ success: false, data: [] }), null);
  assert.equal(readDeliveryDate(answer("24.12.2026")), null);
  assert.equal(readDeliveryDate({ success: true, data: [{}] }), null);
  assert.equal(readDeliveryDate(null), null);
  assert.equal(readDeliveryDate("oops"), null);
});

test("the range runs from the earliest to the latest date", () => {
  assert.deepEqual(toRange(["2026-12-25", "2026-12-24"]), {
    from: "2026-12-24",
    to: "2026-12-25"
  });
  assert.deepEqual(toRange(["2026-12-24", "2026-12-24"]), {
    from: "2026-12-24",
    to: "2026-12-24"
  });
});

test("a missing date leaves no range", () => {
  assert.equal(toRange(["2026-12-24", null]), null);
  assert.equal(toRange([]), null);
});

test("the range reads as a day, a span inside a month, or a span across months", () => {
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-24" }, "uk"),
    "24 грудня"
  );
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-25" }, "uk"),
    "24–25 грудня"
  );
  assert.equal(
    formatRange({ from: "2026-12-31", to: "2027-01-02" }, "uk"),
    "31 грудня – 2 січня"
  );
  assert.equal(
    formatRange({ from: "2026-12-24", to: "2026-12-25" }, "ru"),
    "24–25 декабря"
  );
});

test("only a settlement reference passes as a city", () => {
  assert.equal(isCityRef("db5c88f5-391c-11dd-90d9-001a92567626"), true);
  assert.equal(isCityRef(""), false);
  assert.equal(isCityRef("Львів"), false);
  assert.equal(isCityRef(["db5c88f5-391c-11dd-90d9-001a92567626"]), false);
  assert.equal(isCityRef(null), false);
});

test("an estimate is cached for an hour but never past Kyiv midnight", () => {
  assert.equal(cacheSeconds(new Date("2026-12-22T10:00:00Z")), 3600);
  assert.equal(cacheSeconds(new Date("2026-12-22T21:50:00Z")), 600);
  assert.equal(cacheSeconds(new Date("2026-12-22T21:59:59.900Z")), 1);
});

test("each delivery type maps to a carrier service", () => {
  assert.deepEqual(SERVICE_TYPES, {
    warehouse: "WarehouseWarehouse",
    courier: "WarehouseDoors"
  });
});
