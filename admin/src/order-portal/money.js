"use strict";

const { parseOrderItems } = require("../api/order/utils/order-pricing");
const { lineAmountsKop, orderAmounts, packingKopOf } = require("../api/order/utils/order-amounts");
const { agreedMoney } = require("./settlement");
const { REFUND } = require("../api/order/utils/order-domain");

function number(value) {
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) value = Number(value);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const amount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const kop = (value) => value == null ? null : amount(Math.round(value * 100));
const asList = (value) => {
  const parsed = parseOrderItems(value);
  return Array.isArray(parsed) ? parsed : [];
};

function soldLine(row, quote) {
  const price = number(row?.price);
  const count = number(row?.quantity);
  const quantity = Number.isSafeInteger(count) && count > 0 ? count : null;
  const rate = row?.discount == null ? 0 : number(row.discount);
  const discount = rate !== null && rate <= 100 ? rate : null;
  const valid = price !== null && discount !== null;
  const line = valid && !quote ? lineAmountsKop(row) : null;
  return {
    name: typeof row?.name === "string" && row.name.trim() ? row.name : null,
    quantity, price: quote ? null : price, discount: quote ? null : discount,
    unitKop: amount(quote ? quote.unitKop : line?.unitKop),
    lineKop: quote ? amount(quote.lineKop) : quantity && amount(line?.totalKop),
  };
}

function saleOf(order) {
  const quote = order.pricing;
  const rows = asList(order.order);
  if (!quote && rows.some((row) => row?.salePricing)) throw new Error("Missing agreed order price");
  const items = rows.map((row, index) => {
    const id = row?.lineId ?? row?.position ?? index + 1;
    const quoted = quote?.lines?.find((line) => line.lineId === id && line.quantity === row?.quantity);
    return soldLine(row, quote ? quoted ?? {} : null);
  });
  const totals = rows.length && items.every((item) => item.lineKop !== null) ? orderAmounts(rows) : null;
  const packingKop = quote ? amount(quote.packingKop)
    : rows.some((row) => row?.promoPricing) ? amount(packingKopOf(rows)) : null;
  const totalKop = quote ? amount(quote.totalKop) : kop(totals?.amountWithDiscount);
  const goodsKop = quote ? amount(quote.goodsKop) : totalKop === null ? null : amount(totalKop - (packingKop ?? 0));
  const retailOnly = !rows.some((row) => row?.promoPricing?.status === "cost");
  const savingsKop = quote ? amount(quote.savingsKop)
    : totals && retailOnly ? kop(totals.amount - totals.amountWithDiscount) : null;
  const payment = order.payment ?? order;
  const refund = Object.values(REFUND).includes(payment.refund) ? payment.refund : null;
  const money = quote ? readOrderMoney(order, order.contentRevision) : {
    goodsKop, savingsKop, totalKop, packingKop,
    paid: typeof payment.paid === "boolean" ? payment.paid : null, refund,
    refundKop: refund === REFUND.partial ? kop(number(payment.refundAmount)) : null,
  };
  return { items, money };
}

function originalLines(order) {
  return asList(order.originalItems).filter((row) => !row?.added).map((row) => soldLine(row));
}

function readOrderMoney(order, contentRevision) {
  if (order.contentRevision !== contentRevision) throw new Error("Mismatched sale revision");
  if (!order.pricing) return {
    ...saleOf(order).money, paidKop: null, refundedKop: null, balanceKop: null,
    dueKop: null, refundDueKop: null, netReceivedKop: null,
  };
  return agreedMoney(order, order.pricing, order.payments ?? []);
}

module.exports = { saleOf, originalLines, readOrderMoney };
