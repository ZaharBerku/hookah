"use strict";

const { isDeepStrictEqual } = require("node:util");
const { ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { tableOf } = require("../api/order/utils/order-tables");
const { currentSale, latestProposal } = require("../order-portal/fulfillment");
const { recordChange } = require("../order-portal/events");
const { appendPayment, paymentState } = require("../order-portal/payments");
const { salePortion, parcelPortion } = require("../order-portal/portion");
const { finalPrice, paymentTotals, readPayments } = require("../order-portal/settlement");
const { receiptAllocation, receiptSnapshot } = require("./collected");

// A handoff in this transaction may already have advanced the locked order revision.
async function afterHandoff(context) {
  const { trx, orders, orderId } = context;
  return { ...context, row: await tableOf(trx, orders).where("id", orderId).first() };
}

function amountForReceipt(sale, { paidKop, adjustmentKop }, { covered, positions, packed, known, fresh }) {
  if (packed) {
    const previous = parcelPortion(sale, known).totalKop;
    const total = parcelPortion(sale, [...known, ...fresh]).totalKop;
    return total - Math.max(previous, paidKop - adjustmentKop);
  }
  const selected = sale.quote.lines.filter(({ lineId }) => positions.has(lineId));
  const portion = salePortion(sale, selected.length === sale.quote.lines.length ? null : selected);
  // A new parcel cannot make up a manual correction or a changed allocation on an earlier receipt.
  const priorKop = salePortion(sale, selected.filter(({ lineId }) => covered.has(lineId))).totalKop;
  return portion.totalKop - Math.max(priorKop, paidKop - adjustmentKop);
}

async function correctReceipt(strapi, context, order, before, now) {
  const { row, orders: { columns: c }, trx } = context;
  const sale = await currentSale(strapi, context);
  if (!finalPrice(sale?.quote) || sale.privateTerms.parcels) return false;
  const current = { ...order, documentId: row[c.documentId], revision: row[c.revision] };
  const entries = (await readPayments(strapi, [current])).get(current.documentId);
  const cod = row[c.paymentMethod] === "cod";
  const allocation = await receiptAllocation(strapi, trx, current, entries, { before, defer: cod, now });
  const { previous, known, pending, fresh } = allocation;
  if (!previous && !known.length && !fresh.length) {
    const partialRemoval = pending.some(({ slot }) => slot != null) &&
      pending.some(({ slot, positions }) => slot == null && positions.length);
    if (!partialRemoval && !pending.some((parcel) => parcel.uncertain)) return false;
  }
  // Assigning contents after delivery cannot post cash or count an unpaid portion as settled.
  const defer = cod && fresh.length > 0 && amountForReceipt(sale, paymentTotals(entries), allocation) > 0;
  const receipt = receiptSnapshot(allocation, defer);
  if (isDeepStrictEqual(previous, receipt)) return false;
  const kind = receipt.parcels.length ? "parcelReceipt" : "parcelAllocation";
  await recordChange(strapi, await afterHandoff(context), kind, "command", { receipt });
  return !isDeepStrictEqual(previous?.positions ?? [], receipt.positions);
}

async function recordReceipts(strapi, context, order, complete) {
  const { trx, row, orders, orderId } = context;
  const c = orders.columns;
  if (row[c.checkoutVersion] !== 2) return;
  const sale = await currentSale(strapi, context);
  if (!sale || !finalPrice(sale.quote) || (await latestProposal(strapi, order.documentId))?.payload.reconcile) return;
  const locked = await afterHandoff(context);
  const state = await paymentState(strapi, locked, sale.quote);
  const current = { ...order, revision: state.order.revision };
  if (state.paymentHeld) return;
  const allocation = await receiptAllocation(strapi, trx, current, state.entries, { complete, parcels: sale.privateTerms.parcels });
  const { previous, known, pending, fresh, positions } = allocation;
  if (!fresh.length && isDeepStrictEqual(previous?.parcels ?? [], known)) return;
  // Completing all active labels proves the whole basket only if no allocation contradicts it.
  if (complete && fresh.some((parcel) => !parcel.positions.length)) {
    const agreed = new Set(sale.quote.lines.map(({ lineId }) => lineId));
    const missing = allocation.unreceived.some((position) => agreed.has(position)) ||
      pending.some((parcel) => parcel.uncertain && (parcel.unlisted || !parcel.positions.length));
    if (!missing) for (const position of agreed) positions.add(position);
  }
  const receipt = receiptSnapshot(allocation);
  const amountKop = row[c.paymentMethod] === "cod" && fresh.length ? amountForReceipt(sale, state.totals, allocation) : 0;
  if (amountKop <= 0) {
    await recordChange(strapi, locked, "parcelReceipt", "carrier", { receipt });
    return;
  }
  await appendPayment(strapi, locked, state, { kind: "collection", amountKop }, {
    actor: "carrier", key: receipt.parcels.map((parcel) => parcel.reference), ...receipt,
  });
  await recordChange(strapi, locked, "payment", "carrier");
  await strapi.service(ORDER_REFRESH_UID).schedule(locked, orderId);
}

module.exports = { recordReceipts, correctReceipt };
