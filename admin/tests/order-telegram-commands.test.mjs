import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { classifyComment, parseComment } = require("../src/order-telegram/commands.js");

const remove = (reason, lines) => ({ type: "items", kind: "remove", reason, lines });
const line = (position, quantity = null) => ({ position, quantity });

test("standalone controls accept only an optional selector and one hand tone", () => {
  assert.deepEqual(parseComment(" 🔄 "), { type: "status", status: "В обробці", cancelReason: null });
  for (const emoji of ["👌", "👌🏽", "👌️🏿"]) {
    assert.deepEqual(parseComment(emoji), { type: "status", status: "Підтверджено", cancelReason: null });
  }
  assert.deepEqual(parseComment("📦️"), { type: "status", status: "Відправлено", cancelReason: null });
  assert.deepEqual(parseComment("✅"), { type: "status", status: "Виконано", cancelReason: null });
  assert.deepEqual(parseComment("❌"), { type: "status", status: "Скасовано", cancelReason: "client_refused" });
  assert.deepEqual(parseComment("🚫"), { type: "status", status: "Скасовано", cancelReason: "supplier_out" });
});

test("free notes and mixed commands cannot act on a leading control", () => {
  for (const note of [
    "🔄 повернули", "👌 клієнт підтвердив", "👌🏽🏿", "👌 🏽", "✅🏽", "✅✅", "❌?", "✅ 1",
    "❌ 3 дні не бере трубку", "✅ ще не отримано", "🚫 нема нічого", "🚫 2шт", "🚫 2 банки нема",
    "🚫 2, 5х1 нема", "➕ 3 відновимо", "➖ 2? зачекай", "➖ 2х2abc", "📦 не відправлено", "📦 ✅",
    "✅\n💳", "🚫\nще чекаю", "💳 очікую оплату", "💳 💸 20", "💳 ні, чекаю", "💸 200 грн за колбу",
  ]) assert.equal(parseComment(note), null, note);
});

test("whole command validation rejects any malformed position, quantity or separator", () => {
  for (const tail of [
    "2 0 3", "2 × 0", "2 x 0 3", "2 3 х0", "10-12", "2 ✖️", "2 ✖", "2x", "2 ✖️ 2?",
    "2 3.", "2x2.", "2x2x2", "2.3", "1#3", "2#3x2", "2,,3", "2 , ,3", "2,", ",2", "2;3", "2 x 1, 0",
    "2 ✖️️ 1", "2 × 1 3*100", "2 9999999999999999999", "2 3, 4 #",
  ]) {
    for (const emoji of ["➖", "🚫", "➕"]) assert.deepEqual(parseComment(emoji + " " + tail).lines, [], tail);
  }
  for (const sign of ["✖", "✖️", "✖︎", "×", "х", "X", "Х", "x", "*"]) {
    assert.deepEqual(parseComment("➖ 3️⃣ " + sign + " 2, #4"), remove("client_refused", [line(3, 2), line(4)]));
  }
});

test("parseComment reads positions and quantities", () => {
  assert.deepEqual(parseComment("➖ 3"), remove("client_refused", [line(3)]));
  assert.deepEqual(parseComment("🚫 2 5"), remove("supplier_out", [line(2), line(5)]));
  assert.deepEqual(parseComment("🚫 3 х2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3x2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3 × 2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3 X 2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 3*2"), remove("supplier_out", [line(3, 2)]));
  assert.deepEqual(parseComment("🚫 2, 5х1"), remove("supplier_out", [line(2), line(5, 1)]));
});

test("parseComment parses restore commands", () => {
  assert.deepEqual(parseComment("➕"), { type: "items", kind: "restore", reason: null, lines: [] });
  assert.deepEqual(parseComment("➕ 2 х1"), { type: "items", kind: "restore", reason: null, lines: [line(2, 1)] });
  assert.deepEqual(parseComment("➕ 3"), { type: "items", kind: "restore", reason: null, lines: [line(3)] });
  assert.deepEqual(parseComment("➕ 101"), { type: "items", kind: "restore", reason: null, lines: [line(101)] });
});

test("numeric article commands use comma-separated catalog numbers and bounded quantities", () => {
  const article = (odId, quantity = 1) => ({ odId, quantity });
  const addition = (...lines) => ({ type: "items", kind: "add", lines });
  assert.deepEqual(parseComment("🛒 67001 ✖️ 2"), addition(article(67001, 2)));
  assert.deepEqual(parseComment("🛒️６７００１✖2️⃣, 67002"), addition(article(67001, 2), article(67002)));
  assert.deepEqual(classifyComment("🛒 67001, 67002, 67003"), {
    command: addition(article(67001), article(67002), article(67003)),
  });
  assert.deepEqual(parseComment("🛒 2147483647×20"), addition(article(2147483647, 20)));
  assert.deepEqual(parseComment("🛒 1 x 19, 1"), addition(article(1, 19), article(1)));
  assert.deepEqual(parseComment("➕ 67001"), { type: "items", kind: "restore", reason: null, lines: [line(67001)] });
  const twenty = Array.from({ length: 20 }, (_, i) => 67001 + i);
  assert.deepEqual(parseComment("🛒 " + twenty.join(",")), addition(...twenty.map((id) => article(id))));
  for (const text of [
    "", "67001 2", "67001 67002", "67001;67002", "67001,,67002", ",67001", "67001,", "67001, ,67002",
    "0", "67001, 0", "2147483648", "667000000000000001", "1.5", "-1", "67001 x", "67001 ✖️ 0",
    "67001 x2.5", "67001 ✖️ 21", "67001, 67002 ✖️", "67001 *2, 67002 ✖️ 3?", "67001 x2 x3",
    "67001×11, 67002, 67001×10", "67001 x20, 67001", twenty.join(",") + ",67021",
  ]) assert.deepEqual(parseComment("🛒 " + text), addition(), text);
  for (const text of ["67001 later", "67001, ➕ 2", "67001, https://hookahstore.com.ua/coal/a/b/67002-c"]) {
    assert.equal(parseComment("🛒 " + text), null, text);
  }
});

test("numeric article attempts cannot use or expose fragmented waybills and proposal codes", () => {
  for (const text of [
    "20450000000001", "000000000000001", "67001,2045,0671234567", "2045, 1234, 5678, 90",
    "2045, 0671234567 later", "2045+0671234567", "20:45:06:71:23:45:67", "confirmab122234567f",
    "000,071,334,852,190", "00000.71334.85219", "00000,71334,85219 later",
  ]) {
    const { command, masked } = classifyComment("🛒 " + text);
    assert.equal(masked, true, text);
    if (command) assert.deepEqual(command.lines, [], text);
  }
});

test("masked numeric article groups discard all operands and only request explicit quantities", () => {
  for (const text of ["313, 650, 2055, 2303", "1234567,1234568", "67001, 67002, 7001", "2045, 1234, 5678, 90"]) {
    assert.deepEqual(classifyComment("🛒 " + text), {
      command: { type: "items", kind: "add", lines: [], needsArticleQuantities: true }, masked: true,
    }, text);
  }
  assert.deepEqual(classifyComment("🛒 2045, 0671234567"), {
    command: { type: "items", kind: "add", lines: [] }, masked: true,
  });
});

test("parseComment accepts storefront URLs in any locale and reads each quantity", () => {
  const uk = "https://hookahstore.com.ua/uk/accessory/kalaudi/kaloud/313-lotus?view=1#details";
  const ru = "https://www.hookahstore.com.ua/ru/coal/coconut/brand/77-coal";
  const plain = "https://hookahstore.com.ua/accessory/tongs/brand/85-tongs/";
  const urlLine = (compositeId, odId, quantity) => ({ compositeId, odId, quantity });
  assert.deepEqual(parseComment(`➕ ${uk} x2,${ru}; ${plain} ✖️ 4`), {
    type: "items", kind: "add", lines: [urlLine("313-lotus", 313, 2), urlLine("77-coal", 77, 1), urlLine("85-tongs", 85, 4)],
  });
  assert.deepEqual(parseComment(`➕ ${plain}`), {
    type: "items", kind: "add", lines: [urlLine("85-tongs", 85, 1)],
  });
});

test("an ambiguous quantity at the decoded end of a link rejects every operand", () => {
  const link = "https://hookahstore.com.ua/uk/coal/coconut/brand/77-coal";
  for (const suffix of ["?view=1#detailsx2", "#detailsx0", "#detailsx21", "#detailsX2.5", "#details%782",
    "?view=1%58%32", "?view=1x2"]) {
    const request = "➕ " + link + suffix;
    assert.deepEqual(parseComment(request).lines, []);
    assert.deepEqual(classifyComment(request + ", " + link).command.lines, []);
    assert.deepEqual(parseComment("➕ " + link + " ✖️ 2; " + link + suffix).lines, []);
    assert.equal(parseComment(request + " x1").lines[0].quantity, 1);
    assert.equal(parseComment(request + " ✖️ 2").lines[0].quantity, 2);
  }
  for (const suffix of ["-x2", "#reviews", "?view=1x2#details", "?ref=inbox", "?utm_content=300x250", "?x=2"]) {
    assert.equal(parseComment("➕ " + link + suffix).lines[0].quantity, 1, suffix);
  }
});

test("product links mask long numeric groups but accept a word separating the counters", () => {
  const link = "➕ https://hookahstore.com.ua/uk/coal/coconut/brand/";
  assert.deepEqual(classifyComment(link + "1-handler-item-251-12345-1001"), {
    command: { type: "items", kind: "add", lines: [] }, masked: true,
  });
  const compositeId = "1-handler-item-251-sample-12345-1001";
  assert.deepEqual(classifyComment(link + compositeId), {
    command: { type: "items", kind: "add", lines: [{ compositeId, odId: 1, quantity: 1 }] },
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
    `${url} x0`,
    `${url} х100`,
    `${url} x21`,
    ...["×2", "✖2", "✖️2", "✖️", "✖ 2", "×", "?", ".", " x", " ✖️ 2.", " ✖️ 2?", " x 2 x 3",
      " ✖️ 21", " *0", " х20;", ",", "?view=1✖️2", "#details×2", "%E2%9C%96%EF%B8%8F2", "✅",
    ].map((tail) => url + tail),
    url + ",," + url, url + " ; ," + url, url + " x2" + url,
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
  assert.equal(parseComment("➕ " + url + " junk"), null);
  assert.equal(parseComment("➕ " + url + " ✖️ 2 tomorrow"), null);
  assert.equal(parseComment(`➕ ${Array(20).fill(url).join(" ")}`).lines.length, 20);
  assert.equal(parseComment(`➕ ${url} х20`).lines[0].quantity, 20);
});

test("parseComment ignores leading whitespace and a variation selector", () => {
  assert.deepEqual(parseComment("  ➖️ 1"), remove("client_refused", [line(1)]));
  assert.deepEqual(parseComment("\n📦️ "), { type: "status", status: "Відправлено", cancelReason: null });
});

test("parseComment rejects a zero position and rejects a zero quantity", () => {
  assert.deepEqual(parseComment("➖ 0"), remove("client_refused", []));
  assert.deepEqual(parseComment("➖ 2 0 3"), remove("client_refused", []));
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

test("waybill and proposal operands cannot become item positions or refund amounts", () => {
  for (const digits of ["20450000000001", "00000000000001", "000000000000001", "000000000001",
    "２０４５０００００００００１", "20 450 000 000 001", "2045 1234 5678 90"]) {
    for (const emoji of ["➖", "🚫", "➕"]) {
      assert.deepEqual(parseComment(`${emoji} 1, ${digits}`).lines, []);
    }
    assert.deepEqual(parseComment("💸 " + digits), { type: "payment", action: "invalid-refund", amount: null });
  }
});

test("parseComment reads keycap and other Unicode digits", () => {
  assert.deepEqual(parseComment("🚫 1️⃣0️⃣"), remove("supplier_out", [line(10)]));
  assert.deepEqual(parseComment("➖ 3️⃣ х1"), remove("client_refused", [line(3, 1)]));
  assert.deepEqual(parseComment("🚫 2️⃣ 5️⃣"), remove("supplier_out", [line(2), line(5)]));
  assert.deepEqual(parseComment("🚫 🔟"), remove("supplier_out", [line(10)]));
  assert.deepEqual(parseComment("🚫 ３"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("🚫 ٣"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("🚫 ¹"), remove("supplier_out", []));
  assert.equal(parseComment("🚫 ① нема"), null);
  assert.deepEqual(parseComment("🚫 2️⃣х1️⃣"), remove("supplier_out", [line(2, 1)]));
  assert.deepEqual(parseComment("🚫 3\u20E3"), remove("supplier_out", [line(3)]));
  assert.deepEqual(parseComment("➕ ２ x ２"), { type: "items", kind: "restore", reason: null, lines: [line(2, 2)] });
});

test("parseComment never cancels the whole order on a 🚫 with any kind of digit", () => {
  assert.deepEqual(parseComment("🚫 ０"), remove("supplier_out", []));
  assert.equal(parseComment("🚫 нема 𝟘"), null);
  assert.equal(parseComment("🚫 поз 0️⃣"), null);
});

test("parseComment does not cancel the order when a 🚫 command has digits but no position", () => {
  assert.deepEqual(parseComment("🚫 3 х0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 3 х 0"), remove("supplier_out", []));
  assert.deepEqual(parseComment("🚫 0"), remove("supplier_out", []));
  assert.equal(parseComment("🚫 поз 2"), null);
  assert.equal(parseComment("🚫 п.2"), null);
  assert.equal(parseComment("🚫 нема до 20 грудня"), null);
});

test("whole command payment controls accept only exact undo and whole hryvnia amounts", () => {
  const payment = (action, amount = null) => ({ type: "payment", action, amount });
  const cases = [
    ["💳", payment("paid")], ["💸", payment("refund")],
    ["💳↩️", payment("unpaid")], ["💳 ↩", payment("unpaid")], ["💳︎ ні", payment("unpaid")],
    ["💸 ↩️", payment("unrefund")], ["💸↩", payment("unrefund")], ["💸️ ні", payment("unrefund")],
    ["💸 200", payment("refund", 200)], ["💸200 грн", payment("refund", 200)],
    ["💸 1 500₴", payment("refund", 1500)], ["💸 1 500 000 гривень", payment("refund", 1500000)],
    ["💸 ３ гривні", payment("refund", 3)], ["💸 1️⃣ гривня", payment("refund", 1)],
  ];
  for (const [text, expected] of cases) assert.deepEqual(parseComment(text), expected, text);
  for (const amount of ["200", "2️⃣0️⃣0️⃣", "0", "200 грн", "ні 200", "↩️ 200"]) {
    assert.deepEqual(parseComment("💳 " + amount), payment("invalid-paid"), amount);
  }
  for (const amount of [
    "0", "0.5 грн", "200.50", "-200", "200.", "200?", "200 грн.", "200 грн + 100 грн",
    "1 50", "1  500", "1,000", "200 грн/300 грн", "9007199254740992", "↩ 100",
  ]) assert.deepEqual(parseComment("💸 " + amount), payment("invalid-refund"), amount);
});

test("free notes about payments and refunds are silent regardless of amounts or wording", () => {
  for (const text of [
    "Оплачено 💳", "💳 на рахунок 27.12", "💳 не оплачено", "💳 Ніна оплатила", "💳 немає оплати",
    "💳 ще не оплачено", "💳 не оплачено доставку", "💳 Немирів, на рахунок", "💳 не той рахунок",
    "💸 розбита колба", "💸 200 грн. за колбу", "💸 200 гривень за 2 колби", "💸 200 грн і ще 100",
    "💸 не оплачена доставка", "💸 не оплачено", "💸 не 200", "💸 2 колби", "💸 повернув 200 грн",
    "💸 ні, не підійшов розмір", "💸 не було в наявності", "💸 немає повернення", "💸 гроші не повернули",
    "💸 200 грн не повернули", "💸 200 грн, 50 коп.", "💸 200 грн за колбу і 100 грн за доставку",
    "💳↩️ потім", "💸 ні\nбудь ласка", "💸 200\n💳",
  ]) assert.equal(parseComment(text), null, text);
});

test("delivery loss accepts one whole amount or an explicit reversal", () => {
  const loss = (action, amount = null) => ({ type: "payment", action, amount });
  for (const text of ["↩️ 180", "↩️180 грн", "↩ 180", "↩︎ 180", "↩️ 1️⃣8️⃣0️⃣"]) {
    assert.deepEqual(parseComment(text), loss("loss", 180), text);
  }
  assert.deepEqual(parseComment("↩️ 1 500 ₴"), loss("loss", 1500));
  assert.deepEqual(parseComment("↩️ 10 000 гривень"), loss("loss", 10000));
  assert.deepEqual(parseComment("↩1"), loss("loss", 1));
  for (const text of ["↩️↩️", "↩︎ ↩", "↩ ↩︎", "↩️ ні", "↩️ Ні"]) {
    assert.deepEqual(parseComment(text), loss("unloss"), text);
  }
  for (const text of ["↩️", "↩️ 180.", "↩️ 180.50", "↩️ 0", "↩️ 180 грн + 70", "↩️ ні 180",
    "↩️ -180", "↩️ 99999999999999999999"]) {
    assert.deepEqual(parseComment(text), loss("invalid-loss"), text);
  }
});

test("delivery loss notes cannot overwrite or clear an amount", () => {
  for (const text of [
    "↩️ 180 грн не забрав посилку", "↩️ 180 гривень, відмова на відділенні", "↩️ Ні, забрав", "↩️ не забрав",
    "↩️ 180 не забрав", "↩️ 180 грн за 2 посилки", "↩️ 2 посилки", "↩️ ніж 180", "не забрав ↩️ 180",
    "↪️ 180", "↩️ 180 грн ще не витратили", "↩️ 180 💳", "↩️↩️ потім", "↩️ 180\n💸",
  ]) assert.equal(parseComment(text), null, text);
});

test("delivery loss rejects sensitive operands without storing their digits", () => {
  for (const value of ["20451623784535", "0501234567", "+38 (050) 123-45-67", "000000000000123",
    "0000000001", "0a123456789b", "00ab54eefbeeeefe", "20.4516.2378.4535", "380501234567 грн ще не сплачено"]) {
    const parsed = classifyComment("↩️ " + value);
    assert.equal(parsed.masked, true, value);
    assert.ok(!parsed.command || parsed.command.action === "invalid-loss");
    assert.doesNotMatch(JSON.stringify(parsed), /\d{3}/);
  }
});

test("refund choices use the complete unsigned identifier, including leading zeroes", () => {
  const { PAYMENT_REPLIES } = require("../src/order-telegram/texts.js");
  for (const [token, digits] of [["0000000000000000", "00000000000000000000"],
    ["000000000000000a", "00000000000000000010"], ["ffffffffffffffff", "18446744073709551615"]]) {
    const prompt = PAYMENT_REPLIES.chooseRefund({ token, amountKop: 18000, dueKop: 42000 });
    const commands = prompt.split("\n").filter((line) => line.startsWith("💸"));
    assert.deepEqual(commands, ["💸🛒 " + digits, "💸💳 " + digits]);
    for (const [i, refundKind] of ["goods", "advance"].entries()) {
      for (const text of [commands[i], "💸 " + refundKind + " #" + token]) {
        assert.deepEqual(classifyComment(text), { masked: true, command: {
          type: "payment", action: "refund", amount: null, refundKind, token,
        } });
      }
    }
  }
});

test("malformed refund choices never fall through to a full refund, amount or item", () => {
  for (const text of ["💸🛒", "💸💳", "💸🛒 0000000000000000001", "💸💳 000000000000000000001",
    "💸🛒 18446744073709551616", "💸💳 450", "💸 goods #ffffaaaa0000000", "💸 advance #ABCDABCDABCDABCD",
    "💸 other #abcdabcdabcdabcd", "💸💳00000000000000000001"]) {
    const { command } = classifyComment(text);
    assert.ok(!command || command.action === "invalid-refund", text);
  }
  for (const text of ["💸🛒 00000000000000000001 note", "💸 goods #aa112233445566ff later",
    "💸 advance #0123456789abcdef\n💳", "💸 other #aa112233445566ff", "💸🛒 0000-0000-0000-0000-001",
    "💸 advance #ABCDEF0123456789", "💸 abcdefabcdefabcd", "💸💳 18446744073709551616"]) {
    const { command, masked } = classifyComment(text);
    assert.equal(masked, true, text);
    assert.ok(!command || command.action === "invalid-refund", text);
    if (/note|later|\n/.test(text)) assert.equal(command, null);
  }
});

test("an older inbox cannot turn an arrow or refund choice note into a payment", () => {
  const { eventCommand } = require("../src/order-telegram/commands.js");
  for (const syntax of [undefined, 2]) {
    for (const text of ["↩️ 180", "↩️↩️", "💸🛒 00000000000000000010", "💸💳 00000000000000000010"]) {
      assert.equal(eventCommand({ syntax, described: { text }, extended: text.includes("↩") }), null);
    }
  }
  assert.equal(eventCommand({ syntax: 2, described: { text: "💳↩️" }, extended: true }).action, "unpaid");
});
