"use strict";

const { orderAmounts } = require("../api/order/utils/order-item-changes");

function orderReceipt(order) {
  return {
    transaction_id: String(order.id), currency: "UAH", value: orderAmounts(order.order).amountWithDiscount,
    items: order.order.map(({ compositeId, name, category, price, discount, quantity }) => ({
      item_id: compositeId, item_name: name, ...(category && { item_category: category }),
      price: discount ? Math.floor(price - price * (discount / 100)) : price, quantity,
    })),
  };
}

function presentOrder(actor, order) {
  return {
    ref: actor.ref, status: order.orderStatus, revision: order.revision, contentRevision: order.contentRevision,
    allowedActions: actor.source === "guest" ? ["issueTransferCode", "cancelTransfer"] : [],
  };
}

module.exports = { orderReceipt, presentOrder };
