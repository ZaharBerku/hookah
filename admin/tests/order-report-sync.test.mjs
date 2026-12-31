import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, DONE, ORDER_UID, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { SHEET_LOCK_KEY, ensureLayout, syncOrderToSheet } = require("../src/order-report/sheet-sync.js");
const { resetLayoutCache, writeRange } = require("../src/order-report/layout.js");
const { dateSerial } = require("../src/order-report/model.js");
const { changeOrderItems } = require("../src/api/order/utils/order-item-changes.js");
const { quotePromocode } = require("../src/api/order/utils/order-pricing.js");
const { TRACKING, SHIPMENTS, recipientKey } = require("../src/order-tracking/store");
const { REASON } = require("../src/order-telegram/texts.js");

const INCOME = "Доходи";
const POSITIONS = "Позиції";
const CHANGES = "Зміни складу";

let app;
let strapi;
let f;
let messageId = 5000;
let productSequence = 0;

before(async () => {
  app = await startStrapi({ name: "order_report_sync" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());
beforeEach(() => resetLayoutCache());

const legacyIncome = (id, documentId, extra = {}) => {
  const row = [46068, id, `Відкрити №${id}`, "Руслана", "Кальян ×1", 1, 2591, "В обробці", "Повернення", 2591, "Картка", 46069, "note", 0, 46068, documentId, 0, "0 з 1"];
  for (const [column, value] of Object.entries(extra)) row[column.charCodeAt(0) - 65] = value;
  return row;
};

const legacyPosition = (id, name, extra = {}) => {
  const row = [46068, id, name, 232, "Кальяни", 1, 2591, 0, 2591, "10%", 259, "Так"];
  for (const [column, value] of Object.entries(extra)) row[column.charCodeAt(0) - 65] = value;
  return row;
};

const createOrder = async (quantities = [1, 2]) => {
  const products = [];
  for (const [index, quantity] of quantities.entries()) {
    productSequence += 1;
    products.push({
      ...(await f.createProduct({ name: `Sheet item ${productSequence}`, price: 100 + index * 10, stock: 10 })),
      quantity,
    });
  }
  const order = await f.createOrder(products.map(({ compositeId, quantity }) => ({ compositeId, quantity })));
  const row = await f.orderRow(order);
  return { ...order, items: await f.storedItems(order), createdAt: row.created_at };
};

const sync = (fake, order) => syncOrderToSheet(strapi, fake.client, order.id);

const author = () => ({ authorName: "Nazar", authorId: 42, commentMessageId: ++messageId, at: new Date("2026-12-15T08:20:00.000Z") });

const change = (order, kind, reason, lines) =>
  changeOrderItems(strapi, order.id, { kind, reason, lines }, author());

const expectedItems = (items) => items.map((item) => `${item.name} ×${item.quantity}`).join("; ");
const expectedTotal = (items) => items.reduce((sum, item) => sum + item.price * item.quantity, 0);

test("a new order is appended after the existing rows with its positions and the new headers", async () => {
  const fake = createFakeSheet({
    income: [legacyIncome(9105, "legacydoc1"), legacyIncome(9106, "legacydoc2")],
    positions: [legacyPosition(9105, "Old"), legacyPosition(9106, "Old 2")],
  });
  const order = await createOrder([1, 2]);

  const result = await sync(fake, order);

  assert.deepEqual(result, { income: "created", positions: 2, changes: 0 });
  assert.equal(fake.cell(INCOME, "S1"), "Причина скасування");
  assert.equal(fake.cell(INCOME, "T1"), "Оплачено від Strapi");
  assert.equal(fake.cell(INCOME, "U1"), "Пакування Кальянчика, грн");
  assert.equal(fake.cell(INCOME, "V1"), "Пакування від Strapi");
  assert.equal(fake.cell(POSITIONS, "M1"), "Ключ Strapi");
  assert.equal(fake.cell(CHANGES, "K1"), "ID запису");
  const row = fake.rowValues(INCOME, 4);
  assert.equal(row[0], dateSerial(order.createdAt));
  assert.equal(row[1], order.id);
  assert.equal(row[2], undefined);
  assert.equal(row[3], "Client");
  assert.equal(row[4], expectedItems(order.items));
  assert.equal(row[5], 3);
  assert.equal(row[6], expectedTotal(order.items));
  assert.equal(row[7], "В обробці");
  assert.equal(row[8], "Перевірити");
  assert.equal(row[15], order.documentId);
  assert.equal(row[18], undefined);
  assert.equal(row[19], "Перевірити");
  for (const [index, item] of order.items.entries()) {
    const position = fake.rowValues(POSITIONS, 4 + index);
    assert.deepEqual(position.slice(0, 8), [
      dateSerial(order.createdAt),
      order.id,
      item.name,
      item.odId,
      "Вугілля",
      item.quantity,
      item.price,
      0,
    ]);
    assert.equal(position[8], undefined);
    assert.equal(position[12], `${order.documentId}:${index + 1}`);
  }
  assert.deepEqual(fake.rowValues(INCOME, 2), legacyIncome(9105, "legacydoc1"));
});

test("a second sync of an unchanged order issues no write", async () => {
  const fake = createFakeSheet();
  const order = await createOrder();
  await sync(fake, order);
  const writes = fake.writes().length;

  const result = await sync(fake, order);

  assert.deepEqual(result, { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.writes().length, writes);
});

test("a status change updates the status and the paid cells", async () => {
  const fake = createFakeSheet();
  const order = await createOrder();
  await sync(fake, order);
  await f.updateOrder(order, { orderStatus: DONE });

  const result = await sync(fake, order);

  assert.deepEqual(result, { income: "updated", positions: 0, changes: 0 });
  assert.equal(fake.cell(INCOME, "H2"), DONE);
  assert.equal(fake.cell(INCOME, "I2"), "Так");
  assert.equal(fake.cell(INCOME, "T2"), "Так");
  const [update] = fake.writes().slice(-1);
  assert.deepEqual(
    update.data.map(({ range }) => range),
    ["'Доходи'!D2:H2", "'Доходи'!I2:I2", "'Доходи'!T2:T2"]
  );
});

test("a paid value set by a person is kept until it matches the last written value again", async () => {
  const fake = createFakeSheet();
  const order = await createOrder();
  await sync(fake, order);
  fake.setCell(INCOME, "I2", "Тест");
  await f.updateOrder(order, { orderStatus: CANCELLED, cancelReason: REASON.supplierOut });

  await sync(fake, order);

  assert.equal(fake.cell(INCOME, "H2"), CANCELLED);
  assert.equal(fake.cell(INCOME, "S2"), "немає у постачальника");
  assert.equal(fake.cell(INCOME, "I2"), "Тест");
  assert.equal(fake.cell(INCOME, "T2"), "Перевірити");

  fake.setCell(INCOME, "I2", "Перевірити");
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "I2"), "Ні");
  assert.equal(fake.cell(INCOME, "T2"), "Ні");
});

test("a legacy income row with a filled paid cell and no last written value keeps its paid cell", async () => {
  const order = await createOrder([1]);
  const fake = createFakeSheet({
    income: [legacyIncome(order.id, order.documentId, { I: "Так" }), legacyIncome(9106, "legacydoc2")],
  });

  const result = await sync(fake, order);

  assert.equal(result.income, "updated");
  const row = fake.rowValues(INCOME, 2);
  assert.equal(row[8], "Так");
  assert.equal(row[19], undefined);
  assert.equal(row[3], "Client");
  assert.equal(row[4], expectedItems(order.items));
  assert.deepEqual(row.slice(9, 17), legacyIncome(order.id, order.documentId).slice(9, 17));
  assert.equal(row[2], `Відкрити №${order.id}`);
  assert.equal(fake.rowsOf(INCOME).length, 3);
});

test("removing and restoring a position updates quantities, totals and appends each change once", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1, 3]);
  await sync(fake, order);

  await change(order, "remove", REASON.clientRefused, [{ position: 1, quantity: null }]);
  await change(order, "remove", REASON.supplierOut, [{ position: 2, quantity: 1 }]);
  const removed = await sync(fake, order);

  assert.deepEqual(removed, { income: "updated", positions: 2, changes: 2 });
  assert.equal(fake.cell(POSITIONS, "F2"), 0);
  assert.equal(fake.cell(POSITIONS, "F3"), 2);
  const [, second] = order.items;
  assert.equal(fake.cell(INCOME, "E2"), `${second.name} ×2`);
  assert.equal(fake.cell(INCOME, "F2"), 2);
  assert.equal(fake.cell(INCOME, "G2"), second.price * 2);
  const first = fake.rowValues(CHANGES, 2);
  assert.deepEqual(first.slice(1, 9), [order.id, 1, order.items[0].name, order.items[0].odId, "прибрано", "клієнт відмовився", 1, "Nazar"]);
  assert.equal(typeof first[0], "number");
  assert.equal(typeof first[10], "number");
  assert.equal(fake.rowValues(CHANGES, 3)[6], "немає у постачальника");

  await change(order, "restore", null, [{ position: 1, quantity: null }]);
  const restored = await sync(fake, order);

  assert.deepEqual(restored, { income: "updated", positions: 1, changes: 1 });
  assert.equal(fake.cell(POSITIONS, "F2"), 1);
  assert.equal(fake.cell(INCOME, "F2"), 3);
  assert.equal(fake.rowValues(CHANGES, 4)[5], "повернено");

  const writes = fake.writes().length;
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.writes().length, writes);
  const ids = fake.rowsOf(CHANGES).slice(1).map((row) => row[10]);
  assert.equal(new Set(ids).size, 3);
});

const captureWarnings = async (work) => {
  const warnings = [];
  const original = strapi.log.warn;
  strapi.log.warn = (message) => warnings.push(String(message));
  try {
    await work();
  } finally {
    strapi.log.warn = original;
  }
  return warnings.filter((message) => message.startsWith("Order report"));
};

const legacyFor = (order, item, extra = {}) =>
  legacyPosition(order.id, item.name, { D: item.odId, F: item.quantity, ...extra });

const keyedRow = (fake, key) => fake.findRow(POSITIONS, "M", key);

test("legacy position rows are matched by product, so a sorted sheet keeps each human share with its product", async () => {
  const order = await createOrder([1, 2]);
  const [first, second] = order.items;
  const fake = createFakeSheet({
    positions: [
      legacyFor(order, second, { J: "20%" }),
      legacyPosition(9105, "Other"),
      legacyFor(order, first, { D: undefined, C: ` ${first.name} `, J: "10%" }),
    ],
  });

  const result = await sync(fake, order);

  assert.equal(result.positions, 2);
  assert.equal(fake.rowsOf(POSITIONS).length, 4);
  assert.equal(keyedRow(fake, `${order.documentId}:1`), 4);
  assert.equal(keyedRow(fake, `${order.documentId}:2`), 2);
  assert.equal(fake.cell(POSITIONS, "J4"), "10%");
  assert.equal(fake.cell(POSITIONS, "J2"), "20%");
  assert.equal(fake.cell(POSITIONS, "D4"), first.odId);
  assert.equal(fake.cell(POSITIONS, "C4"), first.name);
  assert.equal(fake.cell(POSITIONS, "I4"), 2591);
  assert.deepEqual(fake.rowValues(POSITIONS, 3), legacyPosition(9105, "Other"));
});

test("the same product on two lines is matched in sheet order", async () => {
  const product = await f.createProduct({ name: `Sheet twin ${++productSequence}`, price: 150, stock: 10 });
  const line = (quantity) => ({
    compositeId: product.compositeId,
    odId: product.odId,
    name: product.name,
    price: 150,
    discount: 0,
    quantity,
    category: "coal",
  });
  const order = await f.insertOrder({ name: "Client", status: "В обробці", order: [line(1), line(2)] });
  const fake = createFakeSheet({
    positions: [
      legacyPosition(order.id, product.name, { D: product.odId, F: 1, J: "first" }),
      legacyPosition(9105, "Other"),
      legacyPosition(order.id, product.name, { D: product.odId, F: 2, J: "second" }),
    ],
  });

  assert.deepEqual(await captureWarnings(() => sync(fake, order)), []);

  assert.equal(keyedRow(fake, `${order.documentId}:1`), 2);
  assert.equal(keyedRow(fake, `${order.documentId}:2`), 4);
  assert.equal(fake.cell(POSITIONS, "F4"), 2);
  assert.equal(fake.cell(POSITIONS, "J4"), "second");
});

test("matching legacy rows are adopted and a row with a different product is reported, not duplicated", async () => {
  const order = await createOrder([1, 2]);
  const [first, second] = order.items;
  const stranger = legacyPosition(order.id, "Something else", { D: 999999 });
  const fake = createFakeSheet({ positions: [legacyFor(order, first, { J: "10%" }), stranger] });

  const warnings = await captureWarnings(() => sync(fake, order));

  assert.deepEqual(warnings, [
    `Order report: order ${order.id} has unkeyed rows in "Позиції" that match none of its positions: rows 3`,
  ]);
  assert.equal(keyedRow(fake, `${order.documentId}:1`), 2);
  assert.equal(fake.cell(POSITIONS, "J2"), "10%");
  assert.deepEqual(fake.rowValues(POSITIONS, 3), stranger);
  assert.equal(keyedRow(fake, `${order.documentId}:2`), 4);
  assert.equal(fake.cell(POSITIONS, "C4"), second.name);
  assert.equal(fake.rowsOf(POSITIONS).length, 4);
});

test("with fewer legacy rows than positions only the missing position is appended", async () => {
  const order = await createOrder([1, 2]);
  const [first, second] = order.items;
  const fake = createFakeSheet({ positions: [legacyFor(order, second, { J: "20%" })] });

  assert.deepEqual(await captureWarnings(() => sync(fake, order)), []);

  assert.equal(keyedRow(fake, `${order.documentId}:2`), 2);
  assert.equal(fake.cell(POSITIONS, "J2"), "20%");
  assert.equal(keyedRow(fake, `${order.documentId}:1`), 3);
  assert.equal(fake.cell(POSITIONS, "C3"), first.name);
  assert.equal(fake.rowsOf(POSITIONS).length, 3);
});

test("an income row without a document id is adopted by its order number", async () => {
  const order = await createOrder([1]);
  const fake = createFakeSheet({
    income: [
      legacyIncome(9105, "legacydoc1"),
      legacyIncome(order.id, "", { A: dateSerial(order.createdAt), I: "Так", J: 777 }),
    ],
  });

  const result = await sync(fake, order);

  assert.equal(result.income, "updated");
  assert.equal(fake.rowsOf(INCOME).length, 3);
  assert.equal(fake.cell(INCOME, "P3"), order.documentId);
  assert.equal(fake.cell(INCOME, "I3"), "Так");
  assert.equal(fake.cell(INCOME, "J3"), 777);
  assert.equal(fake.cell(INCOME, "E3"), expectedItems(order.items));
});

test("an income row with the same number but another date is not adopted", async () => {
  const order = await createOrder([1]);
  const other = legacyIncome(order.id, "", { A: dateSerial(order.createdAt) - 30 });
  const fake = createFakeSheet({ income: [other] });

  assert.equal((await sync(fake, order)).income, "created");

  assert.deepEqual(fake.rowValues(INCOME, 2), other);
  assert.equal(fake.cell(INCOME, "P3"), order.documentId);
});

test("an income row with the same number but another document id is not adopted", async () => {
  const order = await createOrder([1]);
  const other = legacyIncome(order.id, "someotherdoc");
  const fake = createFakeSheet({ income: [other] });

  assert.equal((await sync(fake, order)).income, "created");

  assert.deepEqual(fake.rowValues(INCOME, 2), other);
  assert.equal(fake.cell(INCOME, "P3"), order.documentId);
});

test("an order with no lines left shows no items, zero totals and is marked unpaid when cancelled", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1, 2]);
  await sync(fake, order);
  await f.orders().where("id", order.id).update({
    order: JSON.stringify([]),
    original_items: JSON.stringify(order.items),
    status: CANCELLED,
    cancel_reason: REASON.clientRefused,
  });

  await sync(fake, order);

  const row = fake.rowValues(INCOME, 2);
  assert.equal(row[4], undefined);
  assert.equal(row[5], 0);
  assert.equal(row[6], 0);
  assert.equal(row[7], CANCELLED);
  assert.equal(row[8], "Ні");
  assert.equal(row[18], "клієнт відмовився");
  assert.equal(row[19], "Ні");
  assert.equal(fake.cell(POSITIONS, "F2"), 0);
  assert.equal(fake.cell(POSITIONS, "F3"), 0);
});

test("a sync blocked in a Google call holds only the advisory lock connection", async () => {
  const pool = strapi.db.connection.client.pool;
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const baseline = pool.numUsed();
  const release = fake.holdNext("sheetGrids");
  let acquires = 0;
  const count = () => {
    acquires += 1;
  };

  const running = sync(fake, order);
  while (!fake.calls.some(({ method }) => method === "sheetGrids")) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const held = pool.numUsed() - baseline;
  const pending = pool.numPendingAcquires();
  pool.on("acquireRequest", count);
  try {
    release();
    assert.equal((await running).income, "created");
  } finally {
    pool.removeListener("acquireRequest", count);
  }
  assert.equal(held, dialect === "postgres" ? 1 : 0);
  assert.equal(pending, 0);
  assert.equal(acquires, 0);
});

test("an order id stored as text is still found and converges to a number", async () => {
  const order = await createOrder([1]);
  const fake = createFakeSheet({
    income: [legacyIncome(String(order.id), order.documentId)],
    positions: [legacyFor(order, order.items[0], { B: String(order.id), J: "15%" })],
  });

  const first = await sync(fake, order);

  assert.equal(first.income, "updated");
  assert.equal(fake.cell(INCOME, "B2"), order.id);
  assert.equal(fake.cell(POSITIONS, "B2"), order.id);
  assert.equal(fake.cell(POSITIONS, "M2"), `${order.documentId}:1`);
  assert.equal(fake.cell(POSITIONS, "J2"), "15%");
  assert.equal(fake.rowsOf(INCOME).length, 2);
  assert.equal(fake.rowsOf(POSITIONS).length, 2);
  const writes = fake.writes().length;
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.writes().length, writes);
});

test("a paid cell cleared by a person is written again", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  await sync(fake, order);
  fake.setCell(INCOME, "I2", undefined);

  const result = await sync(fake, order);

  assert.equal(result.income, "updated");
  assert.equal(fake.cell(INCOME, "I2"), "Перевірити");
  assert.deepEqual(fake.writes().at(-1).data.map(({ range }) => range), ["'Доходи'!I2:I2"]);
});

test("the sheets grow by columns and rows before anything lands outside the grid", async () => {
  const fake = createFakeSheet({
    income: [legacyIncome(9105, "legacydoc1")],
    positions: [legacyPosition(9105, "Old")],
    grids: { [INCOME]: { rowCount: 2 }, [POSITIONS]: { rowCount: 3 } },
  });
  const order = await createOrder([1, 2]);

  await sync(fake, order);

  assert.deepEqual(fake.gridSize(INCOME), { rowCount: 203, columnCount: 25 });
  assert.deepEqual(fake.gridSize(POSITIONS), { rowCount: 204, columnCount: 13 });
  assert.equal(fake.cell(INCOME, "P3"), order.documentId);
  assert.equal(fake.cell(POSITIONS, "M4"), `${order.documentId}:2`);
  const grown = fake.calls.filter(({ method }) => method === "appendDimension").length;
  assert.equal(grown, 4);

  await f.updateOrder(order, { orderStatus: DONE });
  await sync(fake, order);
  assert.equal(fake.calls.filter(({ method }) => method === "appendDimension").length, grown);
  assert.equal(fake.cell(INCOME, "I3"), "Так");
});

test("a row holding only human data is not taken as empty", async () => {
  const humanOnly = [];
  Object.assign(humanOnly, { 9: 500, 10: "Готівка", 11: 46070, 12: "прийшло пізніше" });
  const fake = createFakeSheet({ income: [legacyIncome(9105, "legacydoc1"), humanOnly] });
  const order = await createOrder([1]);

  await sync(fake, order);

  assert.equal(fake.cell(INCOME, "P4"), order.documentId);
  assert.equal(fake.cell(INCOME, "B3"), undefined);
  assert.equal(fake.cell(INCOME, "M3"), "прийшло пізніше");
});

test("rows are found again after a manual sort", async () => {
  const fake = createFakeSheet();
  const first = await createOrder([1, 1]);
  const second = await createOrder([2]);
  await sync(fake, first);
  await sync(fake, second);
  fake.sortRows(INCOME, (a, b) => b[1] - a[1]);
  fake.sortRows(POSITIONS, (a, b) => String(b[12]).localeCompare(String(a[12])));
  await f.updateOrder(first, { orderStatus: DONE });

  assert.deepEqual(await sync(fake, first), { income: "updated", positions: 0, changes: 0 });
  assert.deepEqual(await sync(fake, second), { income: "unchanged", positions: 0, changes: 0 });

  assert.equal(fake.rowsOf(INCOME).length, 3);
  assert.equal(fake.rowsOf(POSITIONS).length, 4);
  const firstRow = fake.findRow(INCOME, "P", first.documentId);
  assert.equal(firstRow, 3);
  assert.equal(fake.cell(INCOME, `H${firstRow}`), DONE);
  assert.equal(fake.cell(INCOME, "H2"), "В обробці");
});

test("writes never touch formula or human columns", async () => {
  const fake = createFakeSheet();
  await assert.rejects(
    fake.client.batchUpdate([{ range: "'Доходи'!C2:C2", values: [["x"]] }]),
    /protected column C/
  );
  await assert.rejects(
    fake.client.batchUpdate([{ range: "'Зведення'!A2:A2", values: [["x"]] }]),
    /outside the report sheets/
  );
  for (const [sheet, column] of [[INCOME, "C"], [INCOME, "J"], [INCOME, "N"], [INCOME, "Q"], [POSITIONS, "I"], [POSITIONS, "K"], [POSITIONS, "L"]]) {
    assert.throws(() => writeRange(sheet, column, 2, 1), /never writes column/);
  }
  assert.throws(() => writeRange(INCOME, "D", 2, 7), /never writes column J/);
  assert.throws(() => writeRange("Зведення", "A", 2, 1), /never writes to the sheet/);

  const sheet = createFakeSheet();
  const order = await createOrder([1, 2]);
  await sync(sheet, order);
  await f.updateOrder(order, { orderStatus: DONE });
  await sync(sheet, order);
  const columns = { [INCOME]: /^[ABDEFGHIPSTUVWXY]$/, [POSITIONS]: /^[A-HJM]$/, [CHANGES]: /^[A-K]$/ };
  for (const call of sheet.writes()) {
    for (const { range } of call.data) {
      const [, sheet, start, end] = /^'(.+)'!([A-Z]+)\d+:([A-Z]+)\d+$/.exec(range);
      for (let code = start.charCodeAt(0); code <= end.charCodeAt(0); code += 1) {
        assert.match(String.fromCharCode(code), columns[sheet], range);
      }
    }
  }
});

test("a missing header fails before anything is written", async () => {
  const fake = createFakeSheet();
  fake.setCell(INCOME, "P1", "ID");
  const order = await createOrder([1]);

  await assert.rejects(sync(fake, order), /expects "ID в адмінці" in Доходи!P1/);

  assert.deepEqual(fake.calls.filter(({ method }) => ["batchUpdate", "addSheet", "appendDimension"].includes(method)), []);
});

const layoutChanges = (fake) =>
  fake.calls.filter(({ method }) => ["batchUpdate", "addSheet", "appendDimension"].includes(method));

test("a different header already in S1 fails without writing", async () => {
  const fake = createFakeSheet({ grids: { [INCOME]: { columnCount: 20 } } });
  fake.setCell(INCOME, "S1", "Коментар");

  await assert.rejects(ensureLayout(fake.client), /Доходи!S1 for "Причина скасування", found "Коментар"/);

  assert.deepEqual(layoutChanges(fake), []);
});

test("an existing change sheet with a different header row fails without writing", async () => {
  const fake = createFakeSheet({ changes: [["Дата", "Замовлення"]] });

  await assert.rejects(ensureLayout(fake.client), /"Зміни складу" has an unexpected header row/);

  assert.deepEqual(layoutChanges(fake), []);
});

test("the layout is cached after success and checked again after a failure", async () => {
  const fake = createFakeSheet();
  fake.setCell(POSITIONS, "B1", "Номер");
  await assert.rejects(ensureLayout(fake.client), /№ замовлення/);
  fake.setCell(POSITIONS, "B1", "№ замовлення");
  await ensureLayout(fake.client);
  assert.deepEqual(fake.rowValues(CHANGES, 1).length, 11);
  const calls = fake.calls.length;
  await ensureLayout(fake.client);
  assert.equal(fake.calls.length, calls);
});

test("a blank row in the middle does not hide the rows below it", async () => {
  const fake = createFakeSheet({
    income: [legacyIncome(9105, "legacydoc1"), [], legacyIncome(9107, "legacydoc3")],
  });
  const order = await createOrder([1]);

  await sync(fake, order);

  assert.equal(fake.cell(INCOME, "P5"), order.documentId);
  assert.equal(fake.rowValues(INCOME, 3).filter((value) => value !== undefined).length, 0);
});

test("two orders synced in a row land on consecutive rows", async () => {
  const fake = createFakeSheet();
  const first = await createOrder([1, 1]);
  const second = await createOrder([1]);

  await sync(fake, first);
  await sync(fake, second);

  assert.equal(fake.cell(INCOME, "B2"), first.id);
  assert.equal(fake.cell(INCOME, "B3"), second.id);
  assert.deepEqual(
    [2, 3, 4].map((row) => fake.cell(POSITIONS, `M${row}`)),
    [`${first.documentId}:1`, `${first.documentId}:2`, `${second.documentId}:1`]
  );
});

test("parallel syncs of one new order create one row", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);

  const results = await Promise.all([sync(fake, order), sync(fake, order)]);

  assert.deepEqual(results.map(({ income }) => income).sort(), ["created", "unchanged"]);
  assert.equal(fake.rowsOf(INCOME).length, 2);
  assert.equal(fake.rowsOf(POSITIONS).length, 2);
});

test("a Google failure while writing releases the lock for the next sync", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  await ensureLayout(fake.client);
  fake.failNext("batchUpdate", new Error("Google Sheets answered HTTP 503"));

  await assert.rejects(sync(fake, order), /HTTP 503/);
  if (dialect === "postgres") {
    const { rows } = await strapi.db.connection.raw(
      "select count(*)::int as count from pg_locks where locktype = 'advisory' and objid = ?",
      [SHEET_LOCK_KEY]
    );
    assert.equal(rows[0].count, 0);
  }
  assert.equal(fake.rowsOf(INCOME).length, 1);

  assert.equal((await sync(fake, order)).income, "created");
  assert.equal(fake.rowsOf(INCOME).length, 2);
});

test("a sync waits while another process holds the sheet lock", { skip: dialect !== "postgres" && "needs Postgres" }, async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let locked;
  const lockTaken = new Promise((resolve) => {
    locked = resolve;
  });
  const holder = strapi.db.connection.transaction(async (trx) => {
    await trx.raw("select pg_advisory_xact_lock(?)", [SHEET_LOCK_KEY]);
    locked();
    await held;
  });
  await lockTaken;

  const running = sync(fake, order);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fake.calls.length, 0);

  release();
  await holder;
  assert.equal((await running).income, "created");
});

test("a missing order is reported without touching the sheet", async () => {
  const fake = createFakeSheet();

  assert.deepEqual(await syncOrderToSheet(strapi, fake.client, 987654), { income: "missing" });
  assert.equal(fake.calls.length, 0);
});

const setPurchasePrice = (item, purchasePrice) =>
  strapi.db.connection("products").where("od_id", item.odId).update({ purchase_price: purchasePrice });

test("a position of a product with a purchase price gets its share once and a human value is kept", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1, 2]);
  const [first, second] = order.items;
  await setPurchasePrice(first, 60);

  await sync(fake, order);

  const firstRow = keyedRow(fake, `${order.documentId}:1`);
  const secondRow = keyedRow(fake, `${order.documentId}:2`);
  assert.equal(fake.cell(POSITIONS, `J${firstRow}`), 40);
  assert.equal(fake.cell(POSITIONS, `J${secondRow}`) ?? "", "");

  const writesBefore = fake.writes().length;
  await sync(fake, order);
  assert.equal(fake.writes().length, writesBefore);

  await setPurchasePrice(first, 80);
  await setPurchasePrice(second, 55);
  fake.setCell(POSITIONS, `J${secondRow}`, 12);
  await sync(fake, order);
  assert.equal(fake.cell(POSITIONS, `J${firstRow}`), 40);
  assert.equal(fake.cell(POSITIONS, `J${secondRow}`), 12);
});

test("the purchase price saved last in the admin panel wins over the published one, and a discount lowers the share", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  const [item] = order.items;
  const products = () => strapi.db.connection("products").where("od_id", item.odId);
  await products().whereNotNull("published_at").update({ purchase_price: 50 });
  await products().whereNull("published_at").update({ purchase_price: 60 });
  await f.orders().where("id", order.id).update({ order: JSON.stringify([{ ...item, discount: 20 }]) });

  await sync(fake, order);

  const row = keyedRow(fake, `${order.documentId}:1`);
  assert.equal(fake.cell(POSITIONS, `J${row}`), 25);
});

let supplierSequence = 0;

const createSupplier = (adapter, priority = 100) => {
  supplierSequence += 1;
  return strapi.documents("api::supplier.supplier").create({
    data: { name: `Packing ${adapter} ${supplierSequence}`, baseUrl: `https://${adapter}.example`, adapter, priority },
  });
};

const linkProduct = async (item, supplier) => {
  const [product] = await strapi.db.connection("products").where("od_id", item.odId).select("document_id");
  const supplierItem = await strapi.documents("api::supplier-item.supplier-item").create({
    data: { supplier: supplier.documentId, externalId: `packing-${item.odId}-${supplier.documentId}`, name: item.name },
  });
  await strapi.documents("api::supplier-link.supplier-link").create({
    data: { product: product.document_id, supplierItem: supplierItem.documentId },
  });
  return product.document_id;
};

const packingOf = (fake, order) => fake.cell(INCOME, `U${fake.findRow(INCOME, "P", order.documentId)}`) ?? "";

test("an order with a Kalyanchik product gets the packing fee once and a human value is kept", async () => {
  const fake = createFakeSheet();
  const kalyanchik = await createSupplier("kalyanchik-retail");
  const order = await createOrder([1, 2]);
  await linkProduct(order.items[1], kalyanchik);

  await sync(fake, order);
  assert.equal(packingOf(fake, order), 20);
  assert.equal(fake.cell(INCOME, `V${fake.findRow(INCOME, "P", order.documentId)}`), 20);

  const writesBefore = fake.writes().length;
  await sync(fake, order);
  assert.equal(fake.writes().length, writesBefore);

  fake.setCell(INCOME, `U${fake.findRow(INCOME, "P", order.documentId)}`, 0);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await sync(fake, order);
  assert.equal(packingOf(fake, order), 0);
});

test("the packing fee goes away when the Kalyanchik position is removed or the order is cancelled", async () => {
  const fake = createFakeSheet();
  const kalyanchik = await createSupplier("kalyanchik-opt");
  const removed = await createOrder([1, 1]);
  await linkProduct(removed.items[0], kalyanchik);
  const cancelled = await createOrder([1]);
  await linkProduct(cancelled.items[0], kalyanchik);
  await sync(fake, removed);
  await sync(fake, cancelled);
  assert.equal(packingOf(fake, removed), 20);
  assert.equal(packingOf(fake, cancelled), 20);

  await change(removed, "remove", REASON.supplierOut, [{ position: 1, quantity: 1 }]);
  await f.updateOrder(cancelled, { orderStatus: CANCELLED });
  await sync(fake, removed);
  await sync(fake, cancelled);

  assert.equal(packingOf(fake, removed), "");
  assert.equal(packingOf(fake, cancelled), "");
});

test("the best-ranked supplier link decides, and a product without a Kalyanchik link or of our own stock gets no fee", async () => {
  const fake = createFakeSheet();
  const kalyanchikFirst = await createSupplier("kalyanchik-opt", 1);
  const stormSecond = await createSupplier("stormhookah", 5);
  const kalyanchikSecond = await createSupplier("kalyanchik-opt", 9);
  const stormFirst = await createSupplier("stormhookah", 2);

  const plain = await createOrder([1]);
  const own = await createOrder([1]);
  const ownProduct = await linkProduct(own.items[0], kalyanchikFirst);
  await strapi.documents("api::supplier-own-stock.supplier-own-stock").create({ data: { product: ownProduct } });
  const stormRanked = await createOrder([1]);
  await linkProduct(stormRanked.items[0], kalyanchikSecond);
  await linkProduct(stormRanked.items[0], stormFirst);
  const kalyanchikRanked = await createOrder([1]);
  await linkProduct(kalyanchikRanked.items[0], stormSecond);
  await linkProduct(kalyanchikRanked.items[0], kalyanchikFirst);

  for (const order of [plain, own, stormRanked, kalyanchikRanked]) await sync(fake, order);

  for (const order of [plain, own, stormRanked]) assert.equal(packingOf(fake, order), "");
  assert.equal(packingOf(fake, kalyanchikRanked), 20);
});

test("an unset supplier priority ranks last, like in the supplier watch", async () => {
  const fake = createFakeSheet();
  const unset = await createSupplier("stormhookah", null);
  const kalyanchik = await createSupplier("kalyanchik-opt", 50);
  const order = await createOrder([1]);
  await linkProduct(order.items[0], kalyanchik);
  await linkProduct(order.items[0], unset);
  await strapi.db.connection("suppliers").where("document_id", unset.documentId).update({ priority: null });

  await sync(fake, order);

  assert.equal(packingOf(fake, order), 20);
});

test("a packing fee of 0 in the settings turns the column off", async () => {
  const fake = createFakeSheet();
  const kalyanchik = await createSupplier("kalyanchik-opt");
  const order = await createOrder([1]);
  await linkProduct(order.items[0], kalyanchik);
  const previous = strapi.config.get("order-report.packingFee");
  strapi.config.set("order-report.packingFee", 0);
  try {
    await sync(fake, order);
  } finally {
    strapi.config.set("order-report.packingFee", previous);
  }
  assert.equal(packingOf(fake, order), "");
});

test("an added line gets a stable position row and increases the income total once", async () => {
  const fake = createFakeSheet();
  const order = await createOrder([1]);
  await sync(fake, order);
  const [item] = order.items;
  await change(order, "add", null, [{ compositeId: item.compositeId, odId: item.odId, quantity: 2 }]);

  assert.deepEqual(await sync(fake, order), { income: "updated", positions: 1, changes: 1 });
  assert.equal(fake.cell(POSITIONS, "M3"), `${order.documentId}:2`);
  assert.equal(fake.cell(POSITIONS, "D3"), item.odId);
  assert.equal(fake.cell(POSITIONS, "E3"), "Вугілля");
  assert.equal(fake.cell(POSITIONS, "F3"), 2);
  assert.equal(fake.cell(INCOME, "E2"), `${item.name} ×1; ${item.name} ×2`);
  assert.equal(fake.cell(INCOME, "G2"), 300);
  assert.deepEqual(fake.rowValues(CHANGES, 2).slice(1, 9), [
    order.id, 2, item.name, item.odId, "додано", undefined, 2, "Nazar",
  ]);

  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
});

test("layout adds W, X and Y after V and refuses to overwrite another header", async () => {
  const fake = createFakeSheet({ grids: { [INCOME]: { columnCount: 22 } } });
  await ensureLayout(fake.client);
  assert.equal(fake.gridSize(INCOME).columnCount, 25);
  assert.equal(fake.cell(INCOME, "W1"), "Каса за отримані посилки, грн");
  assert.equal(fake.cell(INCOME, "X1"), "Повернено клієнту, грн");
  assert.equal(fake.cell(INCOME, "Y1"), "Втрати на доставці, грн");

  const occupied = createFakeSheet({ grids: { [INCOME]: { columnCount: 23 } } });
  occupied.setCell(INCOME, "W1", "Notes");
  await assert.rejects(ensureLayout(occupied.client), /Доходи!W1/);
  assert.deepEqual(layoutChanges(occupied), []);
});

test("layout adds only Y to a sheet that ends at X and leaves a foreign Y header alone", async () => {
  const live = createFakeSheet({ grids: { [INCOME]: { columnCount: 22 } } });
  await ensureLayout(live.client);
  const header = live.rowValues(INCOME, 1).slice(0, 24);
  const released = createFakeSheet({ grids: { [INCOME]: { columnCount: 24 } } });
  header.forEach((title, index) => released.setCell(INCOME, `${String.fromCharCode(65 + index)}1`, title));
  await ensureLayout(released.client);
  assert.equal(released.gridSize(INCOME).columnCount, 25);
  assert.deepEqual(released.rowValues(INCOME, 1).slice(0, 24), header);
  assert.equal(released.cell(INCOME, "Y1"), "Втрати на доставці, грн");
  const headerWrites = released.writes().flatMap(({ data }) => data.map(({ range }) => range))
    .filter((range) => range.startsWith("'Доходи'"));
  assert.deepEqual(headerWrites, ["'Доходи'!Y1:Y1"]);

  const occupied = createFakeSheet({ grids: { [INCOME]: { columnCount: 25 } } });
  occupied.setCell(INCOME, "Y1", "Notes");
  await assert.rejects(ensureLayout(occupied.client), /Доходи!Y1/);
  assert.deepEqual(layoutChanges(occupied), []);
});

const trackingMode = (mode) => strapi.config.set("order-tracking", { mode, verified: true, apiKey: "local-test-key" });

const collectedOrder = async (t) => {
  const previous = strapi.config.get("order-tracking");
  t.after(() => strapi.config.set("order-tracking", previous));
  trackingMode("live");
  const order = await createOrder([1, 2, 1]);
  await setPurchasePrice(order.items[0], 60);
  await setPurchasePrice(order.items[1], 55);
  await setPurchasePrice(order.items[2], 80);
  await f.orders().where({ id: order.id }).update({ department: "Branch 1" });
  const recipient = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  await f.db(TRACKING).insert({ order_id: order.id, total: 2, version: 1 });
  await f.db(SHIPMENTS).insert({
    order_id: order.id, slot: 1, ttn: String(99000000000000 + order.id),
    positions: "[1,2]", collected_for: recipientKey(recipient),
  });
  return { fake: createFakeSheet(), order };
};

const payment = (fake) => ["I2", "T2", "W2"].map((cell) => fake.cell(INCOME, cell));

test("cost sales keep buyer packing separate from the effective expense through collection and edits", async (t) => {
  const previous = strapi.config.get("order-tracking");
  t.after(() => strapi.config.set("order-tracking", previous));
  trackingMode("live");
  const { order, cost, regular, fallback, positionOf } = await f.createCostOrder();
  const fake = createFakeSheet();
  const costPosition = positionOf(cost);
  const key = (position) => order.documentId + ":" + position;
  const row = (position) => keyedRow(fake, key(position));
  const service = () => fake.rowValues(POSITIONS, row("packing"));
  const recipient = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
  await f.db(TRACKING).insert({ order_id: order.id, total: 2, version: 1 });
  await f.db(SHIPMENTS).insert({
    order_id: order.id, slot: 1, ttn: String(99000000000000 + order.id),
    positions: JSON.stringify([positionOf(regular)]), collected_for: recipientKey(recipient),
  });
  await setPurchasePrice(cost, 90);
  assert.deepEqual(await sync(fake, order), { income: "created", positions: 4, changes: 0 });
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(5, 7), [4, 406.9]);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(20, 23), [20, 20, 20]);
  assert.deepEqual(fake.rowValues(POSITIONS, row(costPosition)).slice(5, 10), [2, 123.45, 0, undefined, 0]);
  assert.equal(fake.cell(POSITIONS, "J" + row(positionOf(fallback))), undefined);
  assert.deepEqual(service().slice(2, 10), ["Пакування", undefined, undefined, 1, 20, 0, undefined, 100]);
  const writes = fake.writes().length;
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.writes().length, writes);

  await f.db(SHIPMENTS).where({ order_id: order.id }).update({ positions: JSON.stringify([costPosition]) });
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Частково", "Частково", 0]);
  fake.setCell(INCOME, "U2", 35);
  fake.setCell(POSITIONS, "J" + row(costPosition), 10);
  fake.setCell(POSITIONS, "J" + row("packing"), 50);
  await sync(fake, order);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(20, 23), [35, 20, -0.31]);
  assert.equal(fake.cell(INCOME, "G2"), 406.9);

  const remove = [{ position: costPosition, quantity: null }];
  await change(order, "remove", REASON.clientRefused, remove);
  await sync(fake, order);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(5, 7), [2, 140]);
  assert.equal(fake.cell(INCOME, "W2"), undefined);
  assert.deepEqual(service().slice(5, 10), [0, 20, 0, undefined, 50]);
  assert.equal(packingOf(fake, order), 35);
  await change(order, "restore", null, remove);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "G2"), 406.9);
  assert.deepEqual(service().slice(5, 10), [1, 20, 0, undefined, 50]);
  assert.equal(fake.cell(INCOME, "W2"), -0.31);

  await change(order, "add", null, [{ compositeId: cost.compositeId, odId: cost.odId, quantity: 1 }]);
  await f.db(SHIPMENTS).where({ order_id: order.id }).update({ positions: JSON.stringify([costPosition, 4]) });
  await sync(fake, order);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(5, 7), [5, 496.9]);
  assert.equal(fake.cell(INCOME, "W2"), -0.31);
  assert.equal(fake.cell(POSITIONS, "J" + row(4)), 0);
  assert.equal(fake.rowsOf(POSITIONS).filter((cells) => cells[12] === key("packing")).length, 1);
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal((await f.storedItems(order)).length, 4);
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await sync(fake, order);
  assert.deepEqual(service().slice(5, 10), [0, 20, 0, undefined, 50]);
  assert.equal(packingOf(fake, order), 35);
  assert.equal(fake.cell(INCOME, "W2"), undefined);

  await f.updateOrder(order, { orderStatus: PROCESSING });
  await sync(fake, order);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(5, 8), [5, 496.9, PROCESSING]);
  assert.equal(packingOf(fake, order), 35);
  assert.deepEqual(service().slice(5, 10), [1, 20, 0, undefined, 50]);
  assert.equal(fake.cell(POSITIONS, "J" + row(costPosition)), 10);
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.rowsOf(POSITIONS).filter((cells) => cells[12] === key("packing")).length, 1);
});

test("adding the first qualifying item creates one packing row even after a failed sync and retry", async () => {
  const { coal } = await f.sharedRecords();
  const { name } = await f.createPromocode({ categories: [coal.documentId], usePurchasePrice: true });
  const regular = await f.createProduct({ name: "Hose", category: "tobacco", price: 150 });
  const line = { compositeId: regular.compositeId, quantity: 1 };
  const { quoteId } = await quotePromocode(strapi, { name, items: [line] });
  const order = await f.createOrder([{ ...line, promoQuoteId: quoteId }], { promocode: name });
  const fake = createFakeSheet();
  const packingRows = () => fake.rowsOf(POSITIONS).filter((cells) => cells[12] === order.documentId + ":packing");
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "G2"), 150);
  assert.equal(packingOf(fake, order), "");
  assert.deepEqual(packingRows(), []);

  const cost = await f.createProduct({ name: "Coal", price: 200, purchasePrice: 123.45 });
  await f.linkSupplier(cost);
  await change(order, "add", null, [{ compositeId: cost.compositeId, odId: cost.odId, quantity: 2 }]);
  fake.failNext("batchUpdate", new Error("HTTP 503"));
  await assert.rejects(sync(fake, order), /HTTP 503/);
  assert.deepEqual(packingRows(), []);
  await sync(fake, order);
  assert.deepEqual(fake.rowValues(INCOME, 2).slice(5, 7), [3, 416.9]);
  assert.equal(packingOf(fake, order), 20);
  const added = keyedRow(fake, order.documentId + ":2");
  assert.deepEqual(fake.rowValues(POSITIONS, added).slice(5, 10), [2, 123.45, 0, undefined, 0]);
  const packing = keyedRow(fake, order.documentId + ":packing");
  assert.deepEqual(fake.rowValues(POSITIONS, packing).slice(5, 10), [1, 20, 0, undefined, 100]);
  const writes = fake.writes().length;
  assert.deepEqual(await sync(fake, order), { income: "unchanged", positions: 0, changes: 0 });
  assert.equal(fake.writes().length, writes);
  assert.equal(packingRows().length, 1);
});

test("partial cash uses new margins, then follows manual shares without changing status", async (t) => {
  const { fake, order } = await collectedOrder(t);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "H2"), "В обробці");
  assert.deepEqual(payment(fake), ["Частково", "Частково", 150]);
  assert.equal((await sync(fake, order)).income, "unchanged");

  fake.setCell(POSITIONS, "J2", 25.5);
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Частково", "Частково", 135.5]);
  fake.setCell(POSITIONS, "J2", 0);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "W2"), 110);
});

test("a manual payment keeps I and T but still gets partial cash", async (t) => {
  const { fake, order } = await collectedOrder(t);
  trackingMode("off");
  await sync(fake, order);
  fake.setCell(INCOME, "I2", "Так");
  trackingMode("live");
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Так", "Перевірити", 150]);
});

test("removed positions contribute nothing and the last removal clears partial cash", async (t) => {
  const { fake, order } = await collectedOrder(t);
  await sync(fake, order);
  await change(order, "remove", REASON.clientRefused, [{ position: 1, quantity: null }]);
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Частково", "Частково", 110]);
  await change(order, "remove", REASON.clientRefused, [{ position: 2, quantity: null }]);
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Перевірити", "Перевірити", undefined]);
});

for (const [name, status, expected] of [["completion", DONE, "Так"], ["cancellation", CANCELLED, "Ні"]]) {
  for (const mode of ["live", "off"]) {
    test(`${name} clears partial cash and sets the paid value with tracking ${mode}`, async (t) => {
      const { fake, order } = await collectedOrder(t);
      await sync(fake, order);
      assert.deepEqual(payment(fake), ["Частково", "Частково", 150]);
      trackingMode(mode);
      await f.updateOrder(order, { orderStatus: status });
      await sync(fake, order);
      assert.deepEqual(payment(fake), [expected, expected, undefined]);
    });
  }
}

test("a recipient change clears partial cash only once live tracking resumes", async (t) => {
  const { fake, order } = await collectedOrder(t);
  await sync(fake, order);
  const writes = fake.writes().length;
  await f.orders().where({ id: order.id }).update({ department: "Branch 2" });
  for (const mode of ["dry-run", "off"]) {
    trackingMode(mode);
    await sync(fake, order);
    assert.equal(fake.writes().length, writes);
    assert.deepEqual(payment(fake), ["Частково", "Частково", 150]);
  }
  trackingMode("live");
  await sync(fake, order);
  assert.deepEqual(payment(fake), ["Перевірити", "Перевірити", undefined]);
});

test("only collected Kalyanchik items incur the effective packing fee", async (t) => {
  const { fake, order } = await collectedOrder(t);
  await linkProduct(order.items[1], await createSupplier("kalyanchik-opt"));
  await sync(fake, order);
  assert.equal(packingOf(fake, order), 20);
  assert.equal(fake.cell(INCOME, "W2"), 130);
  fake.setCell(INCOME, "U2", 35);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "W2"), 115);
  await f.db(SHIPMENTS).where({ order_id: order.id }).update({ positions: "[1]" });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "W2"), 40);
});

test("payment marks reach the paid cell and the refunded amount", async () => {
  const fake = createFakeSheet();
  const order = await createOrder();
  const mark = (data) => f.orders().where("id", order.id).update(data);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "X1"), "Повернено клієнту, грн");
  assert.equal(fake.cell(INCOME, "X2"), undefined);

  await mark({ paid: true });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "H2"), "В обробці");
  assert.deepEqual([fake.cell(INCOME, "I2"), fake.cell(INCOME, "T2")], ["Так", "Так"]);

  await mark({ refund: "partial", refund_amount: 50 });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "I2"), "Так");
  assert.equal(fake.cell(INCOME, "X2"), 50);
  const writes = fake.writes().length;
  assert.equal((await sync(fake, order)).income, "unchanged");
  assert.equal(fake.writes().length, writes);

  await mark({ refund: "full", refund_amount: null });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "I2"), "Повернення");
  assert.ok(!fake.cell(INCOME, "X2"));

  fake.setCell(INCOME, "I2", "Тест");
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "I2"), "Тест");
});

test("the delivery loss reaches its column, stays after a cancellation and leaves with the mark", async () => {
  const fake = createFakeSheet();
  const order = await createOrder();
  const mark = (data) => f.orders().where("id", order.id).update(data);
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "Y1"), "Втрати на доставці, грн");
  assert.equal(fake.cell(INCOME, "Y2"), undefined);

  await mark({ delivery_loss: 180 });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "Y2"), 180);
  const writes = fake.writes().length;
  assert.equal((await sync(fake, order)).income, "unchanged");
  assert.equal(fake.writes().length, writes);

  await f.updateOrder(order, { orderStatus: CANCELLED });
  await sync(fake, order);
  assert.equal(fake.cell(INCOME, "H2"), "Скасовано");
  assert.equal(fake.cell(INCOME, "Y2"), 180);

  await mark({ delivery_loss: null });
  await sync(fake, order);
  assert.ok(!fake.cell(INCOME, "Y2"));
  assert.equal((await sync(fake, order)).income, "unchanged");
});
