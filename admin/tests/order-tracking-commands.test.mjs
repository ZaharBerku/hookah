import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { classifyComment, parseComment } = require("../src/order-telegram/commands");
const { parseTracking } = require("../src/order-tracking/commands");
const { replies } = require("../src/order-tracking/uk");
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

test("shipment shortcuts keep the exact operations, slot bounds and position lists", () => {
  const commands = [
    ["🔁", " 1/1 20450000000002", { kind: "replace", slot: 1, total: 1, ttn: "20450000000002" }],
    ["🔁", ` 2/3 ${ttn}: 1-3, 7`, { kind: "replace", slot: 2, total: 3, ttn, positions: [1, 2, 3, 7] }],
    ["➖", " 1", { kind: "remove", slot: 1 }],
    ["🔢", " 3", { kind: "total", total: 3 }],
    ["🔍", ` 1 ${ttn}`, { kind: "verify", slot: 1, ttn }],
    ["▶", "", { kind: "resume" }],
    ["👍", " 000000000000123", { kind: "confirm", token: "00000000007b" }],
  ];
  for (const [symbol, args, operation] of commands) {
    for (const text of [
      `📦${symbol}${args}`, `📦️  ${symbol}︎${args}`, ` 📦︎${symbol}️${args} `,
      `📦${symbol}${args.trimStart()}`, `📦️ ${symbol}︎${args.trimStart()}`,
    ]) {
      assert.deepEqual(classifyComment(text), { command: { type: "tracking", ...operation }, masked: true }, text);
      for (const extra of [" later", " 📦", "\n✅"]) assert.equal(parseComment(text + extra), null, text + extra);
    }
  }
  assert.deepEqual(parseComment(`📦${ttn}`), { type: "tracking", kind: "add", slot: 1, total: 1, ttn });
  assert.deepEqual(parseComment(`📦 2/3 ${ttn}: 1-3, 7`),
    { type: "tracking", kind: "add", slot: 2, total: 3, ttn, positions: [1, 2, 3, 7] });
  assert.deepEqual(parseTracking("🔁 99/99 ТТН 2045 0000 0000 01"),
    { type: "tracking", kind: "replace", slot: 99, total: 99, ttn });
  for (const input of [
    `🔁 ${ttn}`, `🔁 2/1 ${ttn}`, `🔁 1/2 ${ttn}0`, `🔁 1/2 ${ttn}: 1,0`, `🔁 1/2 ${ttn}: 2,`,
    "➖ 0", "➖ 01", "➖ 1 2", "🔢 100", "🔢 1.5", "🔍 1", `🔍 1 ${ttn}0`, `🔍 0 ${ttn}`, "▶️ 1",
    "🔁", "➖", "🔢", "🔍", "🔢 ➖ 1", "🔢 2 🔢 3", "▶️️", "🔁 replace 1/1 " + ttn,
    `🔁1/2${ttn}`, `🔁12 ${ttn}`, `🔍1${ttn}`, `🔍1,${ttn}`, `🔁2/1 ${ttn}`, `🔁1/2 ${ttn}: 1,`,
    "🔢100", "➖01", "➖1 2", "➖１", "🔢1️⃣", "🔢3 ➖1",
  ]) {
    const command = parseComment("📦" + input);
    assert.ok(!command || command.kind === "invalid", input);
  }
  for (const input of [
    "▶1", "▶️1", "resume1", "remove1", "total3", `replace1/2 ${ttn}`, `verify1 ${ttn}`, "confirm00000000007b",
  ]) assert.equal(parseComment("📦" + input), null, input);
});

test("numeric confirmation converts exactly one complete line at both unsigned 48-bit limits", () => {
  for (const [token, digits] of [
    ["000000000000", "000000000000000"], ["00000000007b", "000000000000123"],
    ["800000000000", "140737488355328"], ["ffffffffffff", "281474976710655"],
  ]) {
    const prompt = replies.confirm("Check", token);
    const command = prompt.split("\n").at(-1);
    assert.equal(command, "📦👍 " + digits);
    assert.match(prompt, /10 хвилин/);
    assert.equal(parseComment(prompt), null);
    assert.deepEqual(parseComment(command), { type: "tracking", kind: "confirm", token });
    assert.deepEqual(parseComment("📦👍️" + digits), { type: "tracking", kind: "confirm", token });
  }
});

test("numeric confirmation cannot consume a waybill, partial token, free note or second command", () => {
  for (const text of [
    "👍", "📦👍", "👍 000000000000123", "000000000000123", "📦👍 abcdef123456",
    "📦👍 000000000000123 later", "📦👍 000000000000123 📦▶️", "📦👍 000000000000123\n✅",
    "📦👍🏽 000000000000123", "📦👍️️ 000000000000123", "📦👍 confirm 00000000007b",
  ]) assert.equal(parseComment(text), null, text);
  for (const text of [
    "📦👍 123", "📦👍 000000000123", "📦👍 20450000000001", "📦👍 0000000000000123",
    "📦👍 281474976710656", "📦👍 999999999999999", "📦👍 +000000000000123", "📦👍 0000000 00000123",
    "📦👍 000000000000123.", "📦 confirm 000000000000123", "📦 000000000000123",
    "📦👍281474976710656", "📦👍00000000000123", "📦👍0000000000000123", "📦👍0000000 00000123",
    "📦👍000000000000１２３", "📦👍000000000000123.", "📦👍🏽000000000000123",
  ]) {
    const { command, masked } = classifyComment(text);
    assert.ok(!command || command.kind === "invalid", text);
    assert.equal(masked, true, text);
  }
});

test("shipment shortcut typos keep short operands private without turning prose into commands", () => {
  for (const text of [
    "📦👍 12345 later", "📦️ 🔍︎ 1 0501234567 later", "📦🔁 1/2 1234 check", "📦👍1234 later",
    "📦👍 000,071,334,852,190", "see 📦👍 000000000000123", "📦👍 000000000000123!",
    "📦👍🏽 00000 0501234567", "📦👍️️ 00000 0501234567", "📦️️ 👍 00000 0501234567",
    "📦👍 12?", "📦👍 1 2", "📦👍🏽2", "📦👍 №12", "📦👍 1/2_3.4-5 later",
  ]) assert.deepEqual(classifyComment(text), { command: null, masked: true }, text);
});

test("shipment shortcuts protect grouped codes and waybills even with a phone-shaped suffix", () => {
  for (const text of [
    "📦👍 № 12345 0501234567", "📦👍 №1234 5 0501234567", "📦👍 №1234.5 0501234567",
    "📦🔁 №1/2 204-5_0501234567", "📦👍 № 12345-0501234567", "📦👍 12345 0501234567",
    "see 📦👍️ № 1/2_3.4+5 0501234567 later", "📦👍 2 boxes 📦👍 №1234.5 0501234567",
  ]) assert.deepEqual(classifyComment(text), { command: null, masked: true }, text);
});

test("shipment shortcuts leave small counts, amounts and times in free notes visible", () => {
  for (const text of [
    "📦 👍", "📦👍 дякую", "📦 відправлено о 14:30", "📦👍 дзвонити 0501234567",
    "📦👍 2 коробки передав водію", "📦👍 14:30 забрав кур’єр", "📦 ➖ 500 грн доставка",
    "📦🔍 3 коробки перевірено", "📦➖ 2 пізніше", "📦🔢 2 завтра", "📦👍 3 пакунки",
    "📦👍 2 коробки, дзвонити 0501234567 о 14:30", "📦➖2 пізніше", "📦️ 🔢︎2 завтра",
    "📦 ➖ 99,50 грн доставка", "📦👍 14:30, забрав кур’єр",
  ]) assert.deepEqual(classifyComment(text), { command: null }, text);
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

test("a phone exception in notes never authorizes a private operand or hides a complete parcel command", () => {
  for (const digits of ["0501234567 1500", "2045 0671234567", "380123456789", "2045,0671234567", "2045.0000.0000.01"]) {
    const { command, masked } = classifyComment("➖ " + digits);
    assert.equal(masked, true);
    assert.deepEqual(command.lines, []);
    assert.deepEqual(parseComment("💸 " + digits), { type: "payment", action: "invalid-refund", amount: null });
  }
  assert.deepEqual(parseComment("📦 2045 0671234567"),
    { type: "tracking", kind: "add", slot: 1, total: 1, ttn: "20450671234567" });
  assert.deepEqual(parseComment("📦 confirm 380123456789"), { type: "tracking", kind: "confirm", token: "380123456789" });
});

test("only ordinary contact details are exempt from masking beside numbers in a note", () => {
  const notes = [
    "25 0671234567", "550 0501234567", "0501234567 1500 грн", "050 123 45 67 11:00", "0501234567\n0671234567",
    "📦 зв'язатися +38 050 123 45 67 12:00", "📦 зв'язатися 0501234567 20.12.2026",
  ];
  const sensitive = [
    "📦 звір 380123456789", "📦 2045 0671234567 later", "2045 0671234567", "перевір 2045-067-123-45-67",
    "📦 2045_0000_0000_01", "📦 2045\u200b0000\u200b0000\u200b01", "📦confirmab122234567f",
    "📦 confirmabcdefabcdef", "📦 2045,0000,0000,01 later", "📦 👍 000,071,334,852,190",
    "📦 2/3 2045 0671234567 later", "📦 2045 0671234567: 1 later", "📦 2045-00-00 000001 later",
    "номер 2045.0000.0000.01", "номер 2045/0000/0000/01", "25 2045 0671234567", "2045 0671234567 20%",
    "confirmabcdefabcdef", "перевір ab12_2234_567f", "📦 2045-01-06-993866 later",
    "номер 204,5067,1234,567", "номер 20/45/06/71/23/45/67",
  ];
  for (const text of [...notes, ...sensitive]) assert.equal(parseComment(text), null, text);
  const masked = (text) => classifyComment(text).masked;
  assert.deepEqual(notes.filter(masked), []);
  assert.deepEqual(sensitive.filter((text) => !masked(text)), []);
});

test("punctuation beside whitespace separates fields only in ordinary notes", () => {
  const notes = [
    "2501, 0671234567", "2501 ,0671234567", "2501;\n0671234567", "2501 (0671234567)",
    "1250, 1300, 450, 990", "1250 — 1300 — 450 — 990", "14:30, 0671234567",
  ];
  const sensitive = [
    "2045 0671234567", "2045,0671234567", "2045/0671234567", "📦 2045, 0671234567 later",
    "ТТН 2045, 0000, 0000, 01", "звір ттн: 2045, 0671234567", "20450000000001, 0501234567",
    "0501234567, 20450000000001", "2045 0671234567, 1500", "1500, 2045 0671234567",
  ];
  for (const text of [...notes, ...sensitive]) assert.equal(parseComment(text), null, text);
  assert.deepEqual(notes.filter((text) => classifyComment(text).masked), []);
  assert.deepEqual(sensitive.filter((text) => !classifyComment(text).masked), []);
  assert.deepEqual(classifyComment("➖ 2045, 0671234567").command.lines, []);
});

test("internal plus signs and colons cannot turn a parcel identifier into a phone or clock", () => {
  const sensitive = [
    "📦 2045+0671234567 later", "📦 20:45:06:71:23:45:67 later", "📦 2045+067-123-45-67 later",
    "📦 20:45:06:71:23:45 later", "ТТН 2045+0671234567", "20:45:06:71:23:45:67",
  ];
  for (const text of sensitive) assert.equal(parseComment(text), null, text);
  assert.deepEqual(sensitive.filter((text) => !classifyComment(text).masked), []);
  for (const text of ["📦 2045+0671234567", "📦 20:45:06:71:23:45:67"]) {
    assert.deepEqual(classifyComment(text), { command: { type: "tracking", kind: "invalid" }, masked: true });
  }
  for (const text of ["📦 call +380671234567 14:30", "📦 call 14:30 0671234567", "📦 on 28.12.2026 14:30-18:00"]) {
    assert.deepEqual(classifyComment(text), { command: null }, text);
  }
});

test("compact sums and contacts stay visible unless whole groups form a waybill", () => {
  const notes = [
    "Сума 1250+1300+1450=4000 грн", "500+500+500+500=2000", "Оплата 1200+2900+1450+1900",
    "НП 25:0671234567", "Телефон 1:+380501234567", "Телефон 1:380501234567", "Телефони 0501234567+0671234567",
    "0501234567+1500", "1250 + 1300 + 450 + 990", "НП 25: +380671234567",
  ];
  const sensitive = [
    "номер 20450+671234567", "номер 2045+067-123-45-67", "номер 2045+067 1234567", "номер 20+45+0671234567+1",
    "500+20:45:06:71:23:45:67", "20:45:06:71:23:45:67:1", "1:20:45:06:71:23:45:67", "20:45:06:71:23:45:67+500",
    "1250+1300+450+990", "1250+1300+450+990+80", "НП 25:+380671234567", "1250+20450000000001",
    "20450000000001:1", "1250+123456789012345", "1250+ab122234567f", "ТТН 1250+1300+1450", "📦 1250+1300+1450 later",
  ];
  for (const text of [...notes, ...sensitive]) assert.equal(parseComment(text), null, text);
  assert.deepEqual(notes.filter((text) => classifyComment(text).masked), []);
  assert.deepEqual(sensitive.filter((text) => !classifyComment(text).masked), []);
});

test("an exact confirm marker protects phone-shaped proposal codes without authorizing a note", () => {
  for (const text of ["confirm 380501234567", "confirm 3801:2345:6789", "confirm 380501234567+500"]) {
    assert.deepEqual(classifyComment(text), { command: null, masked: true }, text);
  }
  for (const text of ["reconfirm 380501234567", "confirm later 380501234567", "confirm 0501234567"]) {
    assert.deepEqual(classifyComment(text), { command: null }, text);
  }
  assert.deepEqual(classifyComment("📦 confirm 380501234567"),
    { command: { type: "tracking", kind: "confirm", token: "380501234567" }, masked: true });
});

test("compact numeric mistakes in command operands stay masked and rejected", () => {
  for (const text of ["📦 1250+1300+1450", "📦 confirm 1234+5678+9012", "📦 00000:71334:85219"]) {
    assert.deepEqual(classifyComment(text), { command: { type: "tracking", kind: "invalid" }, masked: true }, text);
  }
  const removal = classifyComment("➖ 1250+1300+1450");
  assert.equal(removal.masked, true);
  assert.equal(removal.command.kind, "remove");
  assert.deepEqual(removal.command.lines, []);
  assert.deepEqual(classifyComment("💸 1250+1300+1450"),
    { command: { type: "payment", action: "invalid-refund", amount: null }, masked: true });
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
