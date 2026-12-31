"use strict";

const { createHash } = require("node:crypto");
const {
  ORDER_UID,
  getTable,
  tableOf,
  toInteger,
  parseOrderItems,
  isStockReserved,
} = require("../api/order/utils/order-stock");
const { lineAmountsKop, packingKopOf } = require("../api/order/utils/order-amounts");
const { PROPOSAL } = require("../customer-account/types");
const { STATUS, REFUND } = require("../order-telegram/texts");
const { TRACKING, SHIPMENTS } = require("../order-tracking/store");

const PAGE_SIZE = 5;
const TIME_ZONE = "Europe/Kyiv";
const STAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.US';
const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ID = 2147483647;

const DISPOSITION = { draft: "draft", skip: "skip", review: "review" };

const ORDER_REASON = {
  processing: "processing",
  cancelled: "cancelled",
  shipped: "shipped",
  done: "done",
  refundFull: "refund-full",
  notFound: "not-found",
  refundPartial: "refund-partial",
  shipmentRegistered: "shipment-registered",
  statusUnknown: "status-unknown",
  linesInvalid: "lines-invalid",
  noLines: "no-lines",
  packingPending: "packing-pending",
  changed: "changed",
  confirmationUndated: "confirmation-undated",
};

const SKIPPED_STATUS = new Map([
  [STATUS.cancelled, ORDER_REASON.cancelled],
  [STATUS.shipped, ORDER_REASON.shipped],
  [STATUS.done, ORDER_REASON.done],
]);

class SelectionError extends Error {
  constructor(code) {
    super(`Invalid procurement order selection: ${code}`);
    this.name = "SelectionError";
    this.code = code;
  }
}

const isId = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_ID;

const hasOnly = (value, keys) =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => key in value);

const isStamp = (value) => {
  if (typeof value !== "string" || !STAMP_PATTERN.test(value)) return false;
  const instant = new Date(`${value.slice(0, 23)}Z`);
  return !Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 23) === value.slice(0, 23);
};

const CURSORS = {
  today: (cursor) =>
    hasOnly(cursor, ["kind", "day", "afterConfirmedAt", "afterId"]) &&
    typeof cursor.day === "string" && DAY_PATTERN.test(cursor.day) &&
    isStamp(cursor.afterConfirmedAt) && isId(cursor.afterId),
  undated: (cursor) => hasOnly(cursor, ["kind", "afterId"]) && isId(cursor.afterId),
};

const readCursor = (selection, kind) => {
  const { cursor } = selection;
  if (cursor === undefined) return null;
  if (cursor?.kind !== kind || !CURSORS[kind](cursor)) throw new SelectionError("cursor");
  return cursor;
};

const readSelection = (selection) => {
  const chosen = ["orderId", "confirmedToday", "confirmedUndated"].filter(
    (key) => selection?.[key] !== undefined
  );
  if (chosen.length !== 1) throw new SelectionError("selection");
  const [mode] = chosen;
  if (mode === "orderId") {
    if (!isId(selection.orderId)) throw new SelectionError("selection");
    if (selection.cursor !== undefined) throw new SelectionError("cursor");
    return { mode, orderId: selection.orderId };
  }
  if (selection[mode] !== true) throw new SelectionError("selection");
  return { mode, cursor: readCursor(selection, mode === "confirmedToday" ? "today" : "undated") };
};

const getOrderTable = (strapi) =>
  getTable(strapi, ORDER_UID, [
    "documentId",
    "revision",
    "orderStatus",
    "statusChangedAt",
    "refund",
    "stockReserved",
    "order",
    "originalItems",
    "updatedAt",
  ]);

const pendingCompositionRevision = (strapi, db, orders) => {
  const proposals = getTable(strapi, PROPOSAL, ["orderDocumentId", "revision", "state", "payload"]);
  const { columns } = proposals;
  return tableOf(db, proposals)
    .select(columns.revision)
    .whereColumn(columns.orderDocumentId, `${orders.name}.${orders.columns.documentId}`)
    .whereColumn(columns.revision, `${orders.name}.${orders.columns.revision}`)
    .where(columns.state, "pending")
    .whereIn(db.raw("?? #>> '{command,kind}'", [columns.payload]), ["add", "remove", "restore"])
    .limit(1)
    .as("pending_composition_revision");
};

const selectFacts = (strapi, db, orders, withItems) => {
  const { columns } = orders;
  const query = tableOf(db, orders).select(
    "id",
    columns.orderStatus,
    columns.statusChangedAt,
    columns.refund,
    columns.stockReserved,
    db.raw("to_char(??, ?) as changed_stamp", [columns.statusChangedAt, STAMP_FORMAT]),
    db.raw("to_char(??, ?) as updated_stamp", [columns.updatedAt, STAMP_FORMAT]),
    db.raw("md5(??::text) as items_hash", [columns.order]),
    db.raw("md5(??::text) as original_hash", [columns.originalItems]),
    pendingCompositionRevision(strapi, db, orders),
    db.raw("exists (select 1 from ?? where ??.order_id = ??.id) as has_shipment", [
      SHIPMENTS,
      SHIPMENTS,
      orders.name,
    ]),
    db.raw("(select version from ?? where ??.order_id = ??.id) as tracking_version", [
      TRACKING,
      TRACKING,
      orders.name,
    ])
  );
  return withItems ? query.select(columns.order, columns.originalItems) : query;
};

const revisionOf = (row, { columns }) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        row.updated_stamp,
        row[columns.orderStatus],
        row.changed_stamp,
        row[columns.refund],
        row[columns.stockReserved],
        row.items_hash,
        row.original_hash,
        row.pending_composition_revision,
        row.has_shipment === true,
        row.tracking_version,
      ])
    )
    .digest("hex");

const readRevisions = async (strapi, db, orderIds) => {
  const orders = getOrderTable(strapi);
  const rows = await selectFacts(strapi, db, orders, false).whereIn("id", orderIds);
  return new Map(rows.map((row) => [row.id, revisionOf(row, orders)]));
};

const DIGITS = /^\d+$/;

const readInteger = (value) => {
  const number = typeof value === "string" && DIGITS.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) ? number : null;
};

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isKop = (value) => Number.isSafeInteger(value) && value >= 0;
// An object or a list is no amount: it is refused before a conversion can throw on it or take it for a number.
const isContainer = (value) => value !== null && typeof value === "object";

const UNREADABLE = Symbol("unreadable");

const readOdId = (value) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return isId(value) ? value : UNREADABLE;
  const digits = value.trim();
  if (!digits) return null;
  const number = DIGITS.test(digits) ? Number(digits) : null;
  return isId(number) ? number : UNREADABLE;
};

const readCompositeId = (value) => {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" ? value : UNREADABLE;
};

const readIdentity = (item) => {
  const odId = readOdId(item.odId);
  const compositeId = readCompositeId(item.compositeId);
  // One readable key must not identify a line whose other supplied key is unreadable.
  if (odId === UNREADABLE || compositeId === UNREADABLE) return { odId: null, compositeId: null };
  return { odId, compositeId };
};

const listOf = (value) => {
  const parsed = parseOrderItems(value);
  return Array.isArray(parsed) ? parsed : null;
};

const readStored = (value) => {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const readLines = (row, { columns }) => {
  const invalid = { problem: ORDER_REASON.linesInvalid };
  const current = listOf(row[columns.order]);
  if (!current) return invalid;
  const original = readStored(row[columns.originalItems]);
  if (original !== null && !Array.isArray(original)) return invalid;
  const taken = new Set();
  const lines = [];
  for (const [index, item] of current.entries()) {
    if (!isRecord(item)) return invalid;
    const position = original ? toInteger(item.position) : index + 1;
    if (position === null || position < 1 || taken.has(position)) return invalid;
    if (original && !isRecord(original[position - 1])) return invalid;
    taken.add(position);
    const quantity = readInteger(item.quantity);
    if (quantity === null || quantity < 0) return invalid;
    if (quantity === 0) continue;
    const promo = item.promoPricing;
    const atCost = promo?.status === "cost";
    // A line sold at cost takes no discount, so only its price is read.
    if (isContainer(item.price) || (!atCost && isContainer(item.discount))) return invalid;
    const revenueKop = lineAmountsKop(item).totalKop;
    if (!isKop(revenueKop)) return invalid;
    // Only the first packing charge counts, but every stored charge must be readable.
    if (atCost) {
      const packingKop = promo.packingKop;
      if (isContainer(packingKop)) return invalid;
      if (packingKop > 0 && !isKop(packingKop)) return invalid;
    }
    lines.push({
      position,
      ...readIdentity(item),
      name: typeof item.name === "string" ? item.name : null,
      quantity,
      revenueKop,
    });
  }
  if (!lines.length) return { problem: ORDER_REASON.noLines };
  lines.sort((a, b) => a.position - b.position);
  if (current.some((item) => item.packingPending === true && item.quantity > 0)) {
    return { lines, problem: ORDER_REASON.packingPending };
  }
  // The agreed packing charge applies once to the order, outside line revenue.
  const buyerPackingKop = packingKopOf(current);
  if (!isKop(buyerPackingKop)) return invalid;
  return { lines, buyerPackingKop };
};

const decide = (row, { columns }, problem) => {
  const status = row[columns.orderStatus];
  const refund = row[columns.refund];
  if (SKIPPED_STATUS.has(status)) return [DISPOSITION.skip, SKIPPED_STATUS.get(status)];
  if (refund === REFUND.full) return [DISPOSITION.skip, ORDER_REASON.refundFull];
  if (status !== STATUS.confirmed && status !== STATUS.processing) {
    return [DISPOSITION.review, ORDER_REASON.statusUnknown];
  }
  if (refund !== null && refund !== undefined) return [DISPOSITION.review, ORDER_REASON.refundPartial];
  if (row.has_shipment === true) return [DISPOSITION.review, ORDER_REASON.shipmentRegistered];
  if (problem) return [DISPOSITION.review, problem];
  return [DISPOSITION.draft, status === STATUS.processing ? ORDER_REASON.processing : null];
};

const toOrder = (row, orders) => {
  const { columns } = orders;
  const { lines = [], problem, buyerPackingKop = null } = readLines(row, orders);
  const [disposition, reason] = decide(row, orders, problem);
  const changedAt = row[columns.statusChangedAt];
  return {
    orderId: row.id,
    status: row[columns.orderStatus] ?? null,
    statusChangedAt: changedAt ? new Date(changedAt).toISOString() : null,
    disposition,
    reason,
    ...(row.pending_composition_revision != null && { compositionPending: true }),
    reserved: isStockReserved(row, orders),
    lines: disposition === DISPOSITION.skip ? [] : lines,
    buyerPackingKop: disposition === DISPOSITION.skip ? null : buyerPackingKop,
    revision: revisionOf(row, orders),
  };
};

const missingOrder = (orderId) => ({
  orderId,
  status: null,
  statusChangedAt: null,
  disposition: DISPOSITION.skip,
  reason: ORDER_REASON.notFound,
  reserved: null,
  lines: [],
  buyerPackingKop: null,
  revision: null,
});

const undatedConfirmed = (trx, orders) =>
  tableOf(trx, orders)
    .where(orders.columns.orderStatus, STATUS.confirmed)
    .whereNull(orders.columns.statusChangedAt);

const countUndated = async (trx, orders) => {
  const [{ count }] = await undatedConfirmed(trx, orders).count({ count: "*" });
  return Number(count);
};

const takePage = (rows) => ({
  page: rows.slice(0, PAGE_SIZE),
  last: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1] : null,
});

const readKyivDay = async (trx, now) => {
  const { rows } = await trx.raw(
    `select to_char(midnight, 'YYYY-MM-DD') as day,
            midnight at time zone '${TIME_ZONE}' as starts_at,
            (midnight + interval '1 day') at time zone '${TIME_ZONE}' as ends_at
       from (select date_trunc('day', ?::timestamptz at time zone '${TIME_ZONE}') as midnight) as clock`,
    [now]
  );
  return rows[0];
};

const loadToday = async (strapi, trx, cursor, now) => {
  const orders = getOrderTable(strapi);
  const { columns } = orders;
  const { day, starts_at: startsAt, ends_at: endsAt } = await readKyivDay(trx, now);
  if (cursor && cursor.day !== day) throw new SelectionError("cursor-expired");
  // The bounds travel through the driver like the values Strapi stores in this column.
  const query = selectFacts(strapi, trx, orders, true)
    .where(columns.orderStatus, STATUS.confirmed)
    .where(columns.statusChangedAt, ">=", startsAt)
    .where(columns.statusChangedAt, "<", endsAt)
    .orderBy([{ column: columns.statusChangedAt }, { column: "id" }])
    .limit(PAGE_SIZE + 1);
  if (cursor) {
    query.whereRaw("(??, ??) > (?::timestamp, ?::integer)", [
      columns.statusChangedAt,
      "id",
      cursor.afterConfirmedAt,
      cursor.afterId,
    ]);
  }
  const { page, last } = takePage(await query);
  return {
    orders: page.map((row) => toOrder(row, orders)),
    undatedCount: await countUndated(trx, orders),
    undated: [],
    nextCursor: last && { kind: "today", day, afterConfirmedAt: last.changed_stamp, afterId: last.id },
  };
};

const loadUndated = async (strapi, trx, cursor) => {
  const orders = getOrderTable(strapi);
  const query = undatedConfirmed(trx, orders)
    .orderBy("id")
    .limit(PAGE_SIZE + 1)
    .select("id", orders.columns.orderStatus);
  if (cursor) query.where("id", ">", cursor.afterId);
  const { page, last } = takePage(await query);
  return {
    orders: [],
    undatedCount: await countUndated(trx, orders),
    undated: page.map((row) => ({
      orderId: row.id,
      status: row[orders.columns.orderStatus],
      reason: ORDER_REASON.confirmationUndated,
    })),
    nextCursor: last && { kind: "undated", afterId: last.id },
  };
};

const loadOne = async (strapi, trx, orderId) => {
  const orders = getOrderTable(strapi);
  const row = await selectFacts(strapi, trx, orders, true).where("id", orderId).first();
  return {
    orders: [row ? toOrder(row, orders) : missingOrder(orderId)],
    undatedCount: null,
    undated: [],
    nextCursor: null,
  };
};

const loadOrders = async (strapi, trx, selection, now) => {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("A valid calculation time is required");
  }
  const { mode, orderId, cursor } = readSelection(selection);
  if (mode === "orderId") return loadOne(strapi, trx, orderId);
  if (mode === "confirmedUndated") return loadUndated(strapi, trx, cursor);
  return loadToday(strapi, trx, cursor, now);
};

module.exports = {
  PAGE_SIZE,
  DISPOSITION,
  ORDER_REASON,
  SelectionError,
  loadOrders,
  readRevisions,
};
