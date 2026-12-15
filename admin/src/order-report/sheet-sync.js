"use strict";

const { getTable, tableOf, toInteger } = require("../api/order/utils/order-stock");
const { getChangeTables } = require("../api/order/utils/order-change-log");
const { loadOrderView } = require("../api/order/utils/order-item-changes");
const { incomeCells, positionRows, changeRows, paidDecision } = require("./model");
const { SHEET, columnRange, ensureLayout, quoteSheet, writeRange } = require("./layout");

const ORDER_UID = "api::order.order";
const LOCK_KEY = 815_200_517;
const ORDER_FIELDS = [
  "documentId",
  "createdAt",
  "name",
  "lastName",
  "order",
  "originalItems",
  "orderStatus",
  "cancelReason",
  "promocode",
  "promocodeDiscount",
];

const cellText = (value) => (value === undefined || value === null ? "" : String(value).trim());
const cellValue = (value) => (typeof value === "string" ? value.trim() : value ?? "");
const sameCells = (current = [], desired) =>
  desired.every((value, index) => cellValue(current[index]) === cellValue(value));
const firstCell = (rows, index) => rows[index]?.[0];

let queue = Promise.resolve();

// One sync per process waits for the database lock, so waiting syncs never drain the connection pool.
const withSheetLock = (strapi, work) => {
  const locked = () => {
    if (strapi.db.dialect.client !== "postgres") return work();
    return strapi.db.connection.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(?)", [LOCK_KEY]);
      return work();
    });
  };
  const run = queue.then(locked);
  queue = run.catch(() => {});
  return run;
};

const loadOrder = async (strapi, orderId) => {
  const orders = getTable(strapi, ORDER_UID, ORDER_FIELDS);
  const row = await tableOf(strapi.db.connection, orders)
    .where("id", orderId)
    .first("id", ...Object.values(orders.columns));
  if (!row) return null;
  return Object.fromEntries([
    ["id", row.id],
    ...ORDER_FIELDS.map((field) => [field, row[orders.columns[field]]]),
  ]);
};

const loadChanges = async (strapi, orderId) => {
  const db = strapi.db.connection;
  const changes = getChangeTables(strapi);
  const c = changes.columns;
  const ids = tableOf(db, changes.link)
    .where(changes.link.order, orderId)
    .select(changes.link.change);
  const rows = await tableOf(db, changes)
    .whereIn("id", ids)
    .orderBy("id")
    .select("id", c.position, c.action, c.reason, c.quantity, c.odId, c.name, c.authorName, c.stockBefore, c.changedAt);
  return rows.map((row) => ({
    id: row.id,
    position: toInteger(row[c.position]),
    action: row[c.action],
    reason: row[c.reason],
    quantity: row[c.quantity],
    odId: row[c.odId],
    name: row[c.name],
    authorName: row[c.authorName],
    stockBefore: row[c.stockBefore],
    changedAt: row[c.changedAt],
  }));
};

const nextFreeRow = (...columns) => Math.max(...columns.map((rows) => rows.length)) + 2;

const blockWrites = (sheet, row, current, blocks) =>
  blocks
    .filter(({ offset, values }) => !sameCells(current.slice(offset), values))
    .map(({ column, values }) => ({ range: writeRange(sheet, column, row, values.length), values: [values] }));

const incomeBlocks = (cells) => [
  { column: "A", offset: 0, values: [cells.date, cells.id] },
  { column: "D", offset: 3, values: [cells.client, cells.items, cells.units, cells.total, cells.status] },
  { column: "P", offset: 15, values: [cells.documentId] },
  { column: "S", offset: 18, values: [cells.cancelReason] },
];

const positionBlocks = (entry) => [
  {
    column: "A",
    offset: 0,
    values: [entry.date, entry.id, entry.name, entry.productId, entry.category, entry.quantity, entry.price, entry.discount],
  },
  { column: "M", offset: 12, values: [entry.key] },
];

const changeValues = (entry) => [
  entry.at,
  entry.orderId,
  entry.position,
  entry.name,
  entry.productId,
  entry.action,
  entry.reason,
  entry.quantity,
  entry.author,
  entry.stockBefore,
  entry.id,
];

const locateIncome = (order, columns) => {
  const index = columns.incomeP.findIndex((row) => cellText(row[0]) === cellText(order.documentId));
  if (index >= 0) {
    return {
      row: index + 2,
      created: false,
      paid: cellText(firstCell(columns.incomeI, index)),
      lastPaid: cellText(firstCell(columns.incomeT, index)),
    };
  }
  return { row: nextFreeRow(columns.incomeB, columns.incomeP), created: true, paid: "", lastPaid: "" };
};

const locatePositions = (strapi, order, positions, columns) => {
  const keyRows = new Map();
  columns.positionsM.forEach((row, index) => {
    const key = cellText(row[0]);
    if (key && !keyRows.has(key)) keyRows.set(key, index + 2);
  });
  const prefix = `${cellText(order.documentId)}:`;
  const hasKeys = [...keyRows.keys()].some((key) => key.startsWith(prefix));
  let adopted = [];
  if (!hasKeys) {
    const legacy = [];
    columns.positionsB.forEach((row, index) => {
      const id = cellText(row[0]);
      if (id !== "" && Number(id) === Number(order.id) && !cellText(firstCell(columns.positionsM, index))) {
        legacy.push(index + 2);
      }
    });
    if (legacy.length === positions.length) adopted = legacy;
    else if (legacy.length) {
      strapi.log.warn(
        `Order report: order ${order.id} has ${legacy.length} unkeyed rows in "${SHEET.positions}" for ${positions.length} positions; appending new rows instead`
      );
    }
  }
  let next = nextFreeRow(columns.positionsB, columns.positionsM);
  return positions.map((entry, index) => {
    const row = keyRows.get(entry.key) ?? adopted[index];
    return row ? { entry, row, created: false } : { entry, row: next++, created: true };
  });
};

const readColumns = async (client) => {
  const [incomeB, incomeI, incomeP, incomeT, positionsB, positionsM, changesB, changesK] = await client.batchGet([
    columnRange(SHEET.income, "B"),
    columnRange(SHEET.income, "I"),
    columnRange(SHEET.income, "P"),
    columnRange(SHEET.income, "T"),
    columnRange(SHEET.positions, "B"),
    columnRange(SHEET.positions, "M"),
    columnRange(SHEET.changes, "B"),
    columnRange(SHEET.changes, "K"),
  ]);
  return { incomeB, incomeI, incomeP, incomeT, positionsB, positionsM, changesB, changesK };
};

const readRows = async (client, income, positions) => {
  const targets = [
    ...(income.created ? [] : [{ target: income, range: `${quoteSheet(SHEET.income)}!A${income.row}:T${income.row}` }]),
    ...positions
      .filter((place) => !place.created)
      .map((place) => ({ target: place, range: `${quoteSheet(SHEET.positions)}!A${place.row}:M${place.row}` })),
  ];
  if (!targets.length) return;
  const rows = await client.batchGet(targets.map(({ range }) => range));
  targets.forEach(({ target }, index) => {
    target.current = rows[index]?.[0] ?? [];
  });
};

const syncLocked = async (strapi, client, orderId) => {
  const order = await loadOrder(strapi, orderId);
  if (!order) return { income: "missing" };
  await ensureLayout(client);
  const view = await loadOrderView(strapi, order.id);
  const changes = await loadChanges(strapi, order.id);
  const columns = await readColumns(client);

  const cells = incomeCells(order);
  const income = locateIncome(order, columns);
  const positions = locatePositions(strapi, order, positionRows(order, view), columns);
  await readRows(client, income, positions);

  const incomeWrites = blockWrites(SHEET.income, income.row, income.current ?? [], incomeBlocks(cells));
  const paid = paidDecision({ status: cells.status, cell: income.paid, lastWritten: income.lastPaid });
  if (paid.write) {
    incomeWrites.push(
      { range: writeRange(SHEET.income, "I", income.row, 1), values: [[paid.value]] },
      { range: writeRange(SHEET.income, "T", income.row, 1), values: [[paid.value]] }
    );
  }

  let positionCount = 0;
  const positionWrites = positions.flatMap((place) => {
    const writes = blockWrites(SHEET.positions, place.row, place.current ?? [], positionBlocks(place.entry));
    if (writes.length) positionCount += 1;
    return writes;
  });

  const known = new Set(columns.changesK.map((row) => cellText(row[0])).filter(Boolean));
  const fresh = changeRows(order, changes).filter((entry) => !known.has(cellText(entry.id)));
  const firstChangeRow = nextFreeRow(columns.changesB, columns.changesK);
  const changeWrites = fresh.map((entry, index) => {
    const values = changeValues(entry);
    return { range: writeRange(SHEET.changes, "A", firstChangeRow + index, values.length), values: [values] };
  });

  const data = [...incomeWrites, ...positionWrites, ...changeWrites];
  if (data.length) await client.batchUpdate(data);
  return {
    income: income.created ? "created" : incomeWrites.length ? "updated" : "unchanged",
    positions: positionCount,
    changes: fresh.length,
  };
};

const syncOrderToSheet = (strapi, client, orderId) =>
  withSheetLock(strapi, () => syncLocked(strapi, client, orderId));

module.exports = { SHEET_LOCK_KEY: LOCK_KEY, syncOrderToSheet, ensureLayout };
