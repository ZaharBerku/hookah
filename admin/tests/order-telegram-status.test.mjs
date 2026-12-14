import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { HEADER_MAX, formatHeader, parseStatusComment, replaceHeader } = require("../src/order-telegram/status.js");

test("parseStatusComment maps a leading status emoji to a status", () => {
  assert.equal(parseStatusComment("✅ ТТН 123"), "Виконано");
  assert.equal(parseStatusComment("  📦️ відправив"), "Відправлено");
  assert.equal(parseStatusComment("❌"), "Скасовано");
  assert.equal(parseStatusComment("🔄 повернули"), "В обробці");
});

test("parseStatusComment ignores other comments", () => {
  assert.equal(parseStatusComment("клієнт сказав ✅"), null);
  assert.equal(parseStatusComment("👍 ок"), null);
  assert.equal(parseStatusComment(null), null);
  assert.equal(parseStatusComment(undefined), null);
  assert.equal(parseStatusComment(""), null);
});

test("formatHeader renders the status, author and Kyiv time", () => {
  assert.equal(formatHeader({ status: "В обробці" }), "🔄 В обробці");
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
