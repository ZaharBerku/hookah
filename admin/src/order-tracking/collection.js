"use strict";

const { ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { tableOf } = require("../api/order/utils/order-tables");
const { currentSale, latestProposal } = require("../order-portal/fulfillment");
const { recordChange } = require("../order-portal/events");
const { appendPayment, paymentState } = require("../order-portal/payments");
const { salePortion } = require("../order-portal/portion");
const { finalPrice } = require("../order-portal/settlement");
const { collectedPositions } = require("./collected");

async function collectCOD(strapi, context, order, complete) {
  const { trx, row, orders, orderId } = context;
  const c = orders.columns;
  if (row[c.checkoutVersion] !== 2 || row[c.paymentMethod] !== "cod") return;
  const sale = await currentSale(strapi, context);
  if (!sale || !finalPrice(sale.quote) || (await latestProposal(strapi, order.documentId))?.payload.reconcile) return;
  const { positions } = await collectedPositions(strapi, trx, order);
  const selected = sale.quote.lines.filter(({ lineId }) => complete || positions.includes(lineId));
  if (!selected.length) return;

  // A handoff in this same poll may already have advanced the order revision.
  const locked = { ...context, row: await tableOf(trx, orders).where("id", orderId).first() };
  const state = await paymentState(strapi, locked, sale.quote);
  const collected = new Set(state.entries.flatMap((entry) => entry.kind === "collection" ? entry.details.positions : []));
  if (selected.every(({ lineId }) => collected.has(lineId))) return;
  for (const { lineId } of selected) collected.add(lineId);
  const covered = sale.quote.lines.filter(({ lineId }) => collected.has(lineId));
  const portion = salePortion(sale, complete ? null : covered);
  const amountKop = portion.totalKop - (state.totals.paidKop - state.totals.adjustmentKop);
  if (amountKop <= 0) return;
  const ids = covered.map((line) => line.lineId);
  await appendPayment(strapi, locked, state, { kind: "collection", amountKop }, { actor: "carrier", key: ids, positions: ids });
  await recordChange(strapi, locked, "payment", "carrier");
  await strapi.service(ORDER_REFRESH_UID).schedule(locked, orderId);
}

module.exports = { collectCOD };
