"use strict";

const { isDeepStrictEqual } = require("node:util");
const { isClosed, ORDER_REFRESH_UID } = require("../api/order/utils/order-domain");
const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { PROPOSAL, withCustomerAccess } = require("../customer-account/types");
const { savePricing } = require("../customer-account/pricing-snapshot");
const { recordChange } = require("./events");
const { agreement } = require("./pricing");
const { secret } = require("./types");

const proposals = (strapi, work) => withCustomerAccess(() => work(strapi.db.query(PROPOSAL)));

async function pendingProposal(strapi, order) {
  if (isClosed(order.orderStatus)) return;
  const row = await proposals(strapi, (query) => query.findOne({
    where: { orderDocumentId: order.documentId, state: "pending", revision: order.revision },
  }));
  return row?.payload.proposal;
}

async function staffProposalStates(strapi, orders) {
  const sales = new Map(orders.filter((order) => order.checkoutVersion === 2).map((order) => [order.documentId, order]));
  const states = new Map();
  if (!sales.size) return states;
  const table = getTable(strapi, PROPOSAL, []);
  const rows = await strapi.db.transaction(({ trx }) => {
    const latest = tableOf(trx, table).select("order_document_id").max("revision")
      .whereIn("order_document_id", [...sales.keys()]).groupBy("order_document_id");
    return tableOf(trx, table).select("order_document_id", "revision", "state")
      .jsonExtract("payload", "$.proposal.unavailable", "unavailable")
      .whereIn(["order_document_id", "revision"], latest);
  });
  for (const { order_document_id: id, revision, state, unavailable } of rows) {
    const order = sales.get(id);
    if (state === "pending") {
      const retired = revision < order.revision || isClosed(order.orderStatus);
      const blocked = unavailable === true || unavailable === "true" || unavailable === 1;
      states.set(id, retired ? "superseded" : blocked ? "unavailable" : "pending");
    } else if (["accepted", "declined", "superseded"].includes(state)) states.set(id, state);
  }
  return states;
}

async function missingStock(strapi, orderDocumentId) {
  const latest = await proposals(strapi, (query) => query.findOne({
    where: { orderDocumentId }, orderBy: { revision: "desc" }, select: ["payload"],
  }));
  return latest?.payload.missing ?? [];
}

async function clearMissingStock(strapi, orderDocumentId) {
  const latest = await proposals(strapi, (query) => query.findOne({
    where: { orderDocumentId }, orderBy: { revision: "desc" },
  }));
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

async function proposeChange(strapi, context, sale, next, command, author, missing, unavailable = false) {
  const { row, orders: { columns: c } } = context;
  const orderDocumentId = row[c.documentId];
  const proposalId = secret();
  const revision = row[c.revision] + 1;
  const proposal = {
    proposalId, revision, unavailable, previousTotalKop: sale.quote.totalKop, ...next.quote,
    lines: next.quote.lines.map((line, i) => ({ ...line, name: next.order[i].name })),
  };
  await proposals(strapi, async (query) => {
    await query.updateMany({ where: { orderDocumentId, state: "pending" }, data: { state: "superseded" } });
    await query.create({
      data: {
        orderDocumentId, proposalId, revision, state: "pending",
        payload: { command, author, previous: sale.quote, next, proposal, missing },
      },
    });
  });
  await recordChange(strapi, context, "proposal", "command");
  await strapi.service(ORDER_REFRESH_UID).schedule(context, context.orderId, { proposal: true });
  return { outcome: "proposed", proposal };
}

const sameOffer = (proposal, next, frozenLines) => isDeepStrictEqual(
  agreement(proposal.payload.next, frozenLines), JSON.parse(JSON.stringify(agreement(next, frozenLines))),
);

async function commitPricing(strapi, context, next) {
  const { row, orders: { columns: c } } = context;
  await savePricing(strapi, row[c.documentId], row[c.contentRevision] + 1, next.quote, next.privateTerms);
}

module.exports = { pendingProposal, staffProposalStates, missingStock, clearMissingStock, saveMissingStock, applyShortages, proposeChange, sameOffer, commitPricing };
