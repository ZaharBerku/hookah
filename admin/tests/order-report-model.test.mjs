import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const {
  dateSerial,
  dateTimeSerial,
  incomeCells,
  positionRows,
  changeRows,
  paidDecision,
  partialCash,
} = require("../src/order-report/model");

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/order-telegram/order-posts.json", import.meta.url), "utf8"),
);

const NONE = { client_refused: 0, supplier_out: 0 };

const line = (position, overrides = {}) => ({
  id: 100 + position,
  compositeId: `c-${position}`,
  odId: 5000 + position,
  name: `Item ${position}`,
  price: 100 * position,
  discount: 0,
  quantity: 1,
  category: "hookah",
  ...overrides,
});

const baseOrder = (overrides = {}) => ({
  id: 194,
  documentId: "doc194",
  createdAt: "2026-01-15T10:00:00.000Z",
  name: "Test",
  lastName: "Buyer",
  orderStatus: "В обробці",
  cancelReason: null,
  promocode: null,
  promocodeDiscount: 0,
  order: [line(1), line(2)],
  originalItems: null,
  ...overrides,
});

const viewOf = (base, quantities) => ({
  positions: base.map((item, index) => ({
    position: index + 1,
    name: item.name,
    price: item.price,
    discount: item.discount,
    originalQuantity: item.quantity,
    quantity: quantities[index],
    removed: NONE,
  })),
});

const parsed = (value) => (typeof value === "string" ? JSON.parse(value) : value);

const viewFrom = (order) => {
  const current = parsed(order.order) ?? [];
  const original = parsed(order.originalItems) ?? null;
  const base = original ?? current;
  return {
    positions: base.map((item, index) => {
      const position = index + 1;
      const now = original
        ? current.find((entry) => Number(entry.position) === position)
        : item;
      return {
        position,
        name: item.name,
        price: Number(item.price) || 0,
        discount: Number(item.discount) || 0,
        originalQuantity: item.quantity,
        quantity: now ? now.quantity : 0,
        removed: NONE,
      };
    }),
  };
};

const storefrontTotal = (items) =>
  items.reduce((sum, { price, discount, quantity }) => {
    const unit = discount ? Math.floor(price - price * (discount / 100)) : price;
    return sum + Math.floor(unit * quantity);
  }, 0);

const DAY = 24 * 60 * 60 * 1000;
const serialOf = (year, month, day) => Date.UTC(year, month - 1, day) / DAY + 25569;

const JAN_15 = 46037;

test("dateSerial gives the Kyiv calendar date as a Sheets serial", async (t) => {
  const cases = [
    ["midday in winter", "2026-01-15T10:00:00Z", JAN_15],
    ["last second before Kyiv midnight in winter", "2026-01-14T21:59:59Z", JAN_15 - 1],
    ["Kyiv midnight in winter", "2026-01-14T22:00:00Z", JAN_15],
    ["last second before Kyiv midnight in summer", "2026-07-01T20:59:59Z", JAN_15 + 167],
    ["Kyiv midnight in summer", "2026-07-01T21:00:00Z", JAN_15 + 168],
    ["spring DST day, before Kyiv midnight", "2026-03-28T21:59:59Z", serialOf(2026, 3, 28)],
    ["spring DST day, Kyiv midnight", "2026-03-28T22:00:00Z", serialOf(2026, 3, 29)],
    ["day after spring DST, before Kyiv midnight", "2026-03-29T20:59:59Z", serialOf(2026, 3, 29)],
    ["day after spring DST, Kyiv midnight", "2026-03-29T21:00:00Z", serialOf(2026, 3, 30)],
    ["autumn DST day, before Kyiv midnight", "2026-10-24T20:59:59Z", serialOf(2026, 10, 24)],
    ["autumn DST day, Kyiv midnight", "2026-10-24T21:00:00Z", serialOf(2026, 10, 25)],
    ["day after autumn DST, before Kyiv midnight", "2026-10-25T21:59:59Z", serialOf(2026, 10, 25)],
    ["day after autumn DST, Kyiv midnight", "2026-10-25T22:00:00Z", serialOf(2026, 10, 26)],
    ["a Date instance", new Date("2026-01-15T23:30:00Z"), JAN_15 + 1],
    ["the serial epoch", "1899-12-30T12:00:00Z", 0],
    ["null", null, ""],
    ["an invalid string", "not a date", ""],
  ];
  for (const [name, input, expected] of cases) {
    await t.test(name, () => assert.equal(dateSerial(input), expected));
  }
});

test("dateTimeSerial keeps the Kyiv wall clock time", async (t) => {
  const cases = [
    ["winter noon", "2026-01-15T10:00:00Z", JAN_15 + 0.5],
    ["summer 06:00", "2026-07-02T03:00:00Z", JAN_15 + 168 + 0.25],
    ["just after Kyiv midnight", "2026-01-14T22:00:00Z", JAN_15],
    ["empty", undefined, ""],
  ];
  for (const [name, input, expected] of cases) {
    await t.test(name, () => assert.equal(dateTimeSerial(input), expected));
  }
});

test("incomeCells total matches the total in the storefront Telegram post", async (t) => {
  for (const fixture of fixtures) {
    await t.test(fixture.name, () => {
      const text = fixture.messages.join("\n");
      const posted = Number(text.match(/(?:Загальна сума зі знижкою|До сплати):<\/b> (\d+(?:\.\d+)?) грн/)[1]);
      const cells = incomeCells(
        baseOrder({
          order: fixture.input.items,
          promocode: fixture.input.promocode,
          promocodeDiscount: fixture.input.promocodeDiscount,
        }),
      );
      assert.equal(cells.total, posted);
    });
  }
});

test("incomeCells total for a promo order stored by the backend matches the storefront formula", () => {
  const promo = 15;
  const items = [
    line(1, { price: 999, discount: promo, quantity: 3, category: "tobacco" }),
    line(2, { price: 1234, discount: promo, quantity: 1, category: "hookah" }),
    line(3, { price: 450, discount: 0, quantity: 2, category: "pod" }),
  ];
  const cells = incomeCells(
    baseOrder({ promocode: "SALE15", promocodeDiscount: promo, order: items }),
  );
  assert.equal(storefrontTotal(items), 849 * 3 + 1048 + 900);
  assert.equal(cells.total, storefrontTotal(items));
});

test("incomeCells describes the current lines of the order", async (t) => {
  const promoLines = [
    line(1, { price: 999, discount: 15, quantity: 3, category: "tobacco" }),
    line(2, { price: 450, discount: 0, quantity: 1, category: "pod" }),
  ];
  const cases = [
    {
      name: "a fresh order",
      order: baseOrder(),
      expected: { items: "Item 1 ×1; Item 2 ×1", units: 2, total: 300 },
    },
    {
      name: "a promo code is already inside the line discounts",
      order: baseOrder({ promocode: "SALE15", promocodeDiscount: 15, order: promoLines }),
      expected: { items: "Item 1 ×3; Item 2 ×1", units: 4, total: 849 * 3 + 450 },
    },
    {
      name: "a partly removed position shows what is left",
      order: baseOrder({
        order: [line(1, { quantity: 1, position: 1 }), line(2, { position: 2 })],
        originalItems: [line(1, { quantity: 3 }), line(2)],
      }),
      expected: { items: "Item 1 ×1; Item 2 ×1", units: 2, total: 300 },
    },
    {
      name: "a removed position leaves the text and the total",
      order: baseOrder({
        order: [line(2, { position: 2 })],
        originalItems: [line(1), line(2)],
      }),
      expected: { items: "Item 2 ×1", units: 1, total: 200 },
    },
    {
      name: "no lines left",
      order: baseOrder({ order: [], originalItems: [line(1), line(2)] }),
      expected: { items: "", units: 0, total: 0 },
    },
    {
      name: "lines stored as a JSON string",
      order: baseOrder({ order: JSON.stringify([line(1, { quantity: 2 })]) }),
      expected: { items: "Item 1 ×2", units: 2, total: 200 },
    },
  ];
  for (const { name, order, expected } of cases) {
    await t.test(name, () => {
      const cells = incomeCells(order);
      assert.deepEqual(
        { items: cells.items, units: cells.units, total: cells.total },
        expected,
      );
    });
  }
});

test("incomeCells fills the order fields", async (t) => {
  const cases = [
    {
      name: "an order in progress",
      order: baseOrder(),
      expected: {
        date: JAN_15,
        id: 194,
        client: "Test Buyer",
        status: "В обробці",
        documentId: "doc194",
        cancelReason: "",
      },
    },
    {
      name: "no last name",
      order: baseOrder({ lastName: null, name: " Test " }),
      expected: { client: "Test" },
    },
    {
      name: "cancelled by the client",
      order: baseOrder({ orderStatus: "Скасовано", cancelReason: "client_refused" }),
      expected: { status: "Скасовано", cancelReason: "клієнт відмовився" },
    },
    {
      name: "cancelled because the supplier is out",
      order: baseOrder({ orderStatus: "Скасовано", cancelReason: "supplier_out" }),
      expected: { cancelReason: "немає у постачальника" },
    },
    {
      name: "a stale reason on an order that is not cancelled",
      order: baseOrder({ orderStatus: "Виконано", cancelReason: "supplier_out" }),
      expected: { status: "Виконано", cancelReason: "" },
    },
  ];
  for (const { name, order, expected } of cases) {
    await t.test(name, () => {
      const cells = incomeCells(order);
      for (const [field, value] of Object.entries(expected)) {
        assert.equal(cells[field], value, field);
      }
    });
  }
});

test("positionRows gives one row per base position", async (t) => {
  const original = [
    line(1, { quantity: 3, discount: 10, category: "tobacco" }),
    line(2, { category: "coal" }),
    line(3, { category: "accessory", odId: null }),
  ];
  const row = (position, quantity, productId) => ({
    key: `doc194:${position}`,
    position,
    date: JAN_15,
    id: 194,
    name: `Item ${position}`,
    productId,
    category: ["Тютюн", "Вугілля", "Аксесуари"][position - 1],
    quantity,
    price: 100 * position,
    discount: position === 1 ? 10 : 0,
  });
  const cases = [
    {
      name: "a legacy order without original items",
      order: baseOrder({ order: original }),
      expected: [row(1, 3, 5001), row(2, 1, 5002), row(3, 1, "")],
    },
    {
      name: "a removed and a partly removed position",
      order: baseOrder({
        order: [line(1, { quantity: 1, position: 1 }), line(3, { position: 3, odId: null })],
        originalItems: original,
      }),
      expected: [row(1, 1, 5001), row(2, 0, 5002), row(3, 1, "")],
    },
    {
      name: "lines out of order are matched by their position field",
      order: baseOrder({
        order: [line(3, { position: 3, odId: null }), line(2, { quantity: 1, position: 2 })],
        originalItems: [original[0], line(2, { quantity: 4, category: "coal" }), original[2]],
      }),
      expected: [row(1, 0, 5001), row(2, 1, 5002), row(3, 1, "")],
    },
    {
      name: "a restored position takes the product id of the rebuilt line",
      order: baseOrder({
        order: [
          line(1, { quantity: 3, position: 1 }),
          line(2, { position: 2, odId: 6002 }),
          line(3, { position: 3, odId: null }),
        ],
        originalItems: original,
      }),
      expected: [row(1, 3, 5001), row(2, 1, 6002), row(3, 1, "")],
    },
    {
      name: "lines stored as JSON strings",
      order: baseOrder({
        order: JSON.stringify([line(2, { position: 2, quantity: 1 })]),
        originalItems: JSON.stringify(original),
      }),
      expected: [row(1, 0, 5001), row(2, 1, 5002), row(3, 0, "")],
    },
  ];
  for (const { name, order, expected } of cases) {
    await t.test(name, () => assert.deepEqual(positionRows(order, viewFrom(order)), expected));
  }
});

test("positionRows keeps product ids per position", async (t) => {
  const cases = [
    {
      name: "one product on two lines with a different odId each",
      order: baseOrder({
        order: [
          line(1, { name: "Same", compositeId: "same", odId: 7001 }),
          line(2, { name: "Same", compositeId: "same", odId: 7002 }),
        ],
      }),
      expected: [
        ["doc194:1", "Same", 7001],
        ["doc194:2", "Same", 7002],
      ],
    },
    {
      name: "the same product after a change, current lines differ from the snapshot",
      order: baseOrder({
        order: [line(2, { name: "Same", odId: 8002, position: 2 })],
        originalItems: [
          line(1, { name: "Same", odId: 7001 }),
          line(2, { name: "Same", odId: 7002 }),
        ],
      }),
      expected: [
        ["doc194:1", "Same", 7001],
        ["doc194:2", "Same", 8002],
      ],
    },
    {
      name: "odId stored as a string",
      order: baseOrder({ order: [line(1, { odId: "5001" })] }),
      expected: [["doc194:1", "Item 1", 5001]],
    },
  ];
  for (const { name, order, expected } of cases) {
    await t.test(name, () => {
      const rows = positionRows(order, viewFrom(order));
      assert.deepEqual(
        rows.map((entry) => [entry.key, entry.name, entry.productId]),
        expected,
      );
    });
  }
});

test("positionRows maps every category name to its sheet label", async (t) => {
  const cases = [
    ["hookah", "Кальяни"],
    ["tobacco", "Тютюн"],
    ["coal", "Вугілля"],
    ["accessory", "Аксесуари"],
    ["bong", "Бонги"],
    ["pod", "Под-системи"],
    ["general", "general"],
    [null, ""],
    [undefined, ""],
  ];
  for (const [category, label] of cases) {
    await t.test(String(category), () => {
      const items = [line(1, { category })];
      const [row] = positionRows(baseOrder({ order: items }), viewOf(items, [1]));
      assert.equal(row.category, label);
    });
  }
});

test("changeRows lists order changes in id order", async (t) => {
  const order = baseOrder();
  const removal = {
    id: 12,
    position: 2,
    action: "removed",
    reason: "supplier_out",
    quantity: 1,
    odId: 5002,
    name: "Item 2",
    authorName: "Admin",
    stockBefore: 4,
    changedAt: "2026-01-15T10:00:00Z",
  };
  const cases = [
    { name: "no changes", changes: [], expected: [] },
    {
      name: "a supplier removal with the stock before the wipe",
      changes: [removal],
      expected: [
        {
          id: 12,
          at: JAN_15 + 0.5,
          orderId: 194,
          position: 2,
          name: "Item 2",
          productId: 5002,
          action: "прибрано",
          reason: "немає у постачальника",
          quantity: 1,
          author: "Admin",
          stockBefore: 4,
        },
      ],
    },
    {
      name: "a client removal and a restore, given out of order",
      changes: [
        {
          ...removal,
          id: 14,
          action: "restored",
          reason: null,
          stockBefore: null,
          authorName: null,
          odId: null,
          changedAt: "2026-01-15T16:00:00Z",
        },
        { ...removal, id: 13, reason: "client_refused", stockBefore: null, quantity: 2 },
      ],
      expected: [
        {
          id: 13,
          at: JAN_15 + 0.5,
          orderId: 194,
          position: 2,
          name: "Item 2",
          productId: 5002,
          action: "прибрано",
          reason: "клієнт відмовився",
          quantity: 2,
          author: "Admin",
          stockBefore: "",
        },
        {
          id: 14,
          at: JAN_15 + 0.75,
          orderId: 194,
          position: 2,
          name: "Item 2",
          productId: "",
          action: "повернено",
          reason: "",
          quantity: 1,
          author: "",
          stockBefore: "",
        },
      ],
    },
  ];
  for (const { name, changes, expected } of cases) {
    await t.test(name, () => assert.deepEqual(changeRows(order, changes), expected));
  }
});

test("paidDecision writes only cells the sync owns", async (t) => {
  const cases = [
    ["done, empty cell", { status: "Виконано", cell: "", lastWritten: "" }, true, "Так"],
    ["cancelled, empty cell", { status: "Скасовано", cell: null, lastWritten: null }, true, "Ні"],
    ["in progress, empty cell", { status: "В обробці", cell: undefined, lastWritten: "" }, true, "Перевірити"],
    ["confirmed, empty cell", { status: "Підтверджено", cell: "", lastWritten: "" }, true, "Перевірити"],
    ["shipped, empty cell", { status: "Відправлено", cell: "", lastWritten: "" }, true, "Перевірити"],
    ["no status", { status: null, cell: "", lastWritten: "" }, true, "Перевірити"],
    ["cell equals last written and differs", { status: "Виконано", cell: "Перевірити", lastWritten: "Перевірити" }, true, "Так"],
    ["cell already holds the value", { status: "Виконано", cell: "Так", lastWritten: "Так" }, false, "Так"],
    ["human value differs from last written", { status: "В обробці", cell: "Так", lastWritten: "Перевірити" }, false, "Перевірити"],
    ["human refund is kept", { status: "Скасовано", cell: "Повернення", lastWritten: "Ні" }, false, "Ні"],
    ["legacy row with a filled cell and empty T", { status: "Виконано", cell: "Перевірити", lastWritten: "" }, false, "Так"],
    ["whitespace around a cell owned by the sync", { status: "Виконано", cell: " Перевірити ", lastWritten: "Перевірити" }, true, "Так"],
    ["empty cell while last written is set", { status: "Виконано", cell: "", lastWritten: "Так" }, true, "Так"],
    ["legacy row matching the desired value", { status: "Виконано", cell: "Так", lastWritten: "" }, false, "Так"],
  ];
  for (const [name, input, write, value] of cases) {
    await t.test(name, () => assert.deepEqual(paidDecision(input), { write, value }));
  }
});

test("marginPercent is the share of the sale price left after the purchase price", () => {
  const { marginPercent } = require("../src/order-report/model");
  const cases = [
    [{ price: 350, discount: 0, purchasePrice: 230 }, 34.2857],
    [{ price: 190, discount: 0, purchasePrice: 120 }, 36.8421],
    [{ price: 120, discount: 0, purchasePrice: 70 }, 41.6667],
    [{ price: 295, discount: 15, purchasePrice: 200 }, 20],
    [{ price: "350", discount: "0", purchasePrice: "230.00" }, 34.2857],
    [{ price: 100, discount: 0, purchasePrice: 130 }, -30],
    [{ price: 100, discount: 0, purchasePrice: 0 }, 100],
    [{ price: 100, discount: 0, purchasePrice: null }, null],
    [{ price: 100, discount: 0, purchasePrice: undefined }, null],
    [{ price: 100, discount: 0, purchasePrice: "" }, null],
    [{ price: 100, discount: 0, purchasePrice: -1 }, null],
    [{ price: 100, discount: 0, purchasePrice: "x" }, null],
    [{ price: 0, discount: 0, purchasePrice: 10 }, null],
    [{ price: 100, discount: 100, purchasePrice: 10 }, null],
  ];
  for (const [input, expected] of cases) {
    const actual = marginPercent(input);
    assert.equal(actual === null ? null : Math.round(actual * 10_000) / 10_000, expected, JSON.stringify(input));
  }
});

test("partial payments respect manual edits and freeze outside live mode", () => {
  assert.deepEqual(paidDecision({ status: "В обробці", cell: "Перевірити", lastWritten: "Перевірити", partial: true, live: true }),
    { write: true, value: "Частково" });
  assert.equal(paidDecision({ status: "В обробці", cell: "Так", lastWritten: "Перевірити", partial: true, live: true }).write, false);
  assert.deepEqual(paidDecision({ status: "Підтверджено", cell: "Частково", lastWritten: "Частково", partial: false, live: false }),
    { write: false, frozen: true });
  assert.deepEqual(paidDecision({ status: "Підтверджено", cell: "Частково", lastWritten: "Частково", partial: false, live: true }),
    { write: true, value: "Перевірити" });
  assert.deepEqual(paidDecision({ status: "Виконано", cell: "Частково", lastWritten: "Частково", partial: false, live: false }),
    { write: true, value: "Так" });
});

test("cost compensation follows collected qualifying lines once and keeps fractional manual shares", () => {
  const { input } = fixtures.find(({ name }) => name === "cost-and-packing");
  const order = baseOrder({ order: [...input.items, { ...input.items[0], quantity: 1 }] });
  const rows = positionRows(order, viewFrom(order));
  assert.equal(rows.length, 5);
  const packing = rows.at(-1);
  assert.equal(packing.key, "doc194:packing");
  assert.deepEqual([packing.quantity, packing.productId, packing.price, packing.discount], [1, "", 20, 0]);
  [10, 100, 0, 0, 100].forEach((share, i) => { rows[i].share = share; });
  const cash = (collected, packing) => partialCash({ rows, collected, packing });
  assert.equal(cash([2], 20), 70);
  assert.equal(cash([1], 20), 24.69);
  assert.equal(cash([1, 4, 4], 0), 44.69);
  assert.equal(cash([1, 2, 4], 35), 99.69);
  packing.share = 50;
  assert.equal(cash([1, 4], 35), -0.31);
  const free = baseOrder({ order: input.items.slice(1) });
  assert.equal(positionRows(free, viewFrom(free)).length, 2);
});

test("partial cash counts collected quantities and subtracts packing once", () => {
  const rows = [
    { position: 1, quantity: 1, price: 120, discount: 0, share: 30 },
    { position: 2, quantity: 2, price: 355, discount: 10, share: 25.5 },
    { position: 3, quantity: 1, price: 10065, discount: 0, share: 20 },
    { position: 4, quantity: 0, price: 500, discount: 0, share: 50 },
    { position: 5, quantity: 1, price: 100, discount: 0, share: "" },
  ];
  assert.equal(partialCash({ rows, collected: [1, 2, 4, 5], packing: 0 }), 198.69);
  assert.equal(partialCash({ rows, collected: [3], packing: 20 }), 1993);
  assert.equal(partialCash({ rows, collected: [], packing: 0 }), 0);
});

for (const [quantity, expected] of [[1, 69.02], [3, 207.06]]) {
  test(`partial cash uses the sheet's discounted unit price for quantity ${quantity}`, () => {
    const rows = [{ position: 1, quantity, price: 170, discount: 30, share: 58 }];
    assert.equal(partialCash({ rows, collected: [1], packing: 0 }), expected);
  });
}

test("partial cash ignores invalid shares, keeps losses and rounds only the final amount", () => {
  const rows = [Infinity, "invalid", 0.4, 0.4].map((share, index) => ({
    position: index + 1, quantity: 1, price: 1, discount: 0, share,
  }));
  assert.equal(partialCash({ rows, collected: [1, 2, 3, 4], packing: 20 }), -19.99);
});

for (const [price, discount, quantity, share, packing, expected] of [
  [170, 30, 1, 100, 0, 119],
  [450, 54, 1, 100, 0, 207],
  [315, 0, 1, 25.3, 0, 79.70],
  [315, 0, 1, 25.3, 20, 59.70],
  [449.99, 0, 2, 50, 0, 449],
  [449.99, "", 2, 50, 0, 449],
  [25, 0, 1, 25.5, 20, -13.63],
  ["invalid", 10, 1, 100, 0, 0],
  [100, "invalid", 1, 100, 0, 100],
]) {
  test(`partial cash matches the sheet for ${quantity} × ${price}, ${discount}% off, ${share}% share, packing ${packing}`, () => {
    const rows = [{ position: 1, quantity, price, discount, share }];
    assert.equal(partialCash({ rows, collected: [1], packing }), expected);
  });
}

test("payment marks decide the paid cell once over a manual value", async (t) => {
  const paid = { paid: true, live: true };
  const full = { refund: "full", live: true };
  const cases = [
    ["paid before shipping", { ...paid, status: "Підтверджено", cell: "Перевірити", lastWritten: "Перевірити" }, true, "Так"],
    ["paid takes over the same manual value", { ...paid, status: "Підтверджено", cell: "Так", lastWritten: "Перевірити" }, true, "Так"],
    ["manual value after the mark stays", { ...paid, status: "Підтверджено", cell: "Тест", lastWritten: "Так" }, false, "Так"],
    ["paid and cancelled", { ...paid, status: "Скасовано", cell: "Так", lastWritten: "Так" }, true, "Ні"],
    ["paid beats a collected parcel", { ...paid, partial: true, status: "Відправлено", cell: "Частково", lastWritten: "Частково" }, true, "Так"],
    ["full refund of a completed order", { ...full, status: "Виконано", cell: "Так", lastWritten: "Так" }, true, "Повернення"],
    ["full refund over a manual value", { ...full, status: "Підтверджено", cell: "Так", lastWritten: "Перевірити" }, true, "Повернення"],
    ["full refund of a cancelled order", { ...full, paid: true, status: "Скасовано", cell: "Ні", lastWritten: "Ні" }, true, "Повернення"],
    ["manual value after the refund stays", { ...full, status: "Виконано", cell: "Так", lastWritten: "Повернення" }, false, "Повернення"],
    ["partial refund keeps the order paid", { refund: "partial", status: "Виконано", cell: "Так", lastWritten: "Так" }, false, "Так"],
    ["partial refund of a reopened order", { refund: "partial", live: true, partial: true, status: "Відправлено", cell: "Частково", lastWritten: "Частково" }, true, "Так"],
    ["full refund corrected to a part over a manual value", { refund: "partial", live: true, status: "Виконано", cell: "Тест", lastWritten: "Повернення" }, true, "Так"],
    ["partial refund of a cancelled order", { refund: "partial", live: true, status: "Скасовано", cell: "Так", lastWritten: "Так" }, true, "Ні"],
    ["paid outside live mode is not frozen", { paid: true, live: false, status: "Відправлено", cell: "Частково", lastWritten: "Частково" }, true, "Так"],
  ];
  for (const [name, input, write, value] of cases) {
    await t.test(name, () => assert.deepEqual(paidDecision(input), { write, value }));
  }
});

test("incomeCells carries only a partial refund of an order that is not cancelled", () => {
  const refunded = (extra) => incomeCells(baseOrder({ refundAmount: 200, ...extra })).refunded;
  assert.equal(refunded({ refund: "partial", orderStatus: "Виконано" }), 200);
  assert.equal(refunded({ refund: "partial", orderStatus: "Скасовано" }), "");
  assert.equal(refunded({ refund: "full", orderStatus: "Виконано" }), "");
  assert.equal(refunded({ refund: null, orderStatus: "Виконано" }), "");
});

test("incomeCells carries the delivery loss whatever the status of the order", () => {
  const loss = (extra) => incomeCells(baseOrder(extra)).deliveryLoss;
  assert.equal(loss({ deliveryLoss: 180 }), 180);
  assert.equal(loss({ deliveryLoss: 180, orderStatus: "Скасовано", cancelReason: "client_refused" }), 180);
  assert.equal(loss({ deliveryLoss: 180, orderStatus: "Виконано", refund: "full" }), 180);
  for (const deliveryLoss of [null, undefined, 0, -5]) assert.equal(loss({ deliveryLoss }), "", String(deliveryLoss));
});
