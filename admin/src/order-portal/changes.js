"use strict";

const { isDeepStrictEqual } = require("node:util");
const { STATUS, isClosed, isDispatched, isBasketClosed, ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { PROPOSAL, withCustomerAccess } = require("../customer-account/types");
const { paymentState, projectFlags } = require("./payments");
const { savePricing } = require("../customer-account/pricing-snapshot");
const { recordChange } = require("./events");
const { agreement } = require("./pricing");
const { parcelCharges } = require("./packing");
const { secret } = require("./types");
const { shipmentRestrictions, latestProposal, handoff } = require("./fulfillment");

const proposals = (strapi, work) => withCustomerAccess(() => work(strapi.db.query(PROPOSAL)));

async function pendingProposal(strapi, order, tracking, events) {
  if (isBasketClosed(order.orderStatus) || tracking.shipments.length || events.some(handoff)) return;
  const row = await proposals(strapi, (query) => query.findOne({
    where: { orderDocumentId: order.documentId, state: "pending", revision: order.revision },
  }));
  if (row?.payload.command.kind === "packing") {
    const { proposal, next } = row.payload;
    return { ...proposal, parcels: parcelCharges(next.quote.lines, next.privateTerms.parcels) };
  }
  return row?.payload.proposal;
}

async function staffProposalStates(strapi, orders) {
  const sales = new Map(orders.filter((order) => order.checkoutVersion === 2).map((order) => [order.documentId, order]));
  const states = new Map();
  if (!sales.size) return states;
  const table = getTable(strapi, PROPOSAL, []);
  const { rows, restricted } = await strapi.db.transaction(async ({ trx }) => {
    const latest = tableOf(trx, table).select("order_document_id").max("revision")
      .whereIn("order_document_id", [...sales.keys()]).groupBy("order_document_id");
    const rows = await tableOf(trx, table).select("order_document_id", "revision", "state")
      .jsonExtract("payload", "$.reconcile", "reconcile")
      .jsonExtract("payload", "$.decision", "decision")
      .jsonExtract("payload", "$.missing[0].quantity", "missing")
      .jsonExtract("payload", "$.proposal.unavailable", "unavailable")
      .whereIn(["order_document_id", "revision"], latest);
    const pending = rows.filter(({ state }) => state === "pending").map((row) => sales.get(row.order_document_id));
    return { rows, restricted: await shipmentRestrictions(strapi, trx, pending) };
  });
  const flag = (value) => value === true || value === "true" || value === 1;
  for (const { order_document_id: id, revision, state, decision, unavailable, reconcile, missing } of rows) {
    const order = sales.get(id);
    if (order.orderStatus === STATUS.cancelled) {
      if (state === "superseded") states.set(id, state);
      continue;
    }
    const closed = isClosed(order.orderStatus);
    const shortage = missing != null && !closed && !flag(reconcile);
    const set = (label) => states.set(id, shortage ? label + "Shortage" : label);
    if (flag(reconcile) || (state === "pending" && (isDispatched(order.orderStatus) || restricted.has(id)))) {
      set("reconcile");
    } else if (state === "pending") {
      const retired = revision < order.revision || closed;
      set(retired ? "superseded" : flag(unavailable) ? "unavailable" : "pending");
    } else if (state === "declined" && (decision === "change" || decision === '"change"')) {
      set("changeRequested");
    } else if (["accepted", "declined", "superseded"].includes(state)) set(state);
  }
  return states;
}

async function missingStock(strapi, orderDocumentId) {
  const latest = await latestProposal(strapi, orderDocumentId);
  return latest?.payload.missing ?? [];
}

async function clearMissingStock(strapi, orderDocumentId) {
  const latest = await latestProposal(strapi, orderDocumentId);
  if (latest?.payload.missing?.length) await saveMissingStock(strapi, latest, []);
}

async function saveMissingStock(strapi, row, missing) {
  return proposals(strapi, (query) => query.update({
    where: { id: row.id }, data: { payload: { ...row.payload, missing } },
  }));
}

function applyShortages(records, missing) {
  return records.flatMap((record) => {
    const held = missing.find((item) => item.position === record.position);
    if (!held) return record;
    const quantity = Math.min(held.quantity, record.quantity);
    held.quantity -= quantity;
    return [
      { ...record, reason: "supplier_out", stockEffect: "consumed", move: null, quantity },
      ...(quantity < record.quantity ? [{ ...record, quantity: record.quantity - quantity }] : []),
    ];
  });
}

async function proposeChange(strapi, context, sale, next, command, author, missing, unavailable = false, ordinary) {
  const { row, orders: { columns: c } } = context;
  const orderDocumentId = row[c.documentId];
  const proposalId = secret();
  const revision = row[c.revision] + 1;
  const proposal = {
    proposalId, revision, unavailable, ...next.quote, previousTotalKop: sale.quote.totalKop,
    ...(command.kind === "packing" && {
      kind: "packing", previousPackingKop: sale.quote.packingKop,
      ...(ordinary && { ordinary: ordinary.quote }),
    }),
    lines: next.quote.lines.map((line, i) => ({ ...line, name: next.order[i].name })),
  };
  await proposals(strapi, async (query) => {
    await query.updateMany({ where: { orderDocumentId, state: "pending" }, data: { state: "superseded" } });
    await query.create({
      data: {
        orderDocumentId, proposalId, revision, state: "pending",
        payload: { command, author, previous: sale.quote, next, proposal, missing, ...(ordinary && { ordinary }) },
      },
    });
  });
  await recordChange(strapi, context, "proposal", command.kind === "packing" ? "admin" : "command", {
    content: command.kind === "packing",
  });
  await strapi.service(ORDER_REFRESH_UID).schedule(context, context.orderId, { proposal: true });
  return { outcome: "proposed", proposal };
}

const sameOffer = (proposal, next, frozenLines) => isDeepStrictEqual(
  agreement(proposal.payload.next, frozenLines), JSON.parse(JSON.stringify(agreement(next, frozenLines))),
);

async function commitPricing(strapi, context, next) {
  const { row, orders: { columns: c } } = context;
  await savePricing(strapi, row[c.documentId], row[c.contentRevision] + 1, next.quote, next.privateTerms);
  const { money } = await paymentState(strapi, context, next);
  await projectFlags(context, money);
}

module.exports = { pendingProposal, staffProposalStates, missingStock, clearMissingStock, saveMissingStock, applyShortages, proposeChange, sameOffer, commitPricing };
