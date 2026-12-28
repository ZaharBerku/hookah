import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { rankLinks } = require("../src/api/supplier-link/utils/ranking.js");

test("loading order report suppliers does not load the supplier watch diff", () => {
  require("../src/order-report/suppliers.js");
  assert.equal(require.resolve("../src/supplier-watch/diff.js") in require.cache, false);
});

test("ranking uses finite priorities and defaults missing, empty or invalid values to 100 without sorting in place", () => {
  const priorities = [101, null, "", 100, undefined, "1x", Infinity, "99.5", 99, 0];
  const links = Object.freeze(priorities.map((priority) => ({ supplier: { priority } })));
  const ranked = rankLinks(links).map(({ supplier }) => supplier.priority);
  assert.deepEqual(ranked, [0, 99, "99.5", null, "", 100, undefined, "1x", Infinity, 101]);
});

test("missing IDs sort last at each level and tied links keep their original order", () => {
  const noSupplier = { item: { id: 1 } };
  const noItem = { supplier: { id: 1 } };
  const red = { supplier: { id: 1 }, item: { id: 2 }, option: "Red" };
  const blue = { ...red, option: "Blue" };
  assert.deepEqual(rankLinks([noSupplier, noItem, red, blue]), [red, blue, noItem, noSupplier]);
});
