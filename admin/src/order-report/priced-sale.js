"use strict";

const { getTable, tableOf, parseOrderItems } = require("../api/order/utils/order-stock");
const { STATUS, REFUND } = require("../api/order/utils/order-domain");
const { PRICING } = require("../customer-account/types");
const { loadParcels } = require("../customer-account/pricing-snapshot");
const { PAYMENT } = require("../order-portal/types");
const { salePortion } = require("../order-portal/portion");
const { agreedMoney, paymentTotals, kop } = require("../order-portal/settlement");
const { buildReportAmounts, PAID } = require("./model");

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

async function reportSale(strapi, db, order) {
  if (order.checkoutVersion !== 2) return null;
  const sales = getTable(strapi, PRICING, ["saleKey", "quote", "privateTerms"]);
  const s = sales.columns;
  const row = await tableOf(db, sales).where(s.saleKey, order.documentId + ":" + order.contentRevision)
    .first(s.quote, s.privateTerms);
  if (!row) {
    if (parseOrderItems(order.order)?.some((line) => line.salePricing)) throw new Error("Missing agreed order price");
    return null;
  }
  const sale = { quote: parseOrderItems(row[s.quote]), privateTerms: parseOrderItems(row[s.privateTerms]) };
  await loadParcels(strapi, db, sale, order.documentId, order.contentRevision);
  const portion = salePortion(sale);
  if (!portion && awaitingPacking(sale)) return { deferred: true };
  if (!portion) throw new Error("Order price is pending approval");
  const ledger = getTable(strapi, PAYMENT, ["orderDocumentId", "revision", "kind", "amountKop", "details"]);
  const c = ledger.columns;
  const entries = await tableOf(db, ledger).where(c.orderDocumentId, order.documentId)
    .where(c.revision, "<=", order.revision).orderBy("id").select(c.kind, c.amountKop, c.details, c.revision);
  const payments = entries.map((entry) => ({
    kind: entry[c.kind], amountKop: entry[c.amountKop], details: parseOrderItems(entry[c.details]), revision: entry[c.revision],
  }));
  return {
    ...sale, portion, payments, totals: paymentTotals(payments), shares: new Map(),
    money: agreedMoney(order, sale.quote, payments),
  };
}

const uah = (value) => value === null ? "" : value / 100;

function positionValues(sale, entry, current, previous) {
  const packing = entry.position === "packing";
  const line = sale.portion.lines.find(({ lineId }) => lineId === entry.position);
  if (!packing && (line?.quantity ?? 0) !== entry.quantity) throw new Error("Inconsistent sale quantity");
  const unit = packing ? sale.quote.packingKop : line?.unitKop ?? 0;
  const total = packing ? unit * entry.quantity : line?.lineKop ?? 0;
  const margin = packing ? 100 : total && kop(line.purchaseKop) && line.purchaseKop > 0
    ? (total - line.purchaseKop * line.quantity) * 100 / total : "";
  const manual = current !== "" && (previous === "" || current !== previous);
  if (manual) sale.shares.set(entry.position, Number.isFinite(current) ? current : null);
  return { share: manual ? current : margin, values: [uah(unit), uah(total), manual ? previous : margin] };
}

function salePayment(order, { money }, income, partial) {
  const cancelled = order.orderStatus === STATUS.cancelled;
  let value = PAID.check;
  if (money.refund === REFUND.full && (cancelled || money.refundedGoodsKop || money.refundedPackingKop)) value = PAID.refunded;
  else if (cancelled) value = PAID.no;
  else if (money.paid) value = PAID.yes;
  else if (partial || money.netReceivedKop) value = PAID.partial;
  const owned = !income.paid || income.paid === income.lastPaid;
  return { value, write: owned && income.paid !== value };
}

function saleValues(order, sale, collected, fee) {
  const { quote, payments, totals, shares } = sale;
  const options = { shares, packingKop: Number.isFinite(fee) && fee >= 0 ? Math.round(fee * 100) : null };
  const report = (part) => buildReportAmounts(order, sale, part, payments, options);
  const received = sale.received && collected.length ? sale.received : quote.lines.filter(({ lineId }) => collected.includes(lineId));
  const partial = received.length ? uah(report(received).netKop) : "";
  const expense = sale.privateTerms.parcels ? sale.portion.storePackingKop : totals.packingCostKop;
  return [partial, uah(totals.refundedKop), uah(quote.packingKop), uah(expense),
    "sale-v1:" + order.contentRevision, uah(report(null).netKop), uah(totals.refundedGoodsKop),
    uah(totals.refundedPackingKop), uah(totals.paidKop), uah(totals.adjustmentKop)];
}

module.exports = { reportSale, positionValues, salePayment, saleValues };
