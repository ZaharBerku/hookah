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

const JAN_15 = 46037;

test("dateSerial gives the Kyiv calendar date as a Sheets serial", async (t) => {
  const cases = [
    ["midday in winter", "2026-01-15T10:00:00Z", JAN_15],
    ["last second before Kyiv midnight in winter", "2026-01-14T21:59:59Z", JAN_15 - 1],
    ["Kyiv midnight in winter", "2026-01-14T22:00:00Z", JAN_15],
    ["last second before Kyiv midnight in summer", "2026-07-01T20:59:59Z", JAN_15 + 167],
    ["Kyiv midnight in summer", "2026-07-01T21:00:00Z", JAN_15 + 168],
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
      const posted = Number(text.match(/Загальна сума зі знижкою:<\/b> (\d+) грн/)[1]);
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
  const cases = [
    {
      name: "a legacy order without original items",
      order: baseOrder({ order: original }),
      quantities: [3, 1, 1],
    },
    {
      name: "a removed and a partly removed position",
      order: baseOrder({
        order: [line(1, { quantity: 1, position: 1 }), line(3, { position: 3, odId: null })],
        originalItems: original,
      }),
      quantities: [1, 0, 1],
    },
    {
      name: "a restored position",
      order: baseOrder({
        order: [
          line(1, { quantity: 3, position: 1 }),
          line(2, { position: 2 }),
          line(3, { position: 3, odId: null }),
        ],
        originalItems: original,
      }),
      quantities: [3, 1, 1],
    },
  ];
  for (const { name, order, quantities } of cases) {
    await t.test(name, () => {
      const rows = positionRows(order, viewOf(original, quantities));
      assert.deepEqual(rows, [
        {
          key: "doc194:1",
          date: JAN_15,
          id: 194,
          name: "Item 1",
          productId: 5001,
          category: "Тютюн",
          quantity: quantities[0],
          price: 100,
          discount: 10,
        },
        {
          key: "doc194:2",
          date: JAN_15,
          id: 194,
          name: "Item 2",
          productId: 5002,
          category: "Вугілля",
          quantity: quantities[1],
          price: 200,
          discount: 0,
        },
        {
          key: "doc194:3",
          date: JAN_15,
          id: 194,
          name: "Item 3",
          productId: "",
          category: "Аксесуари",
          quantity: quantities[2],
          price: 300,
          discount: 0,
        },
      ]);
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
    ["shipped, empty cell", { status: "Відправлено", cell: "", lastWritten: "" }, true, "Перевірити"],
    ["no status", { status: null, cell: "", lastWritten: "" }, true, "Перевірити"],
    ["cell equals last written and differs", { status: "Виконано", cell: "Перевірити", lastWritten: "Перевірити" }, true, "Так"],
    ["cell already holds the value", { status: "Виконано", cell: "Так", lastWritten: "Так" }, false, "Так"],
    ["human value differs from last written", { status: "В обробці", cell: "Так", lastWritten: "Перевірити" }, false, "Перевірити"],
    ["human refund is kept", { status: "Скасовано", cell: "Повернення", lastWritten: "Ні" }, false, "Ні"],
    ["legacy row with a filled cell and empty T", { status: "Виконано", cell: "Перевірити", lastWritten: "" }, false, "Так"],
    ["legacy row matching the desired value", { status: "Виконано", cell: "Так", lastWritten: "" }, false, "Так"],
  ];
  for (const [name, input, write, value] of cases) {
    await t.test(name, () => assert.deepEqual(paidDecision(input), { write, value }));
  }
});
