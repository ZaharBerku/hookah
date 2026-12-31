"use strict";

const { SHIPPING_FIELDS } = require("../order-portal/recipient");

const { getTable, tableOf, toInteger } = require("../api/order/utils/order-stock");
const { getChangeTables } = require("../api/order/utils/order-change-log");
const { loadOrderView } = require("../api/order/utils/order-item-changes");
const { ACTIVE } = require("../order-tracking/store");
const { collectedPositions } = require("../order-tracking/collected");
const {
  dateSerial, incomeCells, marginPercent, packingRow, positionRows, shippedProductIds, changeRows, markedPaid, paidDecision, packingDecision, partialCash,
} = require("./model");
const { readOrderReportConfig } = require("./settings");
const { shipsFromKalyanchik } = require("./suppliers");
const { reportSale, positionValues, salePayment, saleValues } = require("./priced-sale");
const { SHEET, pricingLayout, columnIndex, ensureLayout, ensureRows, forgetLayout, quoteSheet, writeRange } = require("./layout");

const ORDER_UID = "api::order.order";
const PRODUCT_UID = "api::product.product";
const LOCK_KEY = 815_200_517;
const ORDER_FIELDS = [
  "documentId",
  "createdAt",
  "checkoutVersion", "contentRevision", "revision",
  ...SHIPPING_FIELDS,
  "order",
  "originalItems",
  "orderStatus",
  "cancelReason",
  "promocode",
  "promocodeDiscount",
  "paid",
  "refund",
  "refundAmount",
  "deliveryLoss",
  "deliveryLossChangedAt",
];

const cellText = (value) => (value === undefined || value === null ? "" : String(value).trim());
const cellValue = (value) => (typeof value === "string" ? value.trim() : value ?? "");
const sameCells = (current = [], desired) =>
  desired.every((value, index) => cellValue(current[index]) === cellValue(value));

let queue = Promise.resolve();

// One sync per process waits for the database lock, and all its reads run on the lock transaction,
// so a sync holds a single pool connection and never asks for another while Google calls are pending.
const withSheetLock = (strapi, work) => {
  const locked = () => {
    if (strapi.db.dialect.client !== "postgres") return work(strapi.db.connection);
    return strapi.db.connection.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(?)", [LOCK_KEY]);
      return work(trx);
    });
  };
  const run = queue.then(locked);
  queue = run.catch(() => {});
  return run;
};

const loadOrder = async (strapi, db, orderId) => {
  const orders = getTable(strapi, ORDER_UID, ORDER_FIELDS);
  const row = await tableOf(db, orders)
    .where("id", orderId)
    .first("id", ...Object.values(orders.columns));
  if (!row) return null;
  return Object.fromEntries([
    ["id", row.id],
    ...ORDER_FIELDS.map((field) => [field, row[orders.columns[field]]]),
  ]);
};

// Draft rows hold the value the admin panel shows, so they win over published ones.
const loadPurchasePrices = async (strapi, db, productIds) => {
  const ids = [...new Set(productIds.filter((id) => Number.isInteger(id) && id > 0))];
  const prices = new Map();
  if (ids.length === 0) return prices;
  const products = getTable(strapi, PRODUCT_UID, ["odId", "purchasePrice", "publishedAt"]);
  const { odId, purchasePrice, publishedAt } = products.columns;
  const rows = await tableOf(db, products)
    .whereIn(odId, ids)
    .whereNotNull(purchasePrice)
    .orderByRaw("?? is null, id", [publishedAt])
    .select(odId, purchasePrice);
  for (const row of rows) prices.set(Number(row[odId]), Number(row[purchasePrice]));
  return prices;
};

const loadChanges = async (strapi, db, orderId) => {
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

const blockWrites = (sheet, row, current, blocks) =>
  blocks
    .filter(({ offset, values }) => !sameCells(current.slice(offset), values))
    .map(({ column, values }) => ({ range: writeRange(sheet, column, row, values.length), values: [values] }));

const lossBlocks = (cells) => [
  { column: "A", offset: 0, values: [cells.date, cells.id] },
  { column: "P", offset: 15, values: [cells.documentId] },
  { column: "Y", offset: columnIndex("Y"), values: [cells.deliveryLoss] },
];

const incomeBlocks = (cells, sale) => [
  ...lossBlocks(cells),
  { column: "D", offset: 3, values: [cells.client, cells.items, cells.units, cells.total, cells.status] },
  { column: "S", offset: 18, values: [cells.cancelReason] },
  ...(!sale ? [{ column: "X", offset: 23, values: [cells.refunded] }] : []),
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

const SCANNED_BLOCKS = {
  [SHEET.income]: [["A", "B"], ["D", "M"], ["P", "P"], ["S", "Y"]],
  [SHEET.positions]: [["A", "H"], ["J", "J"], ["M", "M"]],
  [SHEET.changes]: [["A", "K"]],
};

// Reads every column people or the sync fill (never the array-formula ones) and rebuilds rows from row 2 on.
const readSheets = async (client, grids, sale) => {
  const requests = [];
  for (const [sheet, blocks] of Object.entries(SCANNED_BLOCKS)) {
    if (grids.get(sheet).rowCount < 2) continue;
    if (sale?.deferred && sheet !== SHEET.income) continue;
    const extra = sale && sheet === SHEET.income ? [["Z", "AG"]] : sale && sheet === SHEET.positions ? [["N", "P"]] : [];
    for (const [start, end] of [...blocks, ...extra]) {
      requests.push({ sheet, start: columnIndex(start), range: `${quoteSheet(sheet)}!${start}2:${end}` });
    }
  }
  const results = requests.length ? await client.batchGet(requests.map(({ range }) => range)) : [];
  const sheets = Object.fromEntries(Object.keys(SCANNED_BLOCKS).map((sheet) => [sheet, []]));
  requests.forEach(({ sheet, start }, index) => {
    const rows = sheets[sheet];
    (results[index] ?? []).forEach((cells, offset) => {
      rows[offset] ??= [];
      (cells ?? []).forEach((value, column) => {
        rows[offset][start + column] = value;
      });
    });
  });
  for (const rows of Object.values(sheets)) {
    for (let index = 0; index < rows.length; index += 1) rows[index] ??= [];
  }
  return sheets;
};

const INCOME = { date: columnIndex("A"), orderId: columnIndex("B"), paid: columnIndex("I"), documentId: columnIndex("P"), lastPaid: columnIndex("T"), packing: columnIndex("U"), lastPacking: columnIndex("V") };
const POSITION = {
  orderId: columnIndex("B"),
  name: columnIndex("C"),
  productId: columnIndex("D"),
  quantity: columnIndex("F"),
  share: columnIndex("J"),
  key: columnIndex("M"),
};

const sameOrderId = (value, order) => cellText(value) !== "" && Number(cellText(value)) === Number(order.id);

const locateIncome = (order, rows) => {
  let index = rows.findIndex((row) => cellText(row[INCOME.documentId]) === cellText(order.documentId));
  if (index < 0) {
    const date = dateSerial(order.createdAt);
    index = rows.findIndex(
      (row) =>
        sameOrderId(row[INCOME.orderId], order) &&
        !cellText(row[INCOME.documentId]) &&
        Number(cellText(row[INCOME.date])) === date
    );
  }
  if (index < 0) return { row: rows.length + 2, created: true, current: [], paid: "", lastPaid: "", packing: "", lastPacking: "" };
  const current = rows[index];
  return {
    row: index + 2,
    created: false,
    current,
    paid: cellText(current[INCOME.paid]),
    lastPaid: cellText(current[INCOME.lastPaid]),
    packing: cellText(current[INCOME.packing]),
    lastPacking: cellText(current[INCOME.lastPacking]),
  };
};

const sameProduct = (cells, entry) => {
  const productId = cellText(cells[POSITION.productId]);
  if (productId !== "") return cellText(entry.productId) !== "" && Number(productId) === Number(entry.productId);
  return cellText(cells[POSITION.name]) === cellText(entry.name);
};

const sameQuantity = (cells, entry) => Number(cellText(cells[POSITION.quantity])) === Number(entry.quantity);

const matchLegacy = (positions, legacy) => {
  const used = new Set();
  const matched = positions.map(() => undefined);
  const take = (fits) =>
    positions.forEach((entry, index) => {
      if (entry.position === "packing" || matched[index] !== undefined) return;
      const found = legacy.find(
        (candidate) => !used.has(candidate.row) && sameProduct(candidate.cells, entry) && fits(candidate.cells, entry)
      );
      if (!found) return;
      used.add(found.row);
      matched[index] = found.row;
    });
  take(sameQuantity);
  take(() => true);
  return { matched, unmatched: legacy.filter(({ row }) => !used.has(row)).map(({ row }) => row) };
};

const locatePositions = (strapi, order, positions, rows, sale) => {
  const keyRows = new Map();
  rows.forEach((cells, index) => {
    const key = cellText(cells[POSITION.key]);
    if (key && !keyRows.has(key)) keyRows.set(key, index + 2);
  });
  const prefix = `${cellText(order.documentId)}:`;
  if (sale && !sale.money.packingKop && keyRows.has(prefix + "packing")) {
    positions = positions.concat(packingRow(order, 0));
  }
  const hasKeys = [...keyRows.keys()].some((key) => key.startsWith(prefix));
  let adopted = [];
  if (!hasKeys) {
    const legacy = rows
      .map((cells, index) => ({ cells, row: index + 2 }))
      .filter(({ cells }) => sameOrderId(cells[POSITION.orderId], order) && !cellText(cells[POSITION.key]));
    const { matched, unmatched } = matchLegacy(positions, legacy);
    adopted = matched;
    if (unmatched.length) {
      strapi.log.warn(
        `Order report: order ${order.id} has unkeyed rows in "${SHEET.positions}" that match none of its positions: rows ${unmatched.join(", ")}`
      );
    }
  }
  let next = rows.length + 2;
  return positions.map((entry, index) => {
    const row = keyRows.get(entry.key) ?? adopted[index];
    return row
      ? { entry, row, created: false, current: rows[row - 2] }
      : { entry, row: next++, created: true, current: [] };
  });
};

const syncLocked = async (strapi, client, {
  order, entries, changes, sale, purchasePrices, packingFee, live, collected, chargePacking,
}) => {
  const grids = sale ? await pricingLayout(client, strapi.config.get("order-report.pricingLayout")) : await ensureLayout(client);
  const sheets = await readSheets(client, grids, sale);

  const cells = incomeCells(order);
  const income = locateIncome(order, sheets[SHEET.income]);
  if (sale?.deferred) {
    if (income.created && !cells.deliveryLoss) return { income: "deferred" };
    const writes = blockWrites(SHEET.income, income.row, income.current, lossBlocks(cells));
    if (writes.length) {
      await ensureRows(client, grids, SHEET.income, income.row);
      await client.batchUpdate(writes);
    }
    return { income: income.created ? "created" : writes.length ? "updated" : "unchanged", positions: 0, changes: 0 };
  }
  if (sale) cells.total = sale.money.totalKop === null ? "" : sale.money.totalKop / 100;
  const positions = locatePositions(strapi, order, entries, sheets[SHEET.positions], sale);

  const incomeWrites = blockWrites(SHEET.income, income.row, income.current, incomeBlocks(cells, sale));
  const payment = { status: cells.status, paid: Boolean(order.paid), refund: order.refund };
  const partial = collected.length > 0 && (sale ? sale.totals.paidKop > sale.totals.adjustmentKop : !markedPaid(payment));
  const paid = sale ? salePayment(order, sale, income, partial) : paidDecision({ ...payment, cell: income.paid, lastWritten: income.lastPaid, partial, live });
  if (paid.write) {
    incomeWrites.push({ range: writeRange(SHEET.income, "I", income.row, 1), values: [[paid.value]] });
    if (income.lastPaid !== paid.value) {
      incomeWrites.push({ range: writeRange(SHEET.income, "T", income.row, 1), values: [[paid.value]] });
    }
  }

  const packing = packingDecision({ status: cells.status, fee: packingFee, cell: income.packing, lastWritten: income.lastPacking });
  if (packing.write) {
    incomeWrites.push({ range: writeRange(SHEET.income, "U", income.row, 2), values: [[packing.value, packing.value]] });
  }

  const cashRows = [];
  let positionCount = 0;
  const positionWrites = positions.flatMap((place) => {
    const writes = blockWrites(SHEET.positions, place.row, place.current, positionBlocks(place.entry));
    let share = cellValue(place.current[POSITION.share]);
    if (sale) {
      const exact = positionValues(sale, place.entry, share, cellValue(place.current[columnIndex("P")]));
      writes.push(...blockWrites(SHEET.positions, place.row, place.current, [
        { column: "J", offset: POSITION.share, values: [exact.share] },
        { column: "N", offset: columnIndex("N"), values: exact.values },
      ]));
    } else if (share === "") {
      share = marginPercent({ ...place.entry, purchasePrice: purchasePrices.get(Number(place.entry.productId)) });
      if (share !== null) writes.push({ range: writeRange(SHEET.positions, "J", place.row, 1), values: [[share]] });
    }
    if (partial && !sale) cashRows.push({ ...place.entry, share });
    if (writes.length) positionCount += 1;
    return writes;
  });

  if (!paid.frozen) {
    const fee = Number(packing.write ? packing.value : income.packing);
    const cash = partial && !sale ? partialCash({
      rows: cashRows, collected, packing: chargePacking && Number.isFinite(fee) ? fee : 0,
    }) : "";
    const amounts = sale && saleValues(order, sale, partial ? collected : [], fee);
    incomeWrites.push(...blockWrites(SHEET.income, income.row, income.current, [
      { column: "W", offset: columnIndex("W"), values: sale ? amounts.settlement : [cash] },
      ...(sale ? [{ column: "Z", offset: columnIndex("Z"), values: amounts.pricing }] : []),
    ]));
  }

  const changeSheet = sheets[SHEET.changes];
  const known = new Set(changeSheet.map((row) => cellText(row[columnIndex("K")])).filter(Boolean));
  const fresh = changeRows(order, changes).filter((entry) => !known.has(cellText(entry.id)));
  const firstChangeRow = changeSheet.length + 2;
  const changeWrites = fresh.map((entry, index) => {
    const values = changeValues(entry);
    return { range: writeRange(SHEET.changes, "A", firstChangeRow + index, values.length), values: [values] };
  });

  const data = [...incomeWrites, ...positionWrites, ...changeWrites];
  if (data.length) {
    const lastRows = {
      [SHEET.income]: incomeWrites.length ? income.row : 0,
      [SHEET.positions]: Math.max(0, ...positions.map((place) => place.row)),
      [SHEET.changes]: fresh.length ? firstChangeRow + fresh.length - 1 : 0,
    };
    for (const [sheet, lastRow] of Object.entries(lastRows)) await ensureRows(client, grids, sheet, lastRow);
    await client.batchUpdate(data);
  }
  return {
    income: income.created ? "created" : incomeWrites.length ? "updated" : "unchanged",
    positions: positionCount,
    changes: fresh.length,
  };
};

const syncOrderToSheet = (strapi, client, orderId) =>
  withSheetLock(strapi, async (db) => {
    const order = await loadOrder(strapi, db, orderId);
    if (!order) return { income: "missing" };
    const sale = await reportSale(strapi, db, order);
    const sync = (details) => syncLocked(strapi, client, { order, sale, ...details }).catch((error) => {
      forgetLayout(client);
      throw error;
    });
    if (sale?.deferred) {
      if (!order.deliveryLoss && !order.deliveryLossChangedAt) return { income: "deferred" };
      return sync();
    }
    const view = await loadOrderView(strapi, order.id, db);
    const changes = await loadChanges(strapi, db, order.id);
    const entries = positionRows(order, view, sale?.money);
    const products = entries.filter((entry) => entry.position !== "packing");
    const productIds = products.filter((entry) => entry.promoPricing?.status !== "cost").map((entry) => Number(entry.productId));
    const purchasePrices = sale ? null : await loadPurchasePrices(strapi, db, productIds);
    const { packingFee: fee } = readOrderReportConfig(strapi);
    const packingFee = sale ? sale.portion.storePackingKop / 100 : fee > 0 && (await shipsFromKalyanchik(strapi, db, shippedProductIds(order))) ? fee : 0;
    const { live, positions, received: parcels } = await collectedPositions(strapi, db, order, sale?.payments, sale?.privateTerms.parcels);
    if (parcels) sale.received = parcels;
    const confirmed = new Set(live || sale ? positions : []);
    const received = ACTIVE.includes(order.orderStatus) || sale?.money.awaitingPaymentVerification
      ? products.filter((entry) => entry.quantity > 0 && confirmed.has(entry.position)) : [];
    const collected = received.map((entry) => entry.position);
    const chargePacking = !sale && await shipsFromKalyanchik(strapi, db, received.map((entry) => entry.productId));
    return sync({ entries, changes, purchasePrices, packingFee, live, collected, chargePacking });
  });

module.exports = { SHEET_LOCK_KEY: LOCK_KEY, syncOrderToSheet, ensureLayout };
