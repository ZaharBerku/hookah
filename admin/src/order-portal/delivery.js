"use strict";

const { STATUS } = require("../api/order/utils/order-domain");
const { finalPrice } = require("./settlement");

const details = (strapi) => strapi.config.get("order-portal.paymentDetails", "").trim();

function transferWindow(strapi, order, quote, money, held) {
  if (held || order.paymentMethod !== "transfer" || order.orderStatus !== STATUS.confirmed || !order.stockReserved ||
      !quote.requiresCheck || quote.packingPending || !finalPrice(quote) || order.checkedRevision !== order.contentRevision ||
      !order.checkedAt || !money.collectibleKop || money.refundDueKop || !details(strapi)) return;
  return {
    amountKop: money.collectibleKop,
    reminder: !money.paidKop && Date.now() - new Date(order.checkedAt).getTime() >= 24 * 60 * 60_000,
  };
}

module.exports = { details, transferWindow };
