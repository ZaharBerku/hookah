import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { patchPostTexts } = require("../src/order-telegram/post-body");

const fixtures = Object.fromEntries(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/order-telegram/order-posts.json", import.meta.url),
      "utf8",
    ),
  ).map((entry) => [entry.name, entry]),
);

const NONE = { client_refused: 0, supplier_out: 0 };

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
    originalTotals: {
      amount: sum((p) => p.originalQuantity, gross),
      amountWithDiscount: sum((p) => p.originalQuantity, net),
    },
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
  assert.ok(text.length <= base.length);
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

test("a change in the second post is patched there and sums land in the last", () => {
  const { messages, input } = fixtures["two-posts"];
  assert.equal(messages.length, 2);
  const firstOfSecond = messages[0].match(/(?:\d️⃣)+ <b>Назва/g).length + 1;
  const view = viewFor("two-posts", {
    [firstOfSecond]: {
      quantity: 0,
      removed: { client_refused: 1, supplier_out: 0 },
    },
  });
  const patched = patchPostTexts(messages, view);
  assert.equal(patched.length, 2);
  assert.equal(patched[0], messages[0]);
  assert.ok(patched[1].includes("<s><b>Назва:</b> Long item"));
  assert.ok(patched[1].includes(`${CLIENT}`));
  assert.ok(/Загальна сума:<\/b> \d+ грн \(було \d+\)/.test(patched[1]));
  assert.ok(patched[1].length <= messages[1].length);
  assert.equal(input.items.length, view.positions.length);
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
