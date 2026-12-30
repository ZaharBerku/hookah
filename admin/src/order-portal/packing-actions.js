"use strict";

const { isDeepStrictEqual } = require("node:util");
const { ORDER_REFRESH_UID, STATUS } = require("../api/order/utils/order-domain");
const { parseOrderItems } = require("../api/order/utils/order-pricing");
const { tableOf } = require("../api/order/utils/order-tables");
const { AccountError, PROPOSAL } = require("../customer-account/types");
const { queueOrderReport } = require("../order-report/events");
const { commitPricing, proposeChange } = require("./changes");
const { recordChange } = require("./events");
const { basketRefusal, latestProposal } = require("./fulfillment");
const { atCost, calculatePacking, measuredExpense, normalizeParcels } = require("./packing");
const { ordinaryPricing } = require("./pricing");
const { transferWindow } = require("./delivery");
const { finalPrice } = require("./settlement");

const conflict = () => { throw new AccountError(409, "STALE_ORDER"); };
const inputs = (parcels) => parcels?.map(({ parcelId, allocations, costKop, paidBy }) =>
  ({ parcelId, allocations, costKop, paidBy }));

async function packingView(strapi, current, sale, context, money, dispatched = false) {
  const { quote, privateTerms } = sale;
  const latest = current.orderStatus === STATUS.cancelled ? null : await latestProposal(strapi, current.documentId);
  const optional = latest?.state === "pending" && latest.payload.command.kind !== "packing" && !latest.payload.missing?.length;
  const personal = quote.lines.some(atCost);
  const { parcels } = privateTerms;
  if (!personal && !parcels && !quote.requiresCheck && !optional) return {};
  const packingCostKop = measuredExpense(privateTerms, current.orderStatus === STATUS.cancelled);
  const locked = await basketRefusal(strapi, context);
  const held = Boolean(latest?.state === "pending" || latest?.payload.missing?.length || quote.packingPending);
  return {
    packing: {
      reminder: Boolean(money && transferWindow(strapi, current, quote, money, held || locked)?.reminder),
      personal, parcels: inputs(parcels) ?? [], checked: current.checkedRevision === current.contentRevision,
      lines: quote.lines.map(({ lineId, quantity, benefitLabel }, index) => ({
        lineId, quantity, name: current.order[index].name, chargeable: benefitLabel === "at_cost",
      })),
      canEdit: (personal || !!parcels) && !locked && (!latest || latest.state !== "pending" || latest.payload.command.kind === "packing"),
      canWithdraw: optional && !locked,
      canCheck: (!locked || dispatched) && !held && finalPrice(quote) && current.orderStatus === STATUS.confirmed && current.stockReserved &&
        current.checkedRevision !== current.contentRevision && (quote.requiresCheck || personal),
      state: latest?.state === "superseded" ? latest.state : latest?.payload.decision ?? latest?.state ?? null,
      reconcile: !!(latest?.payload.reconcile || (["basketDispatched", "orderDone"].includes(locked) &&
        (held || (!dispatched && current.checkedRevision !== current.contentRevision)))),
      proposedTotalKop: latest?.state === "pending" ? latest.payload.proposal.totalKop : null,
    },
    ...(packingCostKop !== undefined && { packingCostKop }),
  };
}

async function settlePacking(strapi, context, next, actor) {
  const { orders, trx, orderId } = context;
  const c = orders.columns;
  const initial = context.row[c.originalItems] == null && parseOrderItems(context.row[c.order]);
  const items = next.order.map(({ packingPending, ...line }) => ({ ...line, position: line.lineId }));
  await tableOf(trx, orders).where("id", orderId).update({
    [c.order]: JSON.stringify(items), ...(initial && { [c.originalItems]: JSON.stringify(initial) }),
  });
  await commitPricing(strapi, context, next);
  await recordChange(strapi, context, "packing", actor, { content: true, accepting: true });
  await strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { proposal: true });
  queueOrderReport(strapi, orderId);
}

async function recordPacking({ strapi, staffId }, context, sale, parcels, latest) {
  const { row, orders: { columns: c } } = context;
  const { quote, privateTerms } = sale;
  const personal = quote.lines.some(atCost);
  if ((!personal && !privateTerms.parcels) || (latest?.state === "pending" && latest.payload.command.kind !== "packing")) conflict();
  const allocation = normalizeParcels(quote.lines, parcels);
  const totals = calculatePacking(quote.lines, allocation);
  const same = isDeepStrictEqual(allocation, inputs(privateTerms.parcels));
  if (same && (!quote.packingPending || latest?.state === "pending")) {
    return { ...totals, proposalId: latest?.state === "pending" ? latest.payload.proposal.proposalId : null };
  }
  const confirmedAt = new Date().toISOString();
  const measured = allocation.map((parcel) => ({ ...parcel, confirmedAt, confirmedBy: String(staffId) }));
  const terms = { ...privateTerms, parcels: measured };
  delete terms.previousPackingCostKop;
  const { packingPending, ...previous } = quote;
  const order = parseOrderItems(row[c.order]);
  if (!personal) {
    await settlePacking(strapi, context, { order, quote, privateTerms: terms }, "admin");
    return { ...totals, proposalId: null };
  }
  const next = {
    privateTerms: terms,
    quote: { ...previous, ...totals, minimumLost: !!quote.minimumLost, requiresCheck: true, previousTotalKop: quote.totalKop },
    order: order.map((line, i) => {
      const { packingKop, ...salePricing } = line.salePricing;
      if (i === 0) salePricing.packingKop = totals.packingKop;
      return { ...line, salePricing };
    }),
  };
  const regular = ordinaryPricing(next);
  const ordinary = totals.totalKop > regular.quote.totalKop ? regular : null;
  const chosen = ordinary && isDeepStrictEqual(privateTerms.declinedOrdinary, ordinary.quote);
  if ((ordinary && !chosen) || quote.totalKop === null || totals.totalKop > quote.totalKop) {
    await commitPricing(strapi, context, {
      privateTerms: terms, quote: { ...quote, requiresCheck: true, packingPending: true },
    });
    const { proposal } = await proposeChange(strapi, context, sale, next, { kind: "packing" },
      { staffId, at: confirmedAt }, latest?.payload.missing ?? [], false, ordinary);
    return { ...totals, proposalId: proposal.proposalId };
  }
  if (latest?.state === "pending" || (latest?.state === "declined" && latest.payload.command.kind === "packing")) {
    await strapi.db.query(PROPOSAL).update({ where: { id: latest.id }, data: { state: "superseded" } });
  }
  await settlePacking(strapi, context, next, "admin");
  return { ...totals, proposalId: null };
}

async function packingAction(manager, context, sale, current, input, view) {
  const { strapi, staffId } = manager;
  const { orderId, trx, orders } = context;
  if (!current.stockReserved || (input.kind !== "checkContents" && await basketRefusal(strapi, context))) conflict();
  const latest = await latestProposal(strapi, current.documentId);
  if (input.kind === "recordPacking") return recordPacking(manager, context, sale, input.parcels, latest);
  if (input.kind === "checkContents") {
    if (!view.packing?.canCheck) conflict();
    const c = orders.columns;
    await tableOf(trx, orders).where("id", orderId).update({
      [c.checkedRevision]: current.contentRevision, [c.checkedAt]: new Date(), [c.checkedBy]: String(staffId),
    });
  } else if (input.kind === "withdrawProposal") {
    if (!view.packing?.canWithdraw) conflict();
    await strapi.db.query(PROPOSAL).update({
      where: { id: latest.id }, data: { state: "superseded", payload: { ...latest.payload, withdrawnBy: staffId } },
    });
  } else conflict();
  await recordChange(strapi, context, input.kind, "admin", { receipt: { staffId } });
  await strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { proposal: true });
  return {};
}

module.exports = { packingAction, packingView, settlePacking };
