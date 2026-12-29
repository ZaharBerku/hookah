"use strict";

const { parseOrderItems } = require("../api/order/utils/order-pricing");
const { orderAmounts } = require("../api/order/utils/order-item-changes");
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
  const unit = valid ? (discount ? Math.floor(price - price * (discount / 100)) : price) : null;
  return {
    name: typeof row?.name === "string" && row.name.trim() ? row.name : null,
    quantity, price: quote ? null : price, discount: quote ? null : discount,
    unitKop: quote ? amount(quote.unitKop) : kop(unit),
    lineKop: quote ? amount(quote.lineKop) : valid && quantity ? kop(orderAmounts([row]).amountWithDiscount) : null,
  };
}

function saleOf(order) {
  const quote = order.pricing;
  const rows = asList(order.order);
  const items = rows.map((row, index) => {
    const id = row?.lineId ?? row?.position ?? index + 1;
    const quoted = quote?.lines?.find((line) => line.lineId === id && line.quantity === row?.quantity);
    return soldLine(row, quote ? quoted ?? {} : null);
  });
  const totals = rows.length && items.every((item) => item.lineKop !== null) ? orderAmounts(rows) : null;
  const goodsKop = quote ? amount(quote.goodsKop) : kop(totals?.amountWithDiscount);
  const savingsKop = quote ? amount(quote.savingsKop) : totals ? kop(totals.amount - totals.amountWithDiscount) : null;
  const payment = order.payment ?? order;
  const refund = Object.values(REFUND).includes(payment.refund) ? payment.refund : null;
  const money = {
    goodsKop, savingsKop, totalKop: quote ? amount(quote.totalKop) : goodsKop,
    packingKop: amount(quote?.packingKop), paid: typeof payment.paid === "boolean" ? payment.paid : null, refund,
    refundKop: refund === REFUND.partial ? kop(number(payment.refundAmount)) : null,
  };
  return { items, money };
}

function originalLines(order) {
  return asList(order.originalItems).filter((row) => !row?.added).map((row) => soldLine(row));
}

module.exports = { saleOf, originalLines };
