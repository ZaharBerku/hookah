"use strict";

const { REFUND, STATUS } = require("./order-domain");
const { PAYMENT_SET } = require("./order-uk");
const { tableOf, parseOrderItems } = require("./order-stock");
const { orderAmounts } = require("./order-item-changes");

const paymentChange = ({ action, amount }, order, total) => {
  if (action === "invalid-paid") return { refusal: "invalidPaid" };
  if (action === "invalid-refund") return { refusal: "invalidRefund" };
  if (action === "paid") {
    const notice = order.orderStatus === STATUS.cancelled ? "returnMoney" : undefined;
    return { data: { paid: true, refund: null, refundAmount: null }, notice };
  }
  if (action === "unpaid") return { data: { paid: false, refund: null, refundAmount: null } };
  if (action === "unrefund") return { data: { refund: null, refundAmount: null } };
  if (action !== "refund") throw new TypeError("Unknown payment command");
  const full = { data: { refund: REFUND.full, refundAmount: null }, notice: "full" };
  if (amount === null) return full;
  if (order.orderStatus === STATUS.cancelled) return { refusal: "cancelled" };
  if (order.orderStatus !== STATUS.done && !order.paid && !order.refund) return { refusal: "notPaid" };
  if (amount > total) return { refusal: "tooMuch" };
  if (amount === total) return full;
  return { data: { refund: REFUND.partial, refundAmount: amount }, notice: "partial" };
};

const applyPayment = async ({ trx, orders }, order, command) => {
  const total = orderAmounts(parseOrderItems(order.order)).amountWithDiscount;
  const { data, notice, refusal } = paymentChange(command, order, total);
  if (refusal) return { outcome: "rejected", statusSet: "rejected", refusal, total };
  const changes = Object.fromEntries(Object.entries(data).map(([key, value]) => [orders.columns[key], value]));
  const updated = await tableOf(trx, orders).where("id", order.id)
    .update({ ...changes, [orders.columns.updatedAt]: new Date() });
  if (updated !== 1) throw new Error("The payment was not saved");
  return {
    outcome: "payment",
    statusSet: PAYMENT_SET[command.action],
    notice,
    total,
    itemsChanged: data.refund === REFUND.partial && Boolean(order.originalItems),
    noStatus: !order.orderStatus,
  };
};

module.exports = { applyPayment };
