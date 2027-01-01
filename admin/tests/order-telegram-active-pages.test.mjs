import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { CONFIRMED, SHIPPED } from "./order-fixtures.mjs";

const require = createRequire(import.meta.url);
const { PROBLEM_PRIORITY } = require("../src/order-tracking/progress");
const { buildActivePages } = require("../src/order-telegram/active-pages");
const channel = -1001234567890;
const render = (orders) => {
  const pages = buildActivePages(channel, orders);
  const ids = pages.map((_, i) => 500 + i);
  return pages.map((page) => page(ids));
};
const order = (id, problem = null) => ({
  id, orderStatus: CONFIRMED, messageId: 7000 + id,
  total: 2, registered: 2, accepted: 2, delivered: 1, problem,
});

test("empty and full pages include every number once and link to the original channel posts", () => {
  assert.match(render([])[0], /Активні замовлення.*0/);
  const orders = Array.from({ length: 26 }, (_, i) => order(i + 1));
  const full = render(orders.slice(0, 25));
  assert.equal(full.length, 1);
  assert.equal(full[0].match(/№/g).length, 25);
  const [first, second] = render(orders);
  assert.match(first, /Активні замовлення.*26/);
  assert.match(first, /href="https:\/\/t.me\/c\/1234567890\/501"/);
  assert.match(second, /href="https:\/\/t.me\/c\/1234567890\/500"/);
  assert.match(second, /href="https:\/\/t.me\/c\/1234567890\/7026">№26<\/a>/);
  assert.equal(first.match(/№/g).length, 25);
  assert.equal(second.match(/№/g).length, 1);
});

test("only safe fields appear, with actionable problems first and no arrival claim from acceptance", () => {
  const [text] = render([
    { ...order(1), messageId: null, orderStatus: null, total: 0 },
    { ...order(2), orderStatus: SHIPPED, delivered: 0, name: "Private", ttn: "20450000000001" },
    ...PROBLEM_PRIORITY.toReversed().map((problem, i) => order(i + 3, problem)),
  ]);
  const lines = text.split("\n").filter((line) => line.includes("№"));
  assert.equal(lines.length, PROBLEM_PRIORITY.length + 2);
  const labels = {
    refused: /Відмова/, return: /Повернення/, redirected: /Переадрес/, deleted: /видалено/,
    old: /Стара/, mismatch: /не збігаються/, linked: /Уточнити статус у НП/, slots: /ТТН/,
    verify: /Перевірити одержувача.*📦🔍/u, manual: /Пауза.*📦▶️/u, unknown: /Невідомий/,
    stale: /Застарілі/, retry: /Повтор/, transition: /Не вдалося змінити статус/,
  };
  for (const [index, code] of PROBLEM_PRIORITY.entries()) {
    assert.ok(lines[index].includes("№" + (PROBLEM_PRIORITY.length + 2 - index) + "</a>"));
    assert.match(lines[index], labels[code]);
    assert.match(lines[index], /видано 1\/2/i);
  }
  assert.match(lines.at(-2), /№1 .*без ТТН/i);
  assert.doesNotMatch(lines.at(-2), /href/);
  assert.match(lines.at(-1), /Відправлено.*видано 0\/2/i);
  assert.doesNotMatch(text, /undefined|Private|20450000000001|прибул|відділен|отримано/i);
});

test("even hundreds of pages fit Telegram and every page remains reachable in both directions", () => {
  const orders = Array.from({ length: 5001 }, (_, i) => ({
    ...order(1000000000 + i, "mismatch"), messageId: 2147483647,
    total: 99, registered: 99, delivered: 98,
  }));
  const pages = render(orders);
  assert.ok(pages.length > 200);
  assert.equal(new Set(pages.join("\n").match(/№\d+/g)).size, 5001);
  for (const [i, text] of pages.entries()) {
    assert.ok(text.length <= 4096);
    assert.ok(text.match(/№/g).length <= 25);
    assert.ok(text.match(/<a /g).length <= 32);
    if (i > 0) assert.ok(text.includes('/' + (499 + i) + '">'));
    if (i < pages.length - 1) assert.ok(text.includes('/' + (501 + i) + '">'));
  }
});

test("a pending address and missing replacement stay visible beside a more urgent problem", () => {
  const [text] = render([{
    ...order(1, "refused"), total: 4, registered: 3, address: [2], replacement: [3],
    ttn: "20450000000001", token: "private",
  }]);
  assert.match(text, /Відмова.*адресу.*2.*Потрібна нова ТТН.*3.*3\/4/);
  assert.doesNotMatch(text, /private|20450000000001/);
});

test("the registered count stays with the missing waybill while another parcel awaits a carrier check", () => {
  const [text] = render([{ ...order(1, "slots"), total: 3, registered: 2, checking: [3] }]);
  assert.match(text, /Бракує ТТН 2\/3 · Чекаємо на перевірку НП · посилка 3$/);
});

test("an unexplained delivery mismatch stays distinct from identity and address checks", () => {
  const [text] = render([
    { ...order(1, "mismatch"), checking: [1], mismatchSlots: [2] },
    { ...order(2, "refused"), total: 4, identity: true, address: [2], mismatchSlots: [3] },
  ]);
  const [, urgent, checking] = text.split("\n");
  assert.match(urgent, /Відмова.*Дані одержувача не збігаються.*Розбіжність.*посилка 3.*Звірити адресу.*посилка 2/);
  assert.match(checking, /Розбіжність.*посилка 2.*Чекаємо на перевірку НП.*посилка 1/);
  assert.doesNotMatch(checking, /Дані одержувача/);
});
