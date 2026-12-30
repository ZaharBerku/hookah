"use strict";

const { ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { tableOf } = require("../api/order/utils/order-tables");
const { currentSale, latestProposal } = require("../order-portal/fulfillment");
const { recordChange } = require("../order-portal/events");
const { appendPayment, paymentState } = require("../order-portal/payments");
const { salePortion } = require("../order-portal/portion");
const { finalPrice } = require("../order-portal/settlement");
const { hash } = require("../order-portal/types");

async function collectCOD(strapi, context, order, receipts, complete) {
  const { trx, row, orders, orderId } = context;
  const c = orders.columns;
  if (row[c.checkoutVersion] !== 2 || row[c.paymentMethod] !== "cod") return;
  const sale = await currentSale(strapi, context);
  if (!sale || !finalPrice(sale.quote) || (await latestProposal(strapi, order.documentId))?.payload.reconcile) return;
  const parcels = receipts.filter(({ positions }) => complete || positions?.length)
    .map(({ slot, ttn, positions }) => ({ slot, reference: hash(order.documentId + ":" + ttn), positions: positions ?? [] }));
  const positions = new Set(parcels.flatMap((parcel) => parcel.positions));
  const selected = sale.quote.lines.filter(({ lineId }) => complete || positions.has(lineId));
  if (!selected.length) return;

  // A handoff in this same poll may already have advanced the order revision.
  const locked = { ...context, row: await tableOf(trx, orders).where("id", orderId).first() };
  const state = await paymentState(strapi, locked, sale.quote);
  const prior = state.entries.filter(({ kind }) => kind === "collection");
  const credited = prior.flatMap(({ details }) => details.parcels ?? []);
  const known = parcels.filter(({ slot, reference }) =>
    credited.some((parcel) => parcel.slot === slot || parcel.reference === reference));
  if (known.length === parcels.length) return;
  const covered = new Set(known.flatMap((parcel) => parcel.positions));
  for (const { details } of prior) {
    if (!details.parcels) for (const position of details.positions) covered.add(position);
  }
  const portion = salePortion(sale, complete ? null : selected);
  // A new parcel cannot make up a manual correction or a changed allocation on an earlier receipt.
  const priorKop = salePortion(sale, selected.filter(({ lineId }) => covered.has(lineId))).totalKop;
  const amountKop = portion.totalKop - Math.max(priorKop, state.totals.paidKop - state.totals.adjustmentKop);
  if (amountKop <= 0) return;
  const ids = selected.map((line) => line.lineId);
  await appendPayment(strapi, locked, state, { kind: "collection", amountKop }, {
    actor: "carrier", key: parcels.map((parcel) => parcel.reference), positions: ids, parcels,
  });
  await recordChange(strapi, locked, "payment", "carrier");
  await strapi.service(ORDER_REFRESH_UID).schedule(locked, orderId);
}

module.exports = { collectCOD };
