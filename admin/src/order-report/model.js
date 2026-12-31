"use strict";

const { paymentTotals, kop } = require("../order-portal/settlement");
const { measuredExpense } = require("../order-portal/packing");
const { salePortion } = require("../order-portal/portion");
const { parseOrderItems, toInteger } = require("../api/order/utils/order-stock");
const { lineAmountsKop, orderAmounts, packingKopOf } = require("../api/order/utils/order-amounts");
const { ACTIVE, STATUS, REFUND } = require("../api/order/utils/order-domain");
const { REASON_HEADER, ACTION_LABELS, PACKING } = require("../api/order/utils/order-uk");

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
  const deliveryLoss = toInteger(order?.deliveryLoss);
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
    deliveryLoss: deliveryLoss > 0 ? deliveryLoss : "",
  };
};

const packingRow = (order, rate, currentRate = rate) => ({
  key: `${textOf(order.documentId)}:packing`,
  position: "packing",
  date: dateSerial(order.createdAt),
  id: order.id,
  name: PACKING,
  productId: "",
  category: "",
  quantity: order.orderStatus !== STATUS.cancelled && currentRate > 0 ? 1 : 0,
  price: rate / 100,
  discount: 0,
});

const positionRows = (order, view, money) => {
  const original = parseOrderItems(order?.originalItems);
  const base = Array.isArray(original) ? original : linesOf(order?.order);
  const current = linesOf(order?.order);
  const date = dateSerial(order?.createdAt);
  const rows = (view?.positions ?? []).map((entry) => {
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
      price: now?.salePricing ? now.price : entry.price,
      discount: now?.salePricing ? now.discount : entry.discount,
      ...(baseLine?.promoPricing && { promoPricing: baseLine.promoPricing }),
    };
  });
  const rate = money ? money.packingKop : packingKopOf(base);
  if (rate) rows.push(packingRow(order, rate, money ? rate : packingKopOf(current)));
  return rows;
};

const discountedUnitPrice = (price, discount) => {
  const listed = Number(price) || 0;
  const cut = Number(discount) || 0;
  return cut ? Math.floor(listed - listed * (cut / 100)) : listed;
};

const marginPercent = ({ price, discount, purchasePrice, position, promoPricing }) => {
  if (position === "packing") return 100;
  if (promoPricing?.status === "cost") return 0;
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

const cashLineKop = (row) => {
  if (row.promoPricing?.status === "cost") return lineAmountsKop(row).totalKop;
  if (row.position === "packing") return row.quantity * Math.round(row.price * 100);
  const sheetUnitPrice = Math.floor((Number(row.price) || 0) * (100 - (Number(row.discount) || 0)) / 100);
  return row.quantity * sheetUnitPrice * 100;
};

const partialCash = ({ rows, collected, packing }) => {
  const positions = new Set(collected);
  const compensated = packingKopOf(rows.filter((row) => positions.has(row.position))) > 0;
  if (compensated) positions.add("packing");
  let cashKop = 0;
  for (const row of rows) {
    const { position, share } = row;
    if (!positions.has(position) || !Number.isFinite(share)) continue;
    cashKop += cashLineKop(row) * share / 100;
  }
  const netKop = cashKop - packing * 100;
  return Math.sign(netKop) * Math.round(Math.abs(netKop) + 1e-6) / 100;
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

function awaitingPacking({ quote, privateTerms }) {
  if (!kop(quote.goodsKop) || !quote.lines?.length) return false;
  const terms = new Map(privateTerms.lines.map((line) => [line.lineId, line.compositeId]));
  let total = 0;
  for (const { lineId, compositeId, quantity, lineKop } of quote.lines) {
    if (!kop(lineKop) || !kop(quantity) || !quantity || terms.get(lineId) !== compositeId || !terms.delete(lineId)) return false;
    total += lineKop;
  }
  if (total !== quote.goodsKop) return false;
  if (quote.packingState === "unknown") return quote.packingKop === null && quote.totalKop === null;
  return quote.packingState === "estimated" && kop(quote.packingKop) && kop(quote.totalKop) &&
    quote.totalKop === total + quote.packingKop;
}

function reportPortion(order, sale, received) {
  const portion = salePortion(sale, received);
  if (portion) return portion;
  if (!awaitingPacking(sale)) throw new Error("Order price is pending approval");
  if (order.orderStatus !== STATUS.cancelled) return null;
  const { quote, privateTerms } = sale;
  return {
    lines: quote.lines, totalKop: null, packingKop: null,
    storePackingKop: measuredExpense(privateTerms, true) ?? null,
  };
}

function buildReportAmounts(order, snapshot, received, payments = [], overrides = {}) {
  const part = reportPortion(order, snapshot, received);
  const paid = paymentTotals(payments);
  const pending = { revenueKop: null, goodsCostKop: null, packingCostKop: paid.packingCostKop, netKop: null };
  if (!part) return pending;
  const cancelled = order.orderStatus === STATUS.cancelled;
  if (cancelled && part.totalKop === null) {
    const packingCostKop = part.storePackingKop ?? paid.packingCostKop;
    return { revenueKop: 0, goodsCostKop: 0, packingCostKop, netKop: packingCostKop === null ? null : 0 - packingCostKop };
  }
  const goodsCostKop = cancelled ? 0 : part.lines.reduce((sum, line) =>
    sum === null || !kop(line.purchaseKop) || !line.purchaseKop ? null : sum + line.purchaseKop * line.quantity, 0);
  const charged = received == null || part.storePackingKop || part.packingKop;
  const packingCostKop = snapshot.privateTerms.parcels ? part.storePackingKop :
    charged ? paid.packingCostKop ?? (cancelled ? 0 : overrides.packingKop ?? part.storePackingKop) : 0;
  // A return made before a price cut can already cover part of the difference.
  const creditKop = Math.max(paid.adjustmentKop, paid.paidKop - snapshot.quote.totalKop);
  const returnsKop = Math.max(0, paid.refundedKop - creditKop);
  const revenueKop = cancelled ? 0 : part.totalKop - returnsKop;
  let netKop = goodsCostKop === null ? null : revenueKop - goodsCostKop - packingCostKop;
  if (!cancelled && overrides.shares?.size) {
    const margin = part.lines.reduce((sum, line) => {
      if (sum === null) return null;
      if (overrides.shares.has(line.lineId)) {
        const manual = overrides.shares.get(line.lineId);
        return manual === null ? null : sum + Math.round(line.lineKop * manual / 100);
      }
      return line.purchaseKop > 0 ? sum + line.lineKop - line.quantity * line.purchaseKop : null;
    }, 0);
    const packing = overrides.shares.has("packing") ? overrides.shares.get("packing") : 100;
    netKop = margin === null || packing === null ? null
      : margin + Math.round(part.packingKop * packing / 100) - returnsKop - packingCostKop;
  }
  return { revenueKop, goodsCostKop, packingCostKop, netKop };
}

module.exports = {
  PAID,
  reportPortion,
  buildReportAmounts,
  marginPercent,
  CATEGORY_LABELS,
  dateSerial,
  dateTimeSerial,
  incomeCells,
  packingRow,
  positionRows,
  shippedProductIds,
  changeRows,
  partialCash,
  markedPaid,
  paidDecision,
  packingDecision,
};
