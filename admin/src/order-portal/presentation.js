"use strict";

const { ACTIVE, STATUS, REASON } = require("../api/order/utils/order-domain");
const { instant, timelineOf } = require("./conversation");
const { saleOf, originalLines } = require("./money");
const { parcelView } = require("./parcels");
const { deliveryTypeOf, ownDelivery } = require("./recipient");
const { lineAmountsKop, orderAmounts, packingKopOf } = require("../api/order/utils/order-amounts");

function orderReceipt(order, pricing) {
  const packingKop = pricing ? pricing.packingKop : packingKopOf(order.order);
  return {
    transaction_id: String(order.id), currency: "UAH", value: pricing ? (pricing.totalKop === null ? null : pricing.totalKop / 100) : orderAmounts(order.order).amountWithDiscount,
    ...(pricing && {
      contentRevision: order.contentRevision, goodsKop: pricing.goodsKop, totalKop: pricing.totalKop,
      packingKop, packingState: pricing.packingState,
    }),
    ...(packingKop > 0 && { packing: packingKop / 100 }),
    items: order.order.map((line) => ({
      item_id: line.compositeId, item_name: line.name, ...(line.category && { item_category: line.category }),
      price: (pricing ? pricing.lines.find((item) => item.lineId === line.lineId).unitKop : lineAmountsKop(line).unitKop) / 100,
      quantity: line.quantity,
    })),
  };
}

function orderAccess(actor, order) {
  return {
    ref: actor.ref, status: order.orderStatus ?? null, revision: order.revision ?? null, contentRevision: order.contentRevision ?? null,
    allowedActions: actor.source === "guest" && actor.access === "manage" ? ["issueTransferCode", "cancelTransfer"] : [],
  };
}

function summaryOf(actor, order, { progress = null, trackingCheckedAt = null } = {}) {
  const { items, money } = saleOf(order);
  const statusCode = Object.keys(STATUS).find((key) => STATUS[key] === order.orderStatus) ?? "unknown";
  return {
    ...orderAccess(actor, order), number: order.id, createdAt: instant(order.createdAt), updatedAt: instant(order.updatedAt),
    paymentMethod: ["cod", "transfer"].includes(order.paymentMethod) ? order.paymentMethod : null,
    active: ACTIVE.includes(order.orderStatus), statusCode, guest: actor.source === "guest", archived: actor.access === "view",
    collecting: statusCode === "confirmed" && Boolean(instant(order.takenAt)),
    items, money, progress, trackingCheckedAt,
  };
}

function presentOrder(actor, order) {
  return {
    ...summaryOf(actor, order), ...parcelView(order),
    deliveryType: deliveryTypeOf(order), canCopyDelivery: Boolean(ownDelivery(actor, order)),
    cancelReason: order.orderStatus === STATUS.cancelled && Object.values(REASON).includes(order.cancelReason)
      ? order.cancelReason : null,
    originalItems: originalLines(order), timeline: timelineOf(order),
  };
}

module.exports = { orderReceipt, orderAccess, presentOrder, summaryOf };
