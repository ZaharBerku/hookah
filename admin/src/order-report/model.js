"use strict";

const { parseOrderItems, toInteger } = require("../api/order/utils/order-stock");
const { orderAmounts } = require("../api/order/utils/order-item-changes");
const { ACTIVE, STATUS, REFUND } = require("../api/order/utils/order-domain");
const { REASON_HEADER, ACTION_LABELS } = require("../api/order/utils/order-uk");

const TIME_ZONE = "Europe/Kyiv";
const DAY_MS = 24 * 60 * 60 * 1000;
const SERIAL_EPOCH_MS = Date.UTC(1899, 11, 30);

const CATEGORY_LABELS = {
  hookah: "Кальяни",
  tobacco: "Тютюн",
  coal: "Вугілля",
  accessory: "Аксесуари",
  bong: "Бонги",
  pod: "Под-системи",
};

const PAID = { yes: "Так", no: "Ні", check: "Перевірити", partial: "Частково", refunded: "Повернення" };

const kyivParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const toDate = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const kyivWallClockMs = (date) => {
  const parts = Object.fromEntries(
    kyivParts.formatToParts(date).map(({ type, value }) => [type, Number(value)])
  );
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
};

const dateTimeSerial = (value) => {
  const date = toDate(value);
  if (!date) return "";
  return (kyivWallClockMs(date) - SERIAL_EPOCH_MS) / DAY_MS;
};

const dateSerial = (value) => {
  const serial = dateTimeSerial(value);
  return serial === "" ? "" : Math.floor(serial);
};

const linesOf = (value) => {
  const parsed = parseOrderItems(value);
  return Array.isArray(parsed) ? parsed : [];
};

const quantityOf = (line) => Math.max(toInteger(line?.quantity) ?? 0, 0);

const textOf = (value) =>
  value === null || value === undefined ? "" : String(value);

const clientName = (order) =>
  [order?.name, order?.lastName]
    .map((part) => textOf(part).trim())
    .filter(Boolean)
    .join(" ");

const categoryLabel = (name) => {
  const value = textOf(name);
  return Object.hasOwn(CATEGORY_LABELS, value) ? CATEGORY_LABELS[value] : value;
};

const incomeCells = (order) => {
  const lines = linesOf(order?.order).filter((line) => quantityOf(line) > 0);
  const status = textOf(order?.orderStatus);
  const cancelReason =
    status === STATUS.cancelled && Object.hasOwn(REASON_HEADER, order?.cancelReason ?? "")
      ? REASON_HEADER[order.cancelReason]
      : "";
  return {
    date: dateSerial(order?.createdAt),
    id: order?.id,
    client: clientName(order),
    items: lines.map((line) => `${textOf(line.name)} ×${quantityOf(line)}`).join("; "),
    units: lines.reduce((sum, line) => sum + quantityOf(line), 0),
    total: orderAmounts(lines).amountWithDiscount,
    status,
    documentId: textOf(order?.documentId),
    cancelReason,
    refunded:
      order?.refund === REFUND.partial && status !== STATUS.cancelled ? toInteger(order.refundAmount) ?? "" : "",
  };
};

const positionRows = (order, view) => {
  const original = parseOrderItems(order?.originalItems);
  const base = Array.isArray(original) ? original : linesOf(order?.order);
  const current = linesOf(order?.order);
  const date = dateSerial(order?.createdAt);
  return (view?.positions ?? []).map((entry) => {
    const baseLine = base[entry.position - 1];
    const now = Array.isArray(original)
      ? current.find((line) => toInteger(line?.position) === entry.position)
      : baseLine;
    const odId = toInteger((now ?? baseLine)?.odId);
    return {
      key: `${textOf(order?.documentId)}:${entry.position}`,
      position: entry.position,
      date,
      id: order?.id,
      name: textOf(entry.name),
      productId: odId ?? "",
      category: categoryLabel(baseLine?.category),
      quantity: entry.quantity,
      price: entry.price,
      discount: entry.discount,
    };
  });
};

const discountedUnitPrice = (price, discount) => {
  const listed = Number(price) || 0;
  const cut = Number(discount) || 0;
  return cut ? Math.floor(listed - listed * (cut / 100)) : listed;
};

const marginPercent = ({ price, discount, purchasePrice }) => {
  if (purchasePrice === null || purchasePrice === undefined || purchasePrice === "") return null;
  const cost = Number(purchasePrice);
  const sold = discountedUnitPrice(price, discount);
  if (!Number.isFinite(cost) || cost < 0 || sold <= 0) return null;
  return ((sold - cost) / sold) * 100;
};

const shippedProductIds = (order) =>
  linesOf(order?.order)
    .filter((line) => quantityOf(line) > 0)
    .map((line) => toInteger(line?.odId))
    .filter((id) => id !== null);

const changeRows = (order, changes) =>
  [...(changes ?? [])]
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((change) => ({
      id: change.id,
      at: dateTimeSerial(change.changedAt),
      orderId: order?.id,
      position: change.position,
      name: textOf(change.name),
      productId: toInteger(change.odId) ?? "",
      action: ACTION_LABELS[change.action] ?? textOf(change.action),
      reason: Object.hasOwn(REASON_HEADER, change.reason ?? "")
        ? REASON_HEADER[change.reason]
        : "",
      quantity: quantityOf(change),
      author: textOf(change.authorName),
      stockBefore: toInteger(change.stockBefore) ?? "",
    }));

const partialCash = ({ rows, collected, packing }) => {
  const positions = new Set(collected);
  let cash = 0;
  for (const { position, quantity, price, discount, share } of rows) {
    if (!positions.has(position) || !Number.isFinite(share)) continue;
    const sheetUnitPrice = Math.floor((Number(price) || 0) * (100 - (Number(discount) || 0)) / 100);
    cash += quantity * sheetUnitPrice * share / 100;
  }
  const net = cash - packing;
  return Math.sign(net) * Math.round(Math.abs(net) * 100 + 1e-6) / 100;
};

const desiredPaid = (status, partial) => {
  if (status === STATUS.done) return PAID.yes;
  if (status === STATUS.cancelled) return PAID.no;
  return partial && ACTIVE.includes(status) ? PAID.partial : PAID.check;
};

// What a payment command in Telegram says about the money, or null when it says nothing.
const markedPaid = ({ status, paid, refund }) => {
  if (refund === REFUND.full) return PAID.refunded;
  return (paid || refund === REFUND.partial) && status !== STATUS.cancelled ? PAID.yes : null;
};

const paidDecision = ({ status, cell, lastWritten, partial, live, paid = false, refund = null }) => {
  const marked = markedPaid({ status, paid, refund });
  if (marked) {
    const fresh = textOf(lastWritten).trim() !== marked || textOf(cell).trim() === "";
    return { write: fresh, value: marked };
  }
  if (!live && !partial && ACTIVE.includes(status) && lastWritten === PAID.partial) return { write: false, frozen: true };
  const value = desiredPaid(status, partial);
  const current = textOf(cell).trim();
  const owned = current === "" || current === textOf(lastWritten).trim();
  return { write: owned && current !== value, value };
};

const packingDecision = ({ status, fee, cell, lastWritten }) => {
  const value = fee > 0 && status !== STATUS.cancelled ? fee : "";
  const current = textOf(cell).trim();
  const last = textOf(lastWritten).trim();
  const owned = current === "" || current === last;
  return { write: owned && (current !== textOf(value) || last !== textOf(value)), value };
};

module.exports = {
  marginPercent,
  CATEGORY_LABELS,
  dateSerial,
  dateTimeSerial,
  incomeCells,
  positionRows,
  shippedProductIds,
  changeRows,
  partialCash,
  markedPaid,
  paidDecision,
  packingDecision,
};
