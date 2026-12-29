"use strict";

const { isDeepStrictEqual } = require("node:util");
const { PROPOSAL, withCustomerAccess } = require("../customer-account/types");
const { savePricing } = require("../customer-account/pricing-snapshot");
const { recordChange } = require("./events");
const { secret } = require("./types");

const proposals = (strapi, work) => withCustomerAccess(() => work(strapi.db.query(PROPOSAL)));

async function pendingProposal(strapi, order) {
  const row = await proposals(strapi, (query) => query.findOne({
    where: { orderDocumentId: order.documentId, state: "pending", revision: order.revision },
  }));
  return row?.payload.proposal;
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
  return { outcome: "proposed", proposal };
}

const sameOffer = (proposal, next) => isDeepStrictEqual(proposal.payload.next, JSON.parse(JSON.stringify(next)));

async function commitPricing(strapi, context, next) {
  const { row, orders: { columns: c } } = context;
  await savePricing(strapi, row[c.documentId], row[c.contentRevision] + 1, next.quote, next.privateTerms);
}

module.exports = { pendingProposal, missingStock, clearMissingStock, saveMissingStock, applyShortages, proposeChange, sameOffer, commitPricing };
