import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { parseComment } = require("../src/order-telegram/commands.js");

const remove = (reason, lines) => ({ type: "items", kind: "remove", reason, lines });
const line = (position, quantity = null) => ({ position, quantity });

test("parseComment maps status emojis to status results", () => {
  assert.deepEqual(parseComment("🔄 повернули"), { type: "status", status: "В обробці", cancelReason: null });
  assert.deepEqual(parseComment("👌 клієнт підтвердив"), { type: "status", status: "Підтверджено", cancelReason: null });
  assert.deepEqual(parseComment("👌🏽"), { type: "status", status: "Підтверджено", cancelReason: null });
  assert.deepEqual(parseComment("📦 ТТН 1"), { type: "status", status: "Відправлено", cancelReason: null });
  assert.deepEqual(parseComment("✅"), { type: "status", status: "Виконано", cancelReason: null });
  assert.deepEqual(parseComment("❌"), { type: "status", status: "Скасовано", cancelReason: "client_refused" });
  assert.deepEqual(parseComment("❌ 3 дні не бере трубку"), {
    type: "status",
    status: "Скасовано",
    cancelReason: "client_refused",
  });
});

test("parseComment treats a bare or note-only 🚫 as a supplier cancellation", () => {
  const expected = { type: "status", status: "Скасовано", cancelReason: "supplier_out" };
  assert.deepEqual(parseComment("🚫"), expected);
  assert.deepEqual(parseComment("🚫 нема нічого"), expected);
});

test("parseComment reads positions and quantities", () => {
  assert.deepEqual(parseComment("➖ 3"), remove("client_refused", [line(3)]));
  assert.deepEqual(parseComment("🚫 2 5"), remove("supplier_out", [line(2), line(5)]));
  assert.deepEqual(parseComment("🚫 3 х2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3x2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3 × 2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3 X 2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3*2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 2, 5х1 нема"), remove("supplier_out", [line(2), line(5, 1)]));
  assert.deepEqual(parseComment("🚫 2 банки нема"), remove("supplier_out", [line(2)]));
});

test("parseComment parses restore commands", () => {
  assert.deepEqual(parseComment("➕"), { type: "items", kind: "restore", reason: null, lines: [] });
  assert.deepEqual(parseComment("➕ 2 х1"), { type: "items", kind: "restore", reason: null, lines: [line(2, 1)] });
  assert.deepEqual(parseComment("➕ 3"), { type: "items", kind: "restore", reason: null, lines: [line(3)] });
  assert.deepEqual(parseComment("➕ 101"), { type: "items", kind: "restore", reason: null, lines: [line(101)] });
});

test("parseComment accepts storefront URLs in any locale and reads each quantity", () => {
  const uk = "https://hookahstore.com.ua/uk/accessory/kalaudi/kaloud/313-lotus?view=1#details";
  const ru = "https://www.hookahstore.com.ua/ru/coal/coconut/brand/77-coal";
  const plain = "https://hookahstore.com.ua/accessory/tongs/brand/85-tongs/";
  const urlLine = (compositeId, odId, quantity) => ({ compositeId, odId, quantity });
  assert.deepEqual(parseComment(`➕ ${uk} x2,${ru}; ${plain} × 4.`), {
    type: "items", kind: "add", lines: [urlLine("313-lotus", 313, 2), urlLine("77-coal", 77, 1), urlLine("85-tongs", 85, 4)],
  });
  assert.deepEqual(parseComment(`➕ ${plain}`), {
    type: "items", kind: "add", lines: [urlLine("85-tongs", 85, 1)],
  });
});

test("parseComment rejects malformed additions as a whole", () => {
  const url = "https://hookahstore.com.ua/accessory/tongs/brand/85-tongs";
  const rejected = { type: "items", kind: "add", lines: [] };
  for (const rest of [
    "https://hookahstore.com.ua.example/85-tongs",
    "https://hookahstore.com.ua/accessory/tongs/brand/tongs",
    "https://hookahstore.com.ua/uk/blog/10-best-hookahs",
    "https://hookahstore.com.ua/ru/accessory/chasha/hlyniani/85-tongs",
    "https://hookahstore.com.ua/accessory/85-tongs",
    "ftp://hookahstore.com.ua/accessory/tongs/brand/85-tongs",
    `${url},https://example.org/77-coal`,
    `${url};https://example.org/77-coal`,
    `${url}/https://example.org/77-coal`,
    `${url} https://example.com/12-coal`,
    `${url} junk`,
    `${url} x0`,
    `${url} х100`,
    `${url} x21`,
    `${url}×2`,
    `${url}Х2`,
    `${url}*2`,
    `${url}x2\uFE0F\u20E3`,
    `${url}x\uFF12`,
    `${url}x\u0662`,
    `${url}%D1%852?view=1`,
    Array(21).fill(url).join(" "),
  ]) {
    assert.deepEqual(parseComment(`➕ ${rest}`), rejected);
  }
  assert.equal(parseComment(`➕ ${Array(20).fill(url).join(" ")}`).lines.length, 20);
  assert.equal(parseComment(`➕ ${url} х20;`).lines[0].quantity, 20);
});

test("parseComment ignores leading whitespace and a variation selector", () => {
  assert.deepEqual(parseComment("  ➖️ 1"), remove("client_refused", [line(1)]));
  assert.deepEqual(parseComment("\n📦️ ок"), { type: "status", status: "Відправлено", cancelReason: null });
});

test("parseComment stops at a zero position and rejects a zero quantity", () => {
  assert.deepEqual(parseComment("➖ 0"), remove("client_refused", []));
  assert.deepEqual(parseComment("➖ 2 0 3"), remove("client_refused", [line(2)]));
  assert.deepEqual(parseComment("➖ 2 х0 3"), remove("client_refused", []));
  assert.deepEqual(parseComment("➖ 1 2 х0"), remove("client_refused", []));
  assert.deepEqual(parseComment("➖"), remove("client_refused", []));
});

test("parseComment ignores other comments", () => {
  assert.equal(parseComment("привіт ➖ 1"), null);
  assert.equal(parseComment("клієнт сказав ✅"), null);
  assert.equal(parseComment("👍 ок"), null);
  assert.equal(parseComment(""), null);
  assert.equal(parseComment(null), null);
  assert.equal(parseComment(undefined), null);
  assert.equal(parseComment(42), null);
});

test("parseComment accepts a number sign before a position", () => {
  assert.deepEqual(parseComment("🚫 №2"), remove("supplier_out", [line(2)]));
  assert.deepEqual(parseComment("🚫 #2 №5х1"), remove("supplier_out", [line(2), line(5, 1)]));
  assert.deepEqual(parseComment("🚫 3 Х2"), remove("supplier_out", [line(3, 2)]));
});

test("parseComment rejects the whole command when any quantity is invalid", () => {
  assert.deepEqual(parseComment("🚫 2 x 100"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 2 x 007"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 1 2 x 100"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 2, 3 х0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 2 3 x 007"), remove("supplier_out", []));
  assert.deepEqual(parseComment("➕ 1 2 х0"), { type: "items", kind: "restore", reason: null, lines: [] });
});

test("parseComment rejects more than 20 positions in one command", () => {
  const twenty = Array.from({ length: 20 }, (_, index) => index + 1);
  assert.deepEqual(parseComment(`➖ ${twenty.join(" ")}`), remove("client_refused", twenty.map((n) => line(n))));
  assert.deepEqual(parseComment(`➖ ${twenty.join(" ")} 1`), remove("client_refused", []));
});

test("parseComment reads keycap and other Unicode digits", () => {
  assert.deepEqual(parseComment("🚫 1️⃣0️⃣"), remove("supplier_out", [line(10)]));
  assert.deepEqual(parseComment("➖ 3️⃣ х1"), remove("client_refused", [line(3, 1)]));
  assert.deepEqual(parseComment("🚫 2️⃣ 5️⃣"), remove("supplier_out", [line(2), line(5)]));
  assert.deepEqual(parseComment("🚫 🔟"), remove("supplier_out", [line(10)]));
  assert.deepEqual(parseComment("🚫 ３"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("🚫 ٣"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("🚫 ¹"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 ① нема"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 2️⃣х1️⃣"), remove("supplier_out", [line(2, 1)]));
  assert.deepEqual(parseComment("🚫 3\u20E3"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("➕ ２ x ２"), { type: "items", kind: "restore", reason: null, lines: [line(2, 2)] });
});

test("parseComment never cancels the whole order on a 🚫 with any kind of digit", () => {
  assert.deepEqual(parseComment("🚫 ０"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 нема 𝟘"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 поз 0️⃣"), remove("supplier_out", []));
});

test("parseComment does not cancel the order when a 🚫 command has digits but no position", () => {
  assert.deepEqual(parseComment("🚫 3 х0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 3 х 0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 поз 2"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 п.2"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 нема до 20 грудня"), remove("supplier_out", []));
});

test("parseComment reads digits glued to text as a position", () => {
  assert.deepEqual(parseComment("🚫 2шт"), remove("supplier_out", [line(2)]));
  assert.deepEqual(parseComment("🚫 10-12"), remove("supplier_out", [line(10)]));
});

test("💳 marks the order paid, 💸 marks a refund and ні takes the mark back", () => {
  const payment = (action, amount = null) => ({ type: "payment", action, amount });
  const cases = [
    ["💳", payment("paid")],
    ["💳 на рахунок 27.12", payment("paid")],
    ["💳 ні", payment("unpaid")],
    ["💳 не оплачено", payment("unpaid")],
    ["💳 Ніна оплатила", payment("paid")],
    ["💳 200", payment("invalid-paid")],
    ["💳 2️⃣0️⃣0️⃣", payment("invalid-paid")],
    ["💸", payment("refund")],
    ["💸 розбита колба", payment("refund")],
    ["💸 ні", payment("unrefund")],
    ["💸 200", payment("refund", 200)],
    ["💸200 грн", payment("refund", 200)],
    ["💸 200 грн. за колбу", payment("refund", 200)],
    ["💸 1 500₴", payment("refund", 1500)],
    ["💸 0", payment("invalid-refund")],
    ["💸 200.50", payment("invalid-refund")],
    ["💸 200 гривень за колбу", payment("refund", 200)],
    ["💸 200 гривень за 2 колби", payment("invalid-refund")],
    ["💸 200 грн за колбу + 100 за доставку", payment("invalid-refund")],
    ["💸 200 грн і ще 100", payment("invalid-refund")],
    ["💸 не оплачена доставка", payment("invalid-refund")],
    ["💸 не оплачено", payment("invalid-refund")],
    ["💳 не оплачена доставка", payment("invalid-paid")],
    ["💳 ні 200", payment("invalid-paid")],
    ["💸 не 200", payment("invalid-refund")],
    ["💸 0.5 грн", payment("invalid-refund")],
    ["💸 2 колби", payment("invalid-refund")],
    ["💸 повернув 200 грн", payment("invalid-refund")],
    ["💸 -200", payment("invalid-refund")],
    ["💸 ні, не підійшов розмір", payment("unrefund")],
    ["💸 не підійшов розмір", payment("invalid-refund")],
    ["💸 не було в наявності", payment("invalid-refund")],
    ["💳 немає оплати", payment("invalid-paid")],
    ["💳 ще не оплачено", payment("invalid-paid")],
    ["💳 не оплачено доставку", payment("invalid-paid")],
    ["💳 Немирів, на рахунок", payment("paid")],
    ["💸 немає повернення", payment("invalid-refund")],
    ["💸 гроші не повернули", payment("invalid-refund")],
    ["💸 200 грн не повернули", payment("invalid-refund")],
    ["💳 не той рахунок", payment("invalid-paid")],
    ["💳\uFE0E ні", payment("unpaid")],
    ["💸\uFE0F ні", payment("unrefund")],
    ["💸 200 грн + 100 грн", payment("invalid-refund")],
    ["💸 200 грн, 50 коп.", payment("invalid-refund")],
    ["💸 200 грн/300 грн", payment("invalid-refund")],
    ["💸 200 грн за колбу і 100 грн за доставку", payment("invalid-refund")],
  ];
  for (const [text, expected] of cases) assert.deepEqual(parseComment(text), expected, text);
  assert.equal(parseComment("Оплачено 💳"), null);
});

test("↩️ records the delivery of an uncollected parcel and ні takes it back", () => {
  const loss = (action, amount = null) => ({ type: "payment", action, amount });
  const cases = [
    ["↩️ 180", loss("loss", 180)],
    ["↩️180 грн", loss("loss", 180)],
    ["↩️ 1 500 ₴", loss("loss", 1500)],
    ["↩️ 180 грн не забрав посилку", loss("loss", 180)],
    ["↩️ 180 гривень, відмова на відділенні", loss("loss", 180)],
    ["\u21A9 180", loss("loss", 180)],
    ["\u21A9\uFE0E 180", loss("loss", 180)],
    ["  ↩️ 180.", loss("loss", 180)],
    ["↩️ 1️⃣8️⃣0️⃣", loss("loss", 180)],
    ["↩️ 20451623784535", loss("loss", 20451623784535)],
    ["↩️ ні", loss("unloss")],
    ["↩️ Ні, забрав", loss("unloss")],
    ["↩️", loss("invalid-loss")],
    ["↩️ не забрав", loss("invalid-loss")],
    ["↩️ 180 не забрав", loss("invalid-loss")],
    ["↩️ 180.50", loss("invalid-loss")],
    ["↩️ 0", loss("invalid-loss")],
    ["↩️ 180 грн + 70", loss("invalid-loss")],
    ["↩️ 180 грн за 2 посилки", loss("invalid-loss")],
    ["↩️ ні 180", loss("invalid-loss")],
    ["↩️ -180", loss("invalid-loss")],
    ["↩️ 2 посилки", loss("invalid-loss")],
    ["↩️ ніж 180", loss("invalid-loss")],
    ["↩️ 99999999999999999999", loss("invalid-loss")],
  ];
  for (const [text, expected] of cases) assert.deepEqual(parseComment(text), expected, text);
  assert.equal(parseComment("не забрав ↩️ 180"), null);
  assert.equal(parseComment("\u21AA\uFE0F 180"), null);
});
