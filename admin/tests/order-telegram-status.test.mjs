import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { HEADER_MAX, formatHeader, replaceHeader } = require("../src/order-telegram/status.js");

test("formatHeader renders the status, author and Kyiv time", () => {
  assert.equal(formatHeader({ status: "В обробці" }), "🔄 В обробці");
  assert.equal(
    formatHeader({ status: "Підтверджено", by: "Назар", at: new Date("2026-12-14T13:30:00Z") }),
    "👌 Підтверджено · Назар · 14.12 15:30"
  );
  assert.equal(
    formatHeader({ status: "Відправлено", by: "Назар", at: new Date("2026-12-14T13:30:00Z") }),
    "📦 Відправлено · Назар · 14.12 15:30"
  );
  assert.equal(
    formatHeader({ status: "Виконано", by: "Назар", at: new Date("2026-07-01T21:30:00Z") }),
    "✅ Виконано · Назар · 02.07 00:30"
  );
});

test("formatHeader escapes HTML in the author name", () => {
  const header = formatHeader({ status: "Виконано", by: "A&B <i>", at: new Date("2026-12-14T13:30:00Z") });
  assert.equal(header, "✅ Виконано · A&amp;B &lt;i&gt; · 14.12 15:30");
});

test("a completed COD header asks for verification without declaring extra debt", () => {
  const payment = { paidKop: 5105, collectibleKop: 135095, awaitingPaymentVerification: true };
  const header = formatHeader({ status: "Виконано", payment });
  assert.match(header, /51\.05 грн.*звір.*оплат/iu);
  assert.doesNotMatch(header, /доплата/iu);
});

test("formatHeader keeps a long name within HEADER_MAX", () => {
  for (const name of ["x".repeat(200), "<".repeat(200)]) {
    const header = formatHeader({ status: "Відправлено", by: name, at: new Date() });
    assert.ok(header.length <= HEADER_MAX);
  }
});

test("replaceHeader swaps only the first line", () => {
  assert.equal(
    replaceHeader("🔄 В обробці\n<b>№ 5</b>\nтекст", "✅ Виконано"),
    "✅ Виконано\n<b>№ 5</b>\nтекст"
  );
  assert.equal(replaceHeader("🔄 В обробці", "✅ Виконано"), "✅ Виконано");
});

test("formatHeader puts the cancel reason right after the status", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  assert.equal(
    formatHeader({ status: "Скасовано", by: "Назар", at, reason: "client_refused" }),
    "❌ Скасовано · клієнт відмовився · Назар · 15.12 10:20"
  );
  assert.equal(
    formatHeader({ status: "Скасовано", by: "Назар", at, reason: "supplier_out" }),
    "❌ Скасовано · немає у постачальника · Назар · 15.12 10:20"
  );
  assert.equal(
    formatHeader({ status: "Скасовано", reason: "client_refused" }),
    "❌ Скасовано · клієнт відмовився"
  );
  assert.equal(
    formatHeader({ status: "Скасовано", at, reason: "supplier_out" }),
    "❌ Скасовано · немає у постачальника · 15.12 10:20"
  );
});

test("formatHeader without a reason keeps the cancelled header as before", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  for (const reason of [null, undefined]) {
    assert.equal(
      formatHeader({ status: "Скасовано", by: "Назар", at, reason }),
      "❌ Скасовано · Назар · 15.12 10:20"
    );
  }
});

test("formatHeader ignores the reason for other statuses", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  assert.equal(
    formatHeader({ status: "Виконано", by: "Назар", at, reason: "client_refused" }),
    "✅ Виконано · Назар · 15.12 10:20"
  );
});

test("formatHeader shortens a long author, not the reason, within HEADER_MAX", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  const name = "Н".repeat(60);
  for (const [reason, label] of [
    ["client_refused", "клієнт відмовився"],
    ["supplier_out", "немає у постачальника"],
  ]) {
    for (const by of [name, "&".repeat(60), "x".repeat(200)]) {
      const header = formatHeader({ status: "Скасовано", by, at, reason });
      assert.ok(header.length <= HEADER_MAX, `${header.length}: ${header}`);
      assert.ok(header.startsWith(`❌ Скасовано · ${label} · `), header);
      assert.ok(header.endsWith(" · 15.12 10:20"), header);
    }
  }
});

test("formatHeader keeps a proposal decision visible alongside payment and cancellation", () => {
  const input = {
    status: "Скасовано", reason: "supplier_out", by: "&".repeat(300), at: new Date("2026-12-15T08:20:00Z"),
    payment: { paid: true, refund: "partial", refundAmount: 999999999.99 },
  };
  const header = formatHeader({ ...input, proposalState: "superseded" });
  assert.match(header, /немає у постачальника.*оплачено.*999999999.99 грн.*Пропозиція застаріла/);
  assert.ok(header.length <= HEADER_MAX, header);
  assert.doesNotMatch(header, / ·  · /);
  assert.equal(formatHeader({ ...input, proposalState: "<ignored>" }), formatHeader(input));
});

test("formatHeader shows the payment marks between the status and its author", () => {
  const at = new Date("2026-12-14T13:30:00Z");
  const header = (payment, extra = {}) => formatHeader({ status: "Підтверджено", by: "Олег", at, payment, ...extra });
  assert.equal(header({ paid: true }), "👌 Підтверджено · 💳 оплачено · Олег · 14.12 15:30");
  assert.equal(header({ paid: true, refund: "full" }), "👌 Підтверджено · 💸 гроші повернуто · Олег · 14.12 15:30");
  assert.equal(
    header({ paid: true, refund: "partial", refundAmount: 200 }),
    "👌 Підтверджено · 💳 оплачено · 💸 повернено 200 грн · Олег · 14.12 15:30"
  );
  assert.equal(
    header({ refund: "full" }, { status: "Скасовано", reason: "client_refused" }),
    "❌ Скасовано · клієнт відмовився · 💸 гроші повернуто · Олег · 14.12 15:30"
  );
  assert.equal(header({ paid: false, refund: null, refundAmount: null }), "👌 Підтверджено · Олег · 14.12 15:30");
});

test("an exact refund and an outstanding balance leave room for a shortage status", () => {
  const header = formatHeader({
    status: "Підтверджено", proposalState: "acceptedShortage",
    payment: { paidKop: 110000000001, refundedKop: 2000000001, refundDueKop: 98000000001 },
    by: "A".repeat(100), at: new Date(),
  });
  assert.ok(header.length <= HEADER_MAX);
  assert.match(header, /бракує товару/);
  assert.match(header, /980000000\.01/);
});

test("a delivery loss keeps the no-call, shortage and settlement instructions within the escaped limit", () => {
  for (const [details, label] of [
    [{ collectibleKop: null }, /суму не погоджено/],
    [{ needsCheck: true }, /перевір комплектацію/],
    [{ awaitingPaymentVerification: true }, /звір оплату/],
    [{ refundDueKop: 98000000001 }, /повернути 980000000\.01 грн/],
    [{ refundDueKop: Number.MAX_SAFE_INTEGER }, /повернути 90071992547409\.91 грн/],
  ]) {
    const header = formatHeader({
      status: "Підтверджено", noCall: true, proposalState: "changeRequestedShortage",
      payment: { paidKop: 110000000001, refundedKop: 2000000001, deliveryLoss: 10000, ...details },
      by: "<&>".repeat(100), at: new Date(),
    });
    assert.ok(header.length <= HEADER_MAX, header);
    assert.match(header, /без дзвінка.*↩️.*10000.*бракує товару/);
    assert.match(header, label);
    assert.doesNotMatch(header, /[<>&]/);
  }
});

test("formatHeader shows the delivery loss after the payment marks", () => {
  const at = new Date("2026-12-14T13:30:00Z");
  const loss = "\u21A9\uFE0F доставка назад 180 грн";
  const header = (payment, extra = {}) => formatHeader({ status: "Скасовано", by: "Олег", at, payment, ...extra });
  assert.equal(header({ deliveryLoss: 180 }), `❌ Скасовано · ${loss} · Олег · 14.12 15:30`);
  assert.equal(
    header({ paid: true, refund: "full", deliveryLoss: 180 }, { reason: "client_refused" }),
    `❌ Скасовано · клієнт відмовився · 💸 гроші повернуто · ${loss} · Олег · 14.12 15:30`
  );
  assert.equal(
    header({ paid: true, deliveryLoss: 180 }, { status: "Відправлено" }),
    `📦 Відправлено · 💳 оплачено · ${loss} · Олег · 14.12 15:30`
  );
  assert.equal(formatHeader({ status: "Скасовано", payment: { deliveryLoss: 180 } }), `❌ Скасовано · ${loss}`);
  for (const deliveryLoss of [null, undefined, 0]) {
    assert.equal(header({ deliveryLoss }), "❌ Скасовано · Олег · 14.12 15:30");
  }
});

test("formatHeader drops the author when the labels leave no room for a name", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  const payment = { paid: true, refund: "partial", refundAmount: 99999, deliveryLoss: 10000 };
  const labels = "❌ Скасовано · немає у постачальника · 💳 оплачено · 💸 повернено 99999 грн · \u21A9\uFE0F доставка назад 10000 грн";
  const header = formatHeader({ status: "Скасовано", by: "Олег", at, reason: "supplier_out", payment });
  assert.equal(header, `${labels} · 15.12 10:20`);
  const cut = formatHeader({ status: "Скасовано", by: "x".repeat(50), reason: "supplier_out", payment });
  assert.equal(cut, `${labels} · ${"x".repeat(HEADER_MAX - labels.length - 3)}`);
  const roomy = formatHeader({ status: "Скасовано", by: "Олег", at, reason: "supplier_out", payment: { deliveryLoss: 10000 } });
  assert.ok(roomy.length <= HEADER_MAX && roomy.includes(" · Олег · "), roomy);
});

test("formatHeader leaves the time out when huge amounts fill the line", () => {
  const at = new Date("2026-12-15T08:20:00Z");
  const header = (refundAmount, extra = {}) => formatHeader({
    status: "Скасовано", reason: "supplier_out", ...extra,
    payment: { paid: true, refund: "partial", refundAmount, deliveryLoss: 10000 },
  });
  const fitting = header(9999999, { by: "Олег", at });
  assert.equal(fitting, `${header(9999999)} · 15.12 10:20`);
  assert.equal(fitting.length, HEADER_MAX);
  for (const refundAmount of [10000000, 123456789012, Number.MAX_SAFE_INTEGER]) {
    const labels = header(refundAmount);
    assert.ok(labels.length <= HEADER_MAX, labels);
    assert.equal(header(refundAmount, { at }), labels);
    assert.equal(header(refundAmount, { by: "Олег", at }), labels);
  }
});
