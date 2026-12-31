"use strict";

const { STATUS } = require("../api/order/utils/order-domain");
const { PRICING, withCustomerAccess } = require("../customer-account/types");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { ACTION, EVENT, denied, hash, secret } = require("./types");
const { finalPrice } = require("./settlement");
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

const originalReceipt = async (strapi, orderDocumentId) => {
  const event = await withCustomerAccess(() => strapi.db.query(EVENT).findOne({
    where: { orderDocumentId, revision: 1, kind: "created" }, select: ["receipt"],
  }));
  return event?.receipt;
};

const purchaseKey = (id) => hash(JSON.stringify(["purchase", id]));
const deferred = (receipt) => ["estimated", "unknown"].includes(receipt?.packingState);
const settled = (quote) => finalPrice(quote) && !quote.packingPending;

async function settledPurchase(strapi, order, sale, sessionVersion, proposal) {
  if (order.contentRevision <= 1) return;
  const receipt = await originalReceipt(strapi, order.documentId);
  if (!deferred(receipt) || !receipt.purchaseId) return;
  const prior = await strapi.db.query(ACTION).findOne({
    where: { actionKey: purchaseKey(order.documentId), orderDocumentId: order.documentId }, select: ["id"],
  });
  if (!prior && (proposal || order.orderStatus === STATUS.cancelled || !settled(sale.quote))) return;
  const initial = await readPricing(strapi, order.documentId, receipt.contentRevision);
  if (initial?.privateTerms.ownerKey !== sale.privateTerms.ownerKey) return;
  return { purchaseId: receipt.purchaseId, sessionVersion, claimed: !!prior };
}

async function firstSettlement(strapi, order, receipt) {
  const revisions = await withCustomerAccess(() => strapi.db.query(PRICING).findMany({
    where: {
      orderDocumentId: order.documentId, contentRevision: { $gt: receipt.contentRevision, $lte: order.contentRevision },
    },
    orderBy: { contentRevision: "asc" }, select: ["quote"],
  }));
  const first = revisions.find(({ quote }) => settled(quote));
  if (!first) throw denied();
  const products = new Map((order.originalItems ?? order.order).map((line) => [line.lineId, line]));
  const lines = first.quote.lines.map(({ lineId, quantity, compositeId }) => {
    const original = products.get(lineId);
    if (!original || original.compositeId !== compositeId) throw denied();
    return { ...original, quantity };
  });
  const { items, currency, value } = orderReceipt({ ...order, order: lines }, first.quote);
  return { transaction_id: receipt.purchaseId, currency, value, items };
}

async function refundEvent(strapi, orderDocumentId, amountKop) {
  const receipt = await originalReceipt(strapi, orderDocumentId);
  if (!receipt?.purchaseId) return null;
  return { event: "refund", transaction_id: receipt.purchaseId, event_id: secret(), currency: "UAH", value: amountKop / 100 };
}

module.exports = { orderReceipt, originalReceipt, refundEvent, purchaseKey, deferred, settled, settledPurchase, firstSettlement };
