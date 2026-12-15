import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, DONE, createOrderFixtures } from "./order-fixtures.mjs";
import { createFakeSheet } from "./support/fake-sheet.mjs";
import { dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { SHEET_LOCK_KEY, ensureLayout, syncOrderToSheet } = require("../src/order-report/sheet-sync.js");
const { resetLayoutCache, writeRange } = require("../src/order-report/layout.js");
const { dateSerial } = require("../src/order-report/model.js");
const { changeOrderItems } = require("../src/api/order/utils/order-item-changes.js");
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

test("legacy position rows are adopted in sheet order without touching the human column", async () => {
  const order = await createOrder([1, 2]);
  const fake = createFakeSheet({
    positions: [legacyPosition(order.id, "Old A"), legacyPosition(9105, "Other"), legacyPosition(order.id, "Old B")],
  });

  const result = await sync(fake, order);

  assert.equal(result.positions, 2);
  assert.equal(fake.rowsOf(POSITIONS).length, 4);
  for (const [row, position] of [[2, 1], [4, 2]]) {
    const values = fake.rowValues(POSITIONS, row);
    assert.equal(values[2], order.items[position - 1].name);
    assert.equal(values[5], order.items[position - 1].quantity);
    assert.equal(values[9], "10%");
    assert.equal(values[8], 2591);
    assert.equal(values[12], `${order.documentId}:${position}`);
  }
  assert.deepEqual(fake.rowValues(POSITIONS, 3), legacyPosition(9105, "Other"));
});

test("legacy position rows are not adopted when their count differs from the positions", async () => {
  const order = await createOrder([1, 2]);
  const fake = createFakeSheet({ positions: [legacyPosition(order.id, "Old A")] });
  const warnings = [];
  const original = strapi.log.warn;
  strapi.log.warn = (message) => warnings.push(message);
  try {
    await sync(fake, order);
  } finally {
    strapi.log.warn = original;
  }

  const reportWarnings = warnings.filter((message) => String(message).startsWith("Order report"));
  assert.equal(reportWarnings.length, 1);
  assert.match(reportWarnings[0], new RegExp(`order ${order.id} has 1 unkeyed rows`));
  assert.deepEqual(fake.rowValues(POSITIONS, 2), legacyPosition(order.id, "Old A"));
  assert.equal(fake.cell(POSITIONS, "M3"), `${order.documentId}:1`);
  assert.equal(fake.cell(POSITIONS, "M4"), `${order.documentId}:2`);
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
  for (const [sheet, column] of [[INCOME, "C"], [INCOME, "J"], [INCOME, "N"], [INCOME, "Q"], [POSITIONS, "I"], [POSITIONS, "J"], [POSITIONS, "L"]]) {
    assert.throws(() => writeRange(sheet, column, 2, 1), /never writes column/);
  }
  assert.throws(() => writeRange(INCOME, "D", 2, 7), /never writes column J/);
  assert.throws(() => writeRange("Зведення", "A", 2, 1), /never writes to the sheet/);

  const sheet = createFakeSheet();
  const order = await createOrder([1, 2]);
  await sync(sheet, order);
  await f.updateOrder(order, { orderStatus: DONE });
  await sync(sheet, order);
  const columns = { [INCOME]: /^[ABDEFGHIPST]$/, [POSITIONS]: /^[A-HM]$/, [CHANGES]: /^[A-K]$/ };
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

  assert.equal(fake.calls.filter(({ method }) => method === "batchUpdate" || method === "addSheet").length, 0);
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
