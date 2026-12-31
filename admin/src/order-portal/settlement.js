"use strict";

const { STATUS, REFUND } = require("../api/order/utils/order-domain");
const { PAYMENT } = require("./types");
const { withCustomerAccess } = require("../customer-account/types");

const kop = (value) => Number.isSafeInteger(value) && value >= 0;

const finalPrice = (quote) => ["none", "fixed", "final"].includes(quote?.packingState) &&
  kop(quote.goodsKop) && kop(quote.packingKop) && kop(quote.totalKop) &&
  quote.goodsKop + quote.packingKop === quote.totalKop &&
  (quote.packingState !== "none" || quote.packingKop === 0);

const paymentTarget = (order, quote) =>
  order.orderStatus === STATUS.cancelled ? 0 : finalPrice(quote) ? quote.totalKop : null;

function paymentTotals(entries) {
  let paidKop = 0, refundedKop = 0, packingCostKop = null, refundedPackingKop = 0, adjustmentKop = 0;
  for (const { kind, amountKop, details } of entries) {
    const amount = Number(amountKop);
    if (!kop(amount)) throw new Error("Invalid order payment");
    if (kind === "packingCost") packingCostKop = amount;
    else if (kind === "payment" || kind === "collection") paidKop += amount;
    else if (kind === "undoPayment") paidKop -= amount;
    else if (kind === "refund" || kind === "undoRefund") {
      const sign = kind === "refund" ? 1 : -1;
      refundedKop += sign * amount;
      adjustmentKop += sign * (details?.adjustmentKop ?? 0);
      refundedPackingKop += sign * (details?.packingKop ?? 0);
    } else throw new Error("Unexpected payment operation");
  }
  const refundedGoodsKop = refundedKop - adjustmentKop - refundedPackingKop;
  if (![paidKop, refundedKop, refundedGoodsKop, refundedPackingKop, adjustmentKop, paidKop - refundedKop].every(kop)) {
    throw new Error("Invalid order payment balance");
  }
  return { paidKop, refundedKop, adjustmentKop, refundedGoodsKop, refundedPackingKop, packingCostKop };
}

function agreedMoney(order, quote, entries) {
  const { goodsKop, packingState, savingsKop } = quote;
  const cancelled = order.orderStatus === STATUS.cancelled;
  const unagreed = cancelled && !finalPrice(quote);
  const target = paymentTarget(order, quote);
  const { paidKop, refundedKop, refundedGoodsKop, refundedPackingKop, adjustmentKop } = paymentTotals(entries);
  const netReceivedKop = paidKop - refundedKop;
  const balanceKop = target === null ? null : target - netReceivedKop;
  const collectibleKop = target === null ? null : Math.max(0, target - (paidKop - adjustmentKop));
  const refund = !refundedKop ? null : refundedKop === paidKop ? REFUND.full : REFUND.partial;
  return {
    ...(!cancelled && quote.packingPending && { packingPending: true }),
    packingKop: unagreed ? null : quote.packingKop, totalKop: unagreed ? null : quote.totalKop,
    goodsKop, packingState, savingsKop, paidKop, refundedKop, refundedGoodsKop, refundedPackingKop,
    netReceivedKop, balanceKop, dueKop: balanceKop === null ? null : Math.max(0, balanceKop),
    collectibleKop, awaitingPaymentVerification: order.orderStatus === STATUS.done && collectibleKop > 0,
    refundDueKop: balanceKop === null ? null : Math.max(0, -balanceKop),
    paid: paidKop > 0 && collectibleKop === 0,
    refund, refundKop: refundedKop || null,
  };
}

async function readPayments(strapi, orders) {
  const result = new Map(orders.map((order) => [order.documentId, []]));
  if (!orders.length) return result;
  const revisions = new Map(orders.map((order) => [order.documentId, order.revision]));
  const entries = await withCustomerAccess(() => strapi.db.query(PAYMENT).findMany({
    where: { orderDocumentId: { $in: [...result.keys()] } },
    select: ["orderDocumentId", "kind", "amountKop", "details", "revision", "contentRevision"],
    orderBy: { id: "asc" },
  }));
  for (const entry of entries) {
    if (entry.revision <= revisions.get(entry.orderDocumentId)) result.get(entry.orderDocumentId).push(entry);
  }
  return result;
}

module.exports = { kop, finalPrice, paymentTarget, paymentTotals, agreedMoney, readPayments };
