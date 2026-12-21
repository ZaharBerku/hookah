import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { parseComment } = require("../src/order-telegram/commands");
const ttn = "20450000000001";

test("parcel commands use one explicit slot or default to one of one", () => {
  const add = { type: "tracking", kind: "add", slot: 1, total: 1, ttn };
  assert.deepEqual(parseComment(` 📦️ ${ttn} `), add);
  assert.deepEqual(parseComment(`📦 2/3 ${ttn}`), { ...add, slot: 2, total: 3 });
  assert.deepEqual(parseComment(`📦 replace 1/1 ${ttn}`), { ...add, kind: "replace" });
  assert.deepEqual(parseComment("📦 total 2"), { type: "tracking", kind: "total", total: 2 });
  assert.deepEqual(parseComment(`📦 verify 1 ${ttn}`), { type: "tracking", kind: "verify", slot: 1, ttn });
  assert.deepEqual(parseComment("📦 confirm abcdef123456"), { type: "tracking", kind: "confirm", token: "abcdef123456" });
  assert.equal(parseComment("📦").type, "status");
});

test("malformed tracking input must never mark an order shipped", () => {
  for (const text of [
    "123", "00000000000000", `${ttn}0`, `${ttn} extra`, `${ttn} ${ttn}`, `TTN ${ttn}`,
    `1/0 ${ttn}`, `2/1 ${ttn}`, `0/1 ${ttn}`, `1/100 ${ttn}`, `01/2 ${ttn}`, `/2 ${ttn}`,
    "1/2", "total", "total 0", "replace", `replace ${ttn}`, "verify 1", "confirm", "confirm xyz", "１２３",
  ]) assert.deepEqual(parseComment(`📦 ${text}`), { type: "tracking", kind: "invalid" }, text);
});
