"use strict";

const { randomBytes } = require("node:crypto");
const { withCustomerAccess } = require("../../../customer-account/types");
const { ACTION, hash } = require("../../../order-portal/types");
const { currentSale } = require("../../../order-portal/fulfillment");
const { paymentState, movement, appendPayment } = require("../../../order-portal/payments");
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

const refundKey = (order, authorId, token) => hash(JSON.stringify(["refund", order.documentId, authorId, token]));

async function promptRefund(strapi, state, amountKop, messageId, authorId) {
  const { order, money } = state;
  const token = randomBytes(8).toString("hex");
  const outcome = { revision: order.revision, amountKop, messageId };
  await withCustomerAccess(() => strapi.db.query(ACTION).create({ data: {
    orderDocumentId: order.documentId, actionKey: refundKey(order, authorId, token),
    fingerprint: hash(JSON.stringify(outcome)), outcome,
  } }));
  return { outcome: "rejected", statusSet: "rejected", refusal: "chooseRefund", token, amountKop, dueKop: money.collectibleKop };
}

async function applyMarker(strapi, context, sale, { action, amount, refundKind, token }, messageId, authorId) {
  const state = await paymentState(strapi, context, sale);
  const { paidKop, refundedKop } = state.money;
  const total = paidKop / 100;
  const reject = (refusal) => ({ outcome: "rejected", statusSet: "rejected", refusal, total });
  if (action === "invalid-paid") return reject("invalidPaid");
  if (action === "invalid-refund") return reject("invalidRefund");
  const kind = { paid: "payment", unpaid: "undoPayment", refund: "refund", unrefund: "undoRefund" }[action];
  const personal = Number.isSafeInteger(authorId) && authorId > 0;
  let targetKop = amount == null ? paidKop : amount * 100;
  let prompt;
  if (refundKind) {
    if (!personal) return reject("personalRefund");
    const actionKey = refundKey(state.order, authorId, token);
    prompt = await withCustomerAccess(() => strapi.db.query(ACTION).findOne({ where: { actionKey }, select: ["outcome"] }));
    if (prompt?.outcome.revision !== state.order.revision) return reject("staleRefund");
    targetKop = refundedKop + prompt.outcome.amountKop;
  }
  if (kind === "payment" && state.order.orderStatus === STATUS.cancelled) return reject("cancelledPayment");
  if (kind === "refund" && !paidKop) return reject("noPayment");
  if (kind === "refund" && targetKop > paidKop) return reject("abovePayment");
  if (kind === "refund" && targetKop < refundedKop) return reject("undoRefundFirst");
  const amountKop = kind === "refund" ? targetKop - refundedKop : undefined;
  const change = movement(state, { kind, amountKop, refundKind });
  if (change?.refusal === "chooseRefund") {
    if (!personal) return reject("personalRefund");
    return promptRefund(strapi, state, amountKop, messageId, authorId);
  }
  if (change?.refusal) return reject(change.refusal);
  if (!change) return { outcome: "same", statusSet: PAYMENT_SET[action] };
  const { money } = await appendPayment(strapi, context, state, change, {
    actor: "command", key: messageId, messageId, ...(prompt && { promptMessageId: prompt.outcome.messageId }),
  });
  return {
    outcome: "payment", statusSet: PAYMENT_SET[action], total, money,
    ...(kind === "refund" && {
      returnedKop: change.amountKop, adjustmentKop: change.adjustmentKop, packingKop: change.packingKop,
      advance: state.advance || refundKind === "advance", refundKind,
    }),
  };
}

const applyPayment = async (strapi, context, order, command, messageId, authorId) => {
  const sale = await currentSale(strapi, context);
  if (sale) return applyMarker(strapi, context, sale, command, messageId, authorId);
  if (command.refundKind) return { outcome: "rejected", statusSet: "rejected", refusal: "staleRefund" };
  const { trx, orders } = context;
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
