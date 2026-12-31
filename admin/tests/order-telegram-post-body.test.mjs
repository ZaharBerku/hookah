import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { patchPostTexts, postMatchesItems, readTextDisplay } = require("../src/order-telegram/post-body");
const { matchesDisplay } = require("../src/order-telegram/post-display");
const { readOrderDisplay } = require("../src/order-telegram/post-reads");

const fixtures = Object.fromEntries(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/order-telegram/order-posts.json", import.meta.url),
      "utf8",
    ),
  ).map((entry) => [entry.name, entry]),
);

const NONE = { client_refused: 0, supplier_out: 0 };

const costCopy = () => {
  const { messages, input } = fixtures["cost-and-packing"];
  const lines = input.items.map((item, i) => ({
    ...structuredClone(item), id: null, odId: null, position: i + 1, titleLine: 11 + i * 5,
  }));
  const summary = { startLine: 27, totalsLine: 29, packingKop: 2000 };
  return [{ messageId: 1, text: messages[0], snapshot: { version: 2, part: 1, total: 1, lines, summary } }];
};

test("cost snapshots verify the displayed fee, line amount, both totals and each item's terms", () => {
  const { input, messages } = fixtures["cost-and-packing"];
  const display = readOrderDisplay(costCopy());
  assert.deepEqual(display?.totals, [416.9, 406.9]);
  assert.equal(matchesDisplay(display, input.items), true);
  const changed = structuredClone(input.items);
  changed[0].promoPricing.packingKop = 0;
  assert.equal(matchesDisplay(display, changed), false);
  assert.equal(readTextDisplay(messages), null);
  assert.equal(postMatchesItems(messages, input.items), false);
  for (const damage of [
    (post) => { post.snapshot.version = 1; },
    (post) => { post.snapshot.version = 3; },
    (post) => { delete post.snapshot.lines[1].promoPricing; },
    (post) => { post.snapshot.lines[0].promoPricing.extra = true; },
    (post) => { post.snapshot.lines[0].promoPricing.packingKop = 0; },
    (post) => { post.snapshot.lines[1].promoPricing.status = "other"; },
    (post) => { post.snapshot.lines[1].promoPricing.packingKop = 2000; },
    (post) => { post.snapshot.lines[2].promoPricing.packingKop = -1; },
    (post) => { post.snapshot.summary.packingKop = 1000; },
    (post) => { post.snapshot.summary.extra = true; },
    (post) => { post.text = post.text.replace("20 грн", "22 грн"); },
    (post) => { post.text = post.text.replace("246.90", "246.91"); },
    (post) => { post.text = post.text.replace("416.90", "416.91"); },
    (post) => { post.text = post.text.replace("406.90", "406.89"); },
    (post) => { post.text = post.text.replace("406.90", "406.900"); },
    (post) => { post.text = post.text.replace("406.90", "406.90.90"); },
  ]) {
    const posts = costCopy();
    damage(posts[0]);
    assert.equal(readOrderDisplay(posts), null, String(damage));
  }
});

test("cost edits replace complete decimal values and move packing with overflowing totals", () => {
  const { input, messages } = fixtures["cost-and-packing"];
  const display = readOrderDisplay(costCopy());
  const view = {
    changed: true,
    positions: input.items.map((item, i) => ({
      ...item, position: i + 1, originalQuantity: item.quantity, quantity: 1, removed: NONE,
    })),
    totals: { amount: 293.45, amountWithDiscount: 283.45 },
    originalTotals: { amount: 416.9, amountWithDiscount: 406.9 },
  };
  const edited = patchPostTexts(messages, view, { display });
  assert.match(edited?.[0] ?? "", /Сума:<\/b> 123\.45 грн/);
  assert.match(edited[0], /До сплати:<\/b> 283\.45 грн \(було 406\.90\)/);
  assert.equal(patchPostTexts(messages, view), null);
  const parts = patchPostTexts(messages, view, {
    display, fits: (text, index) => index > 0 || !text.includes("До сплати:"),
  });
  assert.doesNotMatch(parts[0], /Пакування:|До сплати:/);
  assert.match(parts[1], /Пакування:<\/b> 20 грн/);
  assert.match(parts[1], /До сплати:<\/b> 283\.45 грн/);
  view.positions[0].promoPricing = { status: "cost", packingKop: 0 };
  assert.equal(patchPostTexts(messages, view, { display }), null);
});

const postedTotals = (name) => {
  const text = fixtures[name].messages.join("\n");
  const read = (label) =>
    Number(text.match(new RegExp(`${label}:</b> (\\d+) грн`))[1]);
  return {
    amount: read("Загальна сума"),
    amountWithDiscount: read("Загальна сума зі знижкою"),
  };
};

const viewFor = (name, changes = {}, totals = {}) => {
  const { input } = fixtures[name];
  const positions = input.items.map((item, index) => ({
    position: index + 1,
    name: item.name,
    price: item.price,
    discount: item.discount,
    originalQuantity: item.quantity,
    quantity: item.quantity,
    removed: NONE,
    ...changes[index + 1],
  }));
  const sum = (quantityOf, priceOf) =>
    positions.reduce(
      (total, p) => total + Math.floor(priceOf(p) * quantityOf(p)),
      0,
    );
  const gross = (p) => p.price;
  const net = (p) => p.price - (p.price * p.discount) / 100;
  return {
    changed: true,
    positions,
    totals: {
      amount: sum((p) => p.quantity, gross),
      amountWithDiscount: sum((p) => p.quantity, net),
      ...totals,
    },
    originalTotals: postedTotals(name),
  };
};

const CLIENT = "➖ клієнт відмовився";
const SUPPLIER = "🚫 немає у постачальника";

test("removing position 2 strikes it out and shows the new sums", () => {
  const { messages } = fixtures["three-items"];
  const view = viewFor("three-items", {
    2: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  const [text] = patchPostTexts(messages, view);
  const base = messages[0];
  const block2 = `2️⃣ <b>Назва:</b> Coal Beta
                 <b>Кількість:</b> 1
                 <b>Ціна:</b>  300грн
                 <b>Знижка:</b> 0%`;
  assert.ok(base.includes(block2));
  const expected = base
    .replace(
      block2,
      `2️⃣ <s><b>Назва:</b> Coal Beta</s>\n                 ${CLIENT}`,
    )
    .replace(
      "Загальна сума:</b> 3600 грн",
      "Загальна сума:</b> 3300 грн (було 3600)",
    )
    .replace(
      "зі знижкою:</b> 3390 грн",
      "зі знижкою:</b> 3090 грн (було 3390)",
    );
  assert.equal(view.originalTotals.amount, 3600);
  assert.equal(view.originalTotals.amountWithDiscount, 3390);
  assert.equal(text, expected);
});

test("both reasons are listed on a removed position, client first", () => {
  const view = viewFor("three-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 1 } },
  });
  const [text] = patchPostTexts(fixtures["three-items"].messages, view);
  assert.ok(
    text.includes(
      `1️⃣ <s><b>Назва:</b> Tobacco Alpha</s>\n                 ${CLIENT}\n                 ${SUPPLIER}\n`,
    ),
  );
  assert.ok(!text.includes("250грн") && !text.includes("450грн"));
});

test("a reduced position shows the new quantity and both reasons", () => {
  const view = viewFor("three-items", {
    3: { quantity: 1, removed: { client_refused: 1, supplier_out: 1 } },
  });
  const [text] = patchPostTexts(fixtures["three-items"].messages, view);
  assert.ok(
    text.includes(
      `<b>Кількість:</b> 1 (було 3, ${CLIENT}, ${SUPPLIER})\n                 <b>Ціна:</b>  800грн`,
    ),
  );
});

test("a reduced position with one reason lists only that reason", () => {
  const view = viewFor("three-items", {
    1: { quantity: 1, removed: { client_refused: 0, supplier_out: 1 } },
  });
  const [text] = patchPostTexts(fixtures["three-items"].messages, view);
  assert.ok(text.includes(`<b>Кількість:</b> 1 (було 2, ${SUPPLIER})\n`));
});

test("only the changed blocks of twelve items differ", () => {
  const { messages } = fixtures["twelve-items"];
  const view = viewFor("twelve-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
    11: { quantity: 1, removed: { client_refused: 0, supplier_out: 1 } },
    12: { quantity: 0, removed: { client_refused: 0, supplier_out: 2 } },
  });
  const [text] = patchPostTexts(messages, view);
  const blockOf = (source, number) => {
    const emoji = String(number)
      .split("")
      .map((d) => `${d}️⃣`)
      .join("");
    const start = source.indexOf(`${emoji} <`);
    return source.slice(start, source.indexOf("-------", start));
  };
  for (let n = 2; n <= 10; n += 1) {
    assert.equal(blockOf(text, n), blockOf(messages[0], n));
  }
  assert.ok(
    text.includes(
      `1️⃣ <s><b>Назва:</b> Item 1</s>\n                 ${CLIENT}\n`,
    ),
  );
  assert.ok(
    text.includes(
      `1️⃣2️⃣ <s><b>Назва:</b> Item 12</s>\n                 ${SUPPLIER}\n`,
    ),
  );
  assert.ok(
    text.includes(
      `1️⃣1️⃣ <b>Назва:</b> Item 11\n                 <b>Кількість:</b> 1 (було 3, ${SUPPLIER})`,
    ),
  );
  assert.ok(!text.includes("1️⃣0️⃣ <s>"));
});

test("removing position 1 of two posts shortens post 1 and grows the last post by the sum suffixes", () => {
  const { messages } = fixtures["two-posts"];
  assert.equal(messages.length, 2);
  const view = viewFor("two-posts", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  const patched = patchPostTexts(messages, view);
  const suffixes =
    ` (було ${view.originalTotals.amount})`.length +
    ` (було ${view.originalTotals.amountWithDiscount})`.length;
  assert.ok(patched[0].length < messages[0].length);
  assert.equal(patched[1].length, messages[1].length + suffixes);
});

test("a change in the second post is patched there and sums land in the last", () => {
  const { messages } = fixtures["two-posts"];
  const firstOfSecond =
    messages[0].match(/(?:\d\uFE0F\u20E3)+ <b>Назва/g).length + 1;
  const view = viewFor("two-posts", {
    [firstOfSecond]: {
      quantity: 0,
      removed: { client_refused: 1, supplier_out: 0 },
    },
  });
  const patched = patchPostTexts(messages, view);
  const block = new RegExp(
    `${String(firstOfSecond)
      .split("")
      .map((d) => `${d}\uFE0F\u20E3`)
      .join("")} <b>Назва:</b> (.*)\\n( *)<b>Кількість:.*\\n.*\\n.*`,
  );
  const [whole, name, indent] = messages[1].match(block);
  const expected = messages[1]
    .replace(
      whole,
      whole.replace(
        / <b>Назва:<\/b> .*\n.*\n.*\n.*/,
        ` <s><b>Назва:</b> ${name}</s>\n${indent}${CLIENT}`,
      ),
    )
    .replace(
      `Загальна сума:</b> ${view.originalTotals.amount} грн`,
      `Загальна сума:</b> ${view.totals.amount} грн (було ${view.originalTotals.amount})`,
    )
    .replace(
      `зі знижкою:</b> ${view.originalTotals.amountWithDiscount} грн`,
      `зі знижкою:</b> ${view.totals.amountWithDiscount} грн (було ${view.originalTotals.amountWithDiscount})`,
    );
  assert.equal(patched[0], messages[0]);
  assert.equal(patched[1], expected);
});

test("a removal in the item post and the summary-only post patches both", () => {
  const { messages } = fixtures["summary-alone"];
  assert.equal(messages.length, 2);
  const view = viewFor("summary-alone", {
    6: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  const patched = patchPostTexts(messages, view);
  assert.ok(patched[0].includes(`6️⃣ <s><b>Назва:</b> Long item 6 `));
  assert.ok(patched[0].includes(CLIENT));
  assert.equal(
    patched[1],
    messages[1]
      .replace(
        "Загальна сума:</b> 600 грн",
        "Загальна сума:</b> 500 грн (було 600)",
      )
      .replace("зі знижкою:</b> 600 грн", "зі знижкою:</b> 500 грн (було 600)"),
  );
});

test("a reduction in the courier order without an admin link is patched", () => {
  const { messages } = fixtures["courier-no-admin-link"];
  const view = viewFor(
    "courier-no-admin-link",
    { 1: { quantity: 1, removed: { client_refused: 2, supplier_out: 0 } } },
    { amount: 1050, amountWithDiscount: 1005 },
  );
  const [text] = patchPostTexts(messages, view);
  assert.ok(
    text.includes(
      `<b>Кількість:</b> 1 (було 3, ${CLIENT})\n                 <b>Ціна:</b>  450грн`,
    ),
  );
  assert.ok(text.includes("Загальна сума:</b> 1050 грн (було 1950)"));
  assert.ok(text.includes("зі знижкою:</b> 1005 грн (було 1815)"));
});

test("returns null when a position number does not match its block", () => {
  const view = viewFor("three-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  view.positions[1].position = 5;
  assert.equal(patchPostTexts(fixtures["three-items"].messages, view), null);
});

test("returns null when a sum is not an integer", () => {
  const view = viewFor("three-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  view.totals.amountWithDiscount = 1234.5;
  assert.equal(patchPostTexts(fixtures["three-items"].messages, view), null);
});

test("special names keep their escaping and a name like a quantity line does not shift the patch", () => {
  const { messages } = fixtures["special-names"];
  const view = viewFor("special-names", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
    2: { quantity: 2, removed: { client_refused: 0, supplier_out: 1 } },
  });
  const [text] = patchPostTexts(messages, view);
  assert.ok(
    text.includes(
      `1️⃣ <s><b>Назва:</b> Tom &amp; "Jerry" &lt;b&gt;</s>\n                 ${CLIENT}\n`,
    ),
  );
  assert.ok(
    text.includes(
      `2️⃣ <b>Назва:</b> Кількість: 5\n                 <b>Кількість:</b> 2 (було 5, ${SUPPLIER})`,
    ),
  );
  assert.ok(
    text.includes(
      "3️⃣ <b>Назва:</b> Plain\n                 <b>Кількість:</b> 1\n",
    ),
  );
});

test("an unchanged view returns the same array", () => {
  const { messages } = fixtures["three-items"];
  const view = { ...viewFor("three-items"), changed: false };
  assert.equal(patchPostTexts(messages, view), messages);
});

test("a sum without a difference gets no 'було' part", () => {
  const view = viewFor("three-items", {
    2: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  view.totals.amountWithDiscount = view.originalTotals.amountWithDiscount;
  const [text] = patchPostTexts(fixtures["three-items"].messages, view);
  assert.ok(/зі знижкою:<\/b> 3390 грн\n/.test(text));
});

test("inputs are not mutated", () => {
  const messages = [...fixtures["three-items"].messages];
  const snapshot = JSON.stringify(messages);
  const view = viewFor("three-items", {
    2: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  const viewSnapshot = JSON.stringify(view);
  patchPostTexts(messages, view);
  assert.equal(JSON.stringify(messages), snapshot);
  assert.equal(JSON.stringify(view), viewSnapshot);
});

test("returns null when a block is missing from the texts", () => {
  const [text] = fixtures["three-items"].messages;
  const start = text.indexOf("2️⃣");
  const end = text.indexOf("3️⃣");
  const broken = text.slice(0, start) + text.slice(end);
  const view = viewFor("three-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  assert.equal(patchPostTexts([broken], view), null);
});

test("returns null when a sum line is missing", () => {
  const [text] = fixtures["three-items"].messages;
  const view = viewFor("three-items", {
    1: { quantity: 0, removed: { client_refused: 1, supplier_out: 0 } },
  });
  assert.equal(
    patchPostTexts([text.replace("💵 <b>Загальна сума:</b>", "")], view),
    null,
  );
});

test("returns null when the posted quantity differs from the original", () => {
  const view = viewFor("three-items", {
    1: {
      quantity: 1,
      originalQuantity: 5,
      removed: { client_refused: 1, supplier_out: 0 },
    },
  });
  assert.equal(patchPostTexts(fixtures["three-items"].messages, view), null);
});

test("postMatchesItems accepts the items a post was built from", () => {
  for (const name of ["three-items", "twelve-items", "two-posts", "special-names"]) {
    const { input, messages } = fixtures[name];
    assert.equal(postMatchesItems(messages, input.items), true, name);
  }
});

test("postMatchesItems rejects items edited after the post was built", () => {
  const { input, messages } = fixtures["three-items"];
  const [first, second, third] = input.items;
  assert.equal(postMatchesItems(messages, [first, third]), false, "line removed");
  assert.equal(postMatchesItems(messages, [first, third, second]), false, "lines swapped");
  assert.equal(
    postMatchesItems(messages, [first, { ...second, name: "Other coal" }, third]),
    false,
    "line replaced",
  );
  assert.equal(postMatchesItems(messages, [first, { ...second, quantity: 2 }, third]), false, "quantity changed");
  assert.equal(postMatchesItems(messages, [...input.items, first]), false, "line added");
  assert.equal(postMatchesItems([], input.items), false, "no post text");
});

test("postMatchesItems compares names with the post's HTML escaping", () => {
  const { input, messages } = fixtures["special-names"];
  const index = input.items.findIndex((item) => /[&<>]/.test(item.name));
  assert.ok(index >= 0);
  const items = input.items.map((item, at) =>
    at === index ? { ...item, name: item.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") } : item,
  );
  assert.equal(postMatchesItems(messages, items), false);
});

test("an added line after the original positions escapes its name and preserves the base match", () => {
  const { messages, input } = fixtures["three-items"];
  const added = {
    position: 4, name: "Coal & <Tongs>", price: 100, discount: 10, quantity: 1,
    originalQuantity: 2, removed: { client_refused: 1, supplier_out: 0 }, added: true,
  };
  const view = viewFor("three-items", {}, { amount: 3700, amountWithDiscount: 3480 });
  view.positions.push(added);
  const [text] = patchPostTexts(messages, view);
  assert.match(text, /4️⃣ <b>Назва:<\/b> Coal &amp; &lt;Tongs&gt; · ➕ додано/);
  assert.match(text, /Кількість:<\/b> 1 \(було 2, ➖ клієнт відмовився\)/);
  assert.match(text, /3480 грн \(було 3390\)/);
  assert.equal(postMatchesItems(messages, [...input.items, added]), true);
});

test("legacy money labels accept whole decimal amounts and reject extra precision", () => {
  const messages = fixtures["three-items"].messages.map((text) => text
    .replace(/Загальна сума:<\/b> [\d.]+ грн/, "Загальна сума:</b> 1250.50 грн")
    .replace(/сума зі знижкою:<\/b> [\d.]+ грн/, "сума зі знижкою:</b> 1132.05 грн"));
  assert.deepEqual(readTextDisplay(messages)?.totals, [1250.5, 1132.05]);
  assert.equal(readTextDisplay(messages.map((line) => line.replace("1132.05 грн", "1132.054 грн"))), null);
});
