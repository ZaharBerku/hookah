"use strict";

const { ACTIVE, STATUS, REASON } = require("../api/order/utils/order-domain");
const { instant, timelineOf } = require("./conversation");
const { orderReceipt } = require("./commerce");
const { saleOf, originalLines } = require("./money");
const { parcelView } = require("./parcels");
const { deliveryTypeOf, ownDelivery } = require("./recipient");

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
    ...(actor.source === "guest" && actor.transferActive && {
      transferActive: true, ...(actor.transferVersion && { transferVersion: actor.transferVersion }),
    }),
    deliveryType: deliveryTypeOf(order), canCopyDelivery: Boolean(ownDelivery(actor, order)),
    cancelReason: order.orderStatus === STATUS.cancelled && Object.values(REASON).includes(order.cancelReason)
      ? order.cancelReason : null,
    originalItems: originalLines(order), timeline: timelineOf(order),
  };
}

module.exports = { orderReceipt, orderAccess, presentOrder, summaryOf };
