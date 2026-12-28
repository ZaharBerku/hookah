import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { patchPostTexts } from "../../admin/src/order-telegram/post-body.js";
import {
  matchesDisplay,
  readPostDisplay
} from "../../admin/src/order-telegram/post-display.js";
import { load, src } from "./helpers/load-ts.mjs";

const { buildOrderMessages, buildOrderPosts, calculateOrderAmounts } = load(
  resolve(src, "lib/orderMessage.ts")
);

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
      assert.equal(snapshot.version, 1);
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
    items[0].name = "Changed after render";
    assert.equal(lines[0].name, input.items[0].name);
    assert.ok(Object.isFrozen(lines[0]));
  });
}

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
  const { input } = cases[0];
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
  const { input } = cases[0];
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
