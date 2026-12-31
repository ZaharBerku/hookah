"use strict";

const { tableOf } = require("../api/order/utils/order-tables");
const { STATUS } = require("../api/order/utils/order-domain");
const { withCustomerAccess } = require("../customer-account/types");
const { SHIPMENTS } = require("../order-tracking/store");
const { refundEvent } = require("./commerce");
const { EVENT, PAYMENT, hash, secret } = require("./types");
const { awaitsCheck, checkedDispatch, blocksDispatch, latestProposal } = require("./fulfillment");
const { agreedMoney, paymentTarget, paymentTotals, readPayments, finalPrice, kop } = require("./settlement");

const paymentStore = (strapi, work) => withCustomerAccess(() => work(strapi.db.query(PAYMENT)));

function lockedOrder({ row, orders: { columns: c } }) {
  return Object.fromEntries(Object.entries(c).map(([field, column]) => [field, row[column]]));
}

const partial = (money) => money.netReceivedKop > 0 && money.collectibleKop > 0;
const needsRefundChoice = (state, money = state.money) => state.uncertain && partial(money);

async function paymentState(strapi, context, sale) {
  const { quote } = sale;
  const order = lockedOrder(context);
  const entries = (await readPayments(strapi, [order])).get(order.documentId);
  const money = agreedMoney(order, quote, entries);
  const possible = ["cod", "transfer"].includes(order.paymentMethod) &&
    [STATUS.processing, STATUS.confirmed].includes(order.orderStatus) &&
    !entries.some(({ kind }) => kind === "collection");
  const signals = possible ? await withCustomerAccess(() => strapi.db.query(EVENT).findMany({
    where: {
      orderDocumentId: order.documentId,
      $or: [{ kind: { $in: ["handoff", "carrierMovement", "refundUncertain"] } },
        { orderStatus: { $in: [STATUS.shipped, STATUS.done] } }],
    },
    select: ["kind"],
  })) : [];
  const beforeDispatch = possible && signals.every(({ kind }) => kind === "refundUncertain") &&
    !(await context.trx(SHIPMENTS).where({ order_id: context.orderId }).whereNotNull("collected_for").first("slot"));
  const uncertain = beforeDispatch && signals.length > 0;
  const advance = beforeDispatch && !uncertain && order.paymentMethod === "cod" && partial(money);
  const dispatched = await checkedDispatch(strapi, order, sale);
  const paymentHeld = Boolean(order.orderStatus === STATUS.cancelled || !finalPrice(quote) || quote.packingPending || (awaitsCheck(order, quote) && !dispatched) ||
    (quote.requiresCheck && blocksDispatch(await latestProposal(strapi, order.documentId))));
  return { order, quote, entries, totals: paymentTotals(entries), money, advance, uncertain, paymentHeld, dispatched };
}

async function projectFlags({ trx, orders, orderId }, { paid, refund }) {
  const c = orders.columns;
  const updated = await tableOf(trx, orders).where("id", orderId)
    .update({ [c.paid]: paid, [c.refund]: refund, [c.refundAmount]: null });
  if (updated !== 1) throw new Error("The order payment was not saved");
}

function movement(state, { kind, amountKop, packingKop, refundKind }) {
  const { order, money, quote, totals, advance, paymentHeld } = state;
  if (refundKind !== undefined && (kind !== "refund" || !needsRefundChoice(state) ||
      !["goods", "advance"].includes(refundKind) || (refundKind === "advance" && packingKop !== undefined))) {
    return { refusal: "invalidRefund" };
  }
  const { netReceivedKop, paidKop, refundedKop } = money;
  if (kind === "packingCost") {
    if (!kop(amountKop)) return { refusal: "invalidPaid" };
    return amountKop === totals.packingCostKop ? null : { kind, amountKop };
  }
  if (kind === "undoRefund") {
    const { adjustmentKop, refundedPackingKop } = totals;
    return refundedKop ? { kind, amountKop: refundedKop, adjustmentKop, packingKop: refundedPackingKop } : null;
  }
  if (kind === "undoPayment") {
    if (refundedKop) return { refusal: "undoRefundFirst" };
    return paidKop ? { kind, amountKop: paidKop } : null;
  }
  if (kind === "payment" || kind === "collection") {
    if (!finalPrice(quote) || paymentHeld) return { refusal: "pricePending" };
    // A paid marker confirms the agreed price. An actual return is not a request to collect it again.
    const outstanding = money.collectibleKop;
    if (amountKop === undefined && outstanding <= 0) return null;
    const amount = amountKop ?? outstanding;
    if (!kop(amount) || !amount || amount > outstanding || !kop(paidKop + amount)) return { refusal: "invalidPaid" };
    return { kind, amountKop: amount };
  }
  if (kind !== "refund") throw new TypeError("Invalid order payment action");
  if (!paidKop) return { refusal: "notPaid" };
  if (!kop(amountKop) || amountKop > netReceivedKop) return { refusal: "tooMuch" };
  if (!amountKop) return null;
  if (needsRefundChoice(state) && !refundKind) return { refusal: "chooseRefund" };
  const target = paymentTarget(order, quote);
  const excess = target === null ? 0 : Math.max(0, paidKop - totals.adjustmentKop - target);
  const reverseAdvance = refundKind === "advance" || (advance && packingKop === undefined);
  const adjustmentKop = reverseAdvance ? amountKop : Math.min(amountKop, excess);
  const returned = amountKop - adjustmentKop;
  const remainingPacking = Math.max(0, (quote.packingKop ?? 0) - totals.refundedPackingKop);
  const remainingGoods = Math.max(0, quote.goodsKop - totals.refundedGoodsKop);
  const packing = packingKop ?? Math.max(0, returned - remainingGoods);
  if (!kop(packing) || packing > returned || packing > remainingPacking || returned - packing > remainingGoods) {
    return { refusal: "invalidRefund" };
  }
  return { kind, amountKop, adjustmentKop, packingKop: packing, ...(refundKind && { refundKind }) };
}

async function appendPayment(strapi, context, state, change, { actor, key, ...details }) {
  const { order, entries, quote } = state;
  const { kind, amountKop, ...allocation } = change;
  if (kind === "refund") details.commerce = await refundEvent(strapi, order.documentId, amountKop);
  const data = {
    orderDocumentId: order.documentId, operationKey: hash(JSON.stringify([order.documentId, actor, key])),
    eventId: secret(), actor, kind, amountKop, contentRevision: order.contentRevision, revision: order.revision + 1,
    details: { ...details, ...allocation },
  };
  await paymentStore(strapi, (store) => store.create({ data }));
  const next = [...entries, data];
  const money = agreedMoney(order, quote, next);
  await projectFlags(context, money);
  return { money, packingCostKop: paymentTotals(next).packingCostKop };
}

module.exports = { paymentState, needsRefundChoice, projectFlags, movement, appendPayment };
