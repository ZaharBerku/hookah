"use strict";

const { isDeepStrictEqual } = require("node:util");
const { ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { tableOf } = require("../api/order/utils/order-tables");
const { currentSale, latestProposal } = require("../order-portal/fulfillment");
const { recordChange } = require("../order-portal/events");
const { appendPayment, paymentState } = require("../order-portal/payments");
const { salePortion } = require("../order-portal/portion");
const { finalPrice, readPayments } = require("../order-portal/settlement");
const { receiptAllocation } = require("./collected");

// A handoff in this transaction may already have advanced the locked order revision.
async function afterHandoff(context) {
  const { trx, orders, orderId } = context;
  return { ...context, row: await tableOf(trx, orders).where("id", orderId).first() };
}

async function correctReceipt(strapi, context, order) {
  const { row, orders: { columns: c }, trx } = context;
  if (row[c.checkoutVersion] !== 2 || row[c.paymentMethod] !== "cod") return false;
  const current = { ...order, documentId: row[c.documentId], revision: row[c.revision] };
  const entries = (await readPayments(strapi, [current])).get(current.documentId);
  if (!entries.length) return false;
  const { previous, known, covered } = await receiptAllocation(strapi, trx, current, entries);
  if (!previous?.parcels || isDeepStrictEqual(previous.parcels, known)) return false;
  await recordChange(strapi, await afterHandoff(context), "parcelReceipt", "command", {
    receipt: { parcels: known, positions: [...covered] },
  });
  return true;
}

async function collectCOD(strapi, context, order, complete) {
  const { trx, row, orders, orderId } = context;
  const c = orders.columns;
  if (row[c.checkoutVersion] !== 2 || row[c.paymentMethod] !== "cod") return;
  const sale = await currentSale(strapi, context);
  if (!sale || !finalPrice(sale.quote) || (await latestProposal(strapi, order.documentId))?.payload.reconcile) return;
  const locked = await afterHandoff(context);
  const state = await paymentState(strapi, locked, sale.quote);
  const current = { ...order, revision: state.order.revision };
  const { previous, known, fresh, covered, positions } = await receiptAllocation(strapi, trx, current, state.entries, complete);
  if (!fresh.length && isDeepStrictEqual(previous?.parcels ?? [], known)) return;
  const selected = sale.quote.lines.filter(({ lineId }) => complete || positions.has(lineId));
  if (!selected.length) return;
  const portion = salePortion(sale, complete ? null : selected);
  // A new parcel cannot make up a manual correction or a changed allocation on an earlier receipt.
  const priorKop = salePortion(sale, selected.filter(({ lineId }) => covered.has(lineId))).totalKop;
  const amountKop = portion.totalKop - Math.max(priorKop, state.totals.paidKop - state.totals.adjustmentKop);
  const receipt = { parcels: [...known, ...fresh], positions: selected.map((line) => line.lineId) };
  if (!fresh.length || amountKop <= 0) {
    // Preserve the receipt even when a prior payment covered the entire parcel.
    await recordChange(strapi, locked, "parcelReceipt", "carrier", { receipt });
    return;
  }
  await appendPayment(strapi, locked, state, { kind: "collection", amountKop }, {
    actor: "carrier", key: receipt.parcels.map((parcel) => parcel.reference), ...receipt,
  });
  await recordChange(strapi, locked, "payment", "carrier");
  await strapi.service(ORDER_REFRESH_UID).schedule(locked, orderId);
}

module.exports = { collectCOD, correctReceipt };
