import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { orderAmounts } from "../../admin/src/api/order/utils/order-amounts.js";
import { patchPostTexts } from "../../admin/src/order-telegram/post-body.js";
import {
  matchesDisplay,
  readPostDisplay
} from "../../admin/src/order-telegram/post-display.js";
import { load, src } from "./helpers/load-ts.mjs";

const { buildOrderMessages, buildOrderPosts, calculateOrderAmounts } = load(
  resolve(src, "lib/orderMessage.ts")
);
const { buildOrderReceipt } = load(resolve(src, "lib/orderReceipt.ts"));

const cases = JSON.parse(
  readFileSync(
    new URL(
      "../../admin/tests/fixtures/order-telegram/order-posts.json",
      import.meta.url
    ),
    "utf8"
  )
);

for (const { name, input, messages } of cases) {
  test(`storefront order text matches the admin fixture: ${name}`, () => {
    assert.deepEqual(buildOrderMessages(input), messages);
  });
}

for (const { name, input, messages } of cases) {
  test(`display snapshot survives translated labels and edits: ${name}`, () => {
    const costMode = Boolean(input.items[0].promoPricing);
    const items = input.items.map((item, index) => ({
      ...item,
      compositeId: `sku-${index}`,
      id: 100 + index,
      odId: 200 + index
    }));
    const rendered = buildOrderPosts({ ...input, items });
    assert.deepEqual(
      rendered.map(({ text }) => text),
      messages
    );
    const posts = rendered.map(({ text, snapshot }, index) => ({
      messageId: 400 + index,
      text: text
        .replaceAll("<b>Назва:", "<b>Товар:")
        .replaceAll("<b>Кількість:", "<b>Count:")
        .replaceAll("Промокод:", "Code:")
        .replaceAll("Загальна сума", "Total"),
      snapshot
    }));
    const lines = posts.flatMap(({ snapshot }, index) => {
      assert.equal(snapshot.version, costMode ? 2 : 1);
      assert.equal(snapshot.part, index + 1);
      assert.equal(snapshot.total, messages.length);
      assert.doesNotMatch(
        JSON.stringify(snapshot),
        /Test Buyer|380000000000|admin.example.test/
      );
      return snapshot.lines;
    });
    assert.deepEqual(
      lines.map(({ titleLine, ...line }) => line),
      items.map((item, index) => ({ ...item, position: index + 1 }))
    );
    const display = readPostDisplay(JSON.parse(JSON.stringify(posts)));
    const bases = posts.map(({ text }) => text);
    assert.ok(display);
    assert.equal(matchesDisplay(display, items), true);
    assert.equal(matchesDisplay(display, [...items].reverse()), false);
    if (name === "special-names") {
      assert.equal(
        readPostDisplay(
          posts.map((post) => ({
            ...post,
            text: post.text.replace("Кількість: 5", "Changed product")
          }))
        ),
        null
      );
    }
    const view = {
      changed: true,
      positions: items.map((item, i) => ({
        ...item,
        position: i + 1,
        originalQuantity: item.quantity,
        quantity: i === 0 ? 0 : item.quantity,
        removed: { client_refused: i === 0 ? item.quantity : 0 }
      })),
      totals: calculateOrderAmounts(items.slice(1)),
      originalTotals: calculateOrderAmounts(items)
    };
    const edited = patchPostTexts(bases, view, { display });
    assert.equal(edited.length, messages.length);
    assert.match(edited[0], /1️⃣ <s><b>Товар:<\/b> .*<\/s>/);
    if (costMode) {
      assert.match(edited[0], /Пакування:<\/b> 0 грн \(було 20\)/);
      assert.match(edited[0], /До сплати:<\/b> 140 грн \(було 406\.90\)/);
    } else
      assert.ok(
        edited
          .at(-1)
          .includes(
            `Total:</b> ${view.totals.amount} грн (було ${view.originalTotals.amount})`
          )
      );
    assert.ok(edited.every((text) => text.length <= 4096));
    assert.doesNotMatch(edited.join(""), /<b>Назва:|Tom & "|Jerry" <b>/);
    const restored = {
      ...view,
      totals: view.originalTotals,
      positions: view.positions.map((p) => ({
        ...p,
        quantity: p.originalQuantity,
        removed: {}
      }))
    };
    assert.deepEqual(patchPostTexts(bases, restored, { display }), bases);
    if (costMode) {
      assert.ok(Object.isFrozen(lines[0].promoPricing));
      assert.notEqual(lines[0].promoPricing, items[0].promoPricing);
    }
    items[0].name = "Changed after render";
    assert.equal(lines[0].name, input.items[0].name);
    assert.ok(Object.isFrozen(lines[0]));
  });
}

const mixed = cases.find(({ name }) => name === "cost-and-packing").input;

test("cost and ordinary sale receipts agree with the CMS and charge each order once", () => {
  const [cost, fallback, regular] = mixed.items;
  const ordinary = { ...cost, promoPricing: undefined };
  for (const [items, amount, net, packing] of [
    [[cost], 266.9, 266.9, 20],
    [
      [cost, { ...cost, compositeId: "second", quantity: 1 }],
      390.35,
      390.35,
      20
    ],
    [[cost, fallback, regular], 416.9, 406.9, 20],
    [[fallback, regular], 150, 140],
    [
      [{ ...cost, promoPricing: { status: "cost", packingKop: 0 } }],
      246.9,
      246.9
    ],
    [[ordinary], 246, 246],
    [[{ ...ordinary, quantity: 3 }], 370, 370],
    [[{ ...ordinary, price: 399, discount: 12 }], 798, 702],
    [[{ ...fallback, price: 123.45, discount: 0, quantity: 2 }], 246, 246]
  ]) {
    const expected = { amount, amountWithDiscount: net };
    assert.deepEqual(orderAmounts(items), expected);
    assert.deepEqual(calculateOrderAmounts(items), expected);
    const posts = buildOrderPosts({ ...mixed, items }).map((post, i) => ({
      ...post,
      messageId: i + 1
    }));
    const display = readPostDisplay(posts);
    assert.deepEqual(display?.totals, [amount, net]);
    assert.ok(matchesDisplay(display, items));
    const receipt = buildOrderReceipt("12", JSON.stringify(items));
    assert.equal(receipt.value, net);
    assert.equal(receipt.packing, packing);
    assert.equal(receipt.items.length, items.length);
    assert.doesNotMatch(
      JSON.stringify(receipt),
      /promoPricing|status|packingKop/
    );
  }
});

test("malformed cost metadata cannot fall back to an ordinary receipt or post", () => {
  const [cost, fallback] = mixed.items;
  for (const items of [
    [cost, { ...fallback, promoPricing: undefined }],
    [{ ...cost, discount: 10 }],
    [{ ...cost, price: 123.456 }],
    [{ ...cost, promoPricing: { status: "cost", packingKop: "2000" } }],
    [{ ...cost, promoPricing: { status: "regular", packingKop: 2000 } }],
    [cost, { ...cost, promoPricing: { status: "cost", packingKop: 3000 } }]
  ]) {
    assert.equal(buildOrderReceipt("12", items), null);
    assert.throws(() => buildOrderPosts({ ...mixed, items }), /invalid/i);
  }
});

test("a multipart cost order keeps its fee in the summary even when that part has no products", () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    ...mixed.items[0],
    compositeId: "sku-" + index,
    name: "&".repeat(255)
  }));
  const parts = buildOrderPosts({
    ...mixed,
    firstName: "&".repeat(100),
    city: "&".repeat(200),
    warehouse: "&".repeat(300),
    promocode: "&".repeat(100),
    adminUrl: "https://admin.example.test/" + "x".repeat(500),
    items
  }).map((part, i) => ({ ...part, messageId: i + 1 }));
  assert.ok(parts.length > 10);
  assert.ok(parts.every(({ snapshot }) => snapshot.version === 2));
  assert.equal(parts.at(-1).snapshot.lines.length, 0);
  assert.equal(parts.at(-1).snapshot.summary.packingKop, 2000);
  assert.deepEqual(readPostDisplay(parts)?.totals, [4958, 4958]);
  assert.equal(
    parts.filter(({ text }) => text.includes("Пакування:")).length,
    1
  );
  const broken = structuredClone(parts);
  broken[0].snapshot.version = 1;
  assert.equal(readPostDisplay(broken), null);
});

test("display snapshot fits maximal escaped orders with separate first and summary parts", () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    compositeId: `p-${index}`,
    name: "&".repeat(255),
    quantity: 20,
    price: 999999,
    discount: 99
  }));
  const parts = buildOrderPosts({
    orderId: "1",
    items,
    firstName: "&".repeat(100),
    lastName: "&".repeat(100),
    phone: "+380000000000",
    city: "&".repeat(200),
    warehouse: "&".repeat(300),
    promocode: "&".repeat(255)
  }).map((part, i) => ({ ...part, messageId: i + 1 }));
  assert.ok(parts.length > 10);
  assert.equal(parts[0].snapshot.lines.length, 0);
  assert.equal(parts.at(-1).snapshot.lines.length, 0);
  assert.ok(parts.every(({ text }) => text.length <= 4096));
  assert.equal(readPostDisplay(parts)?.lines.length, 20);
});

test("display snapshot cannot mix unidentified lines into an identified order or exceed storage bounds", () => {
  const { input } = cases.find(({ name }) => name === "three-items");
  const first = { ...input.items[0], compositeId: "known" };
  for (const items of [
    [first, input.items[1]],
    [{ ...first, compositeId: "x".repeat(201) }],
    [{ ...first, name: "x".repeat(4097) }],
    Array.from({ length: 21 }, (_, i) => ({ ...first, id: i + 1 }))
  ]) {
    assert.throws(() => buildOrderPosts({ ...input, items }), /invalid/i);
  }
});

test("an order without product ids is held to the same limits", () => {
  const { input } = cases.find(({ name }) => name === "three-items");
  const line = { name: "Old bowl", price: 0, discount: 0, quantity: 20 };
  const render = (items) => buildOrderPosts({ ...input, items });
  const posts = render(Array.from({ length: 20 }, () => line));
  assert.ok(posts.every((post) => post.snapshot === undefined));
  assert.match(posts.at(-1).text, /2️⃣0️⃣ <b>Назва:<\/b> Old bowl/);
  for (const items of [
    [{ ...line, quantity: 21 }],
    [line, { ...line, quantity: 21 }],
    Array.from({ length: 21 }, () => line)
  ]) {
    assert.throws(() => render(items), /invalid/i);
  }
});
