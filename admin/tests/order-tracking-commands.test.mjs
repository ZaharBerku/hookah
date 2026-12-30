import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { parseComment } = require("../src/order-telegram/commands");
const { parseTracking } = require("../src/order-tracking/commands");
const ttn = "20450000000001";

test("parcel commands use one explicit slot or default to one of one", () => {
  const add = { type: "tracking", kind: "add", slot: 1, total: 1, ttn };
  assert.deepEqual(parseComment(` 📦️ ${ttn} `), add);
  assert.deepEqual(parseComment(`📦 ТТН ${ttn}`), add);
  assert.deepEqual(parseComment("📦 2045 0000 0000 01"), add);
  assert.deepEqual(parseComment("📦 2/3 ттн 2045 0000 0000 01"), { ...add, slot: 2, total: 3 });
  assert.deepEqual(parseComment(`📦 2/3 ${ttn}`), { ...add, slot: 2, total: 3 });
  assert.deepEqual(parseComment(`📦 replace 1/1 ${ttn}`), { ...add, kind: "replace" });
  assert.deepEqual(parseComment("📦 total 2"), { type: "tracking", kind: "total", total: 2 });
  assert.deepEqual(parseComment("📦 remove 2"), { type: "tracking", kind: "remove", slot: 2 });
  assert.deepEqual(parseComment("📦 resume"), { type: "tracking", kind: "resume" });
  assert.deepEqual(parseComment(`📦 verify 1 ${ttn}`), { type: "tracking", kind: "verify", slot: 1, ttn });
  assert.deepEqual(parseComment("📦 confirm abcdef123456"), { type: "tracking", kind: "confirm", token: "abcdef123456" });
  assert.equal(parseComment("📦").type, "status");
});

test("free notes about parcels never set a status or guess a command", () => {
  for (const note of [
    "resum", "rsume", "resme", "resuem", "resu", "resuume", "reusme", "res.me", "re sume", "/RESME!", "resme please",
    "rеsumе", "résumé", "куігьу", "куыгьу", "КУІГЬУ", "куігьу!",
    "куьщму 1", "remve 1", "totl 2", "confrim 3fa9b1c2d4e5", "сщташкь abcdefabcdef",
    "remvoe1", "totla: 2", "remve 2/3", "remve 1 extra", "confrm abcdefabcdef", "ещефд 2",
    "remove1", "Resume", "REMOVE ?", "Confirm 123", "Total -1", "remove 1 extra", "resume tomorrow",
    "confirm abcdefabcdef later", "confirm tomorrow", "confirm xyz",
    `${ttn}: 1 later`, `${ttn}: 1 ✅`, `${ttn}: a`, `${ttn}: 1 2x`, "подзвонити 2045 0000 0000 01", `${ttn} extra`, `TTN ${ttn}`,
    "відправлено 2045 0000 0000 01", "note 2045-0000-0000-01", "resumed", "confirming", "verified",
    "ok", "👍", "- відправлено", ".", "відправлено 2 посилки", "ТТН 1234: 2 місця",
    "відправлено о 14:30", "сьогодні о 9:15", "відправлено, місць: 2", "дзвонити: 22 33 44",
  ]) {
    assert.equal(parseComment(`📦${note}`), null, note);
  }
});

test("malformed tracking input must never mark an order shipped", () => {
  for (const text of [
    "ТТН 1234: 1-4", "123", "00000000000000", `${ttn}0`, `${ttn} ${ttn}`,
    `1/0 ${ttn}`, `2/1 ${ttn}`, `0/1 ${ttn}`, `1/100 ${ttn}`, `01/2 ${ttn}`, `/2 ${ttn}`,
    "1/2", "total", "total 0", "replace", `replace ${ttn}`, "verify 1", "confirm", "confirm ab12", "１２３",
    "remove", "remove 0", "remove 01", "remove 100", "remove 2/3", "resume 1",
    "ТТН 1234", "ТТН 1", "ТТН 1234567890", "ТТН 0000 0000 0000 00", "ТТН 2045 0000 0000 0", "-123",
  ]) assert.deepEqual(parseComment(`📦 ${text}`), { type: "tracking", kind: "invalid" }, text);
});

test("unsupported parcel labels get format guidance only for numeric attempts", () => {
  for (const prefix of ["№", "#", "ТТН: ", "ТТН №", "ттн#", "2/3 ТТН: "]) {
    assert.deepEqual(parseComment(`📦 ${prefix}${ttn}`), { type: "tracking", kind: "invalid" });
    assert.equal(parseComment(`📦 ${prefix}${ttn} later`), null);
  }
});

test("waybills accept optional position ranges and return unique sorted positions", () => {
  assert.deepEqual(parseTracking("1/2 20451623812242: 1-4"),
    { type: "tracking", kind: "add", slot: 1, total: 2, ttn: "20451623812242", positions: [1, 2, 3, 4] });
  assert.deepEqual(parseTracking("2/3 2045 1600 0000 00: 5,7").positions, [5, 7]);
  assert.deepEqual(parseTracking("20451600000000: 1, 3 ,5-7").positions, [1, 3, 5, 6, 7]);
  for (const dash of ["–", "—", "−"]) {
    assert.deepEqual(parseTracking(`20451600000000: 1${dash}3`).positions, [1, 2, 3]);
  }
  assert.deepEqual(parseTracking("1/2 20451623812242: 1 - 4, 7, 7").positions, [1, 2, 3, 4, 7]);
  assert.deepEqual(parseTracking("replace 2/3 20451600000001: 5,7").kind, "replace");
  assert.equal("positions" in parseTracking("1/2 20451623812242"), false);
  assert.deepEqual(parseComment(`📦 replace 1/2 ${ttn}: 99 7 2-3,2`).positions, [2, 3, 7, 99]);
});

test("empty and malformed position lists invalidate the entire tracking command", () => {
  for (const bad of ["1/2 20451623812242:", "1/2 20451623812242: 4-1", "1/2 20451623812242: 0",
    "1/2 20451623812242: 100", "1/2 20451623812242: 1?"]) assert.equal(parseTracking(bad).kind, "invalid");
  for (const list of [",", "1,", "1,,3", "1, ,3", "1:2", "1-2-3", "1 2.", "1-100", "-2", "3-"]) {
    assert.equal(parseComment(`📦 ${ttn}: ${list}`).kind, "invalid");
  }
});
