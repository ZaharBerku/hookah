"use strict";

const { runTransaction } = require("../database/transaction");
const { requireSession } = require("../customer-account/sessions");
const { PROPOSAL, enabled: accountEnabled } = require("../customer-account/types");
const { changeOrderItems } = require("../api/order/utils/order-item-changes");
const { updateOrderStatus } = require("../api/order/utils/order-status");
const { ORDER_UID, ORDER_REFRESH_UID, STATUS } = require("../api/order/utils/order-domain");
const { withOrderRef, authorize, guestSession, orderView } = require("./access");
const { originalReceipt } = require("./commerce");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { finalPrice } = require("./settlement");
const { basketRefusal } = require("./fulfillment");
const { recordChange } = require("./events");
const { checkoutOwnerKey } = require("./checkout");
const { ACTION, ACCESS, hash, denied, enabled, PortalError } = require("./types");

async function decideProposal(strapi, session, command) {
  const { ref, sessionVersion, expectedRevision, proposalId, decision } = command;
  if (!enabled(strapi) || !accountEnabled(strapi)) throw denied();
  if (!["accept", "decline"].includes(decision) || !Number.isSafeInteger(expectedRevision) ||
      typeof proposalId !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(proposalId)) throw new PortalError(400, "INVALID_ACTION");
  const result = await runTransaction(strapi, async (trx) => {
    const buyer = await requireSession(strapi, trx, session.customerSessionDigest);
    if (buyer.sessionVersion !== sessionVersion) throw denied();
    return withOrderRef(strapi, ref, async (context, record, order) => {
      if (record.source !== "checkout" || record.access !== "manage" || record.customerId !== buyer.customerId) throw denied();
      const proposals = strapi.db.query(PROPOSAL);
      const proposal = await proposals.findOne({ where: { orderDocumentId: order.documentId, proposalId, revision: expectedRevision } });
      if (proposal && proposal.payload.next.privateTerms.ownerKey !== checkoutOwnerKey(order, buyer.customerId)) throw denied();
      const accepted = decision === "accept";
      const state = accepted ? "accepted" : "declined";
      if (proposal?.state !== state) {
        if (proposal?.state !== "pending" || order.revision !== expectedRevision || await basketRefusal(strapi, context) ||
            (accepted && proposal.payload.proposal.unavailable)) throw new PortalError(409, "STALE_ORDER");
        const { command: change, author, next } = proposal.payload;
        if (accepted && next.order.length) {
          const outcome = await changeOrderItems(strapi, order.id, change, { ...author, at: new Date(author.at) }, proposal);
          if (outcome.outcome === "proposed") return { stale: true };
          if (outcome.outcome !== "changed") throw new PortalError(409, "STALE_ORDER");
        }
        await proposals.update({ where: { id: proposal.id }, data: { state } });
        if (!accepted) {
          await recordChange(strapi, context, "declined", "checkout");
          await strapi.service(ORDER_REFRESH_UID).schedule(context, order.id, { proposal: true });
        } else if (!next.order.length) {
          await updateOrderStatus(strapi, order, { orderStatus: STATUS.cancelled, cancelReason: change.reason }, { actor: "checkout" });
        }
      }
      const current = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
      return { outcome: { accepted }, view: await orderView(strapi, trx, record, current) };
    });
  });
  if (result.stale) throw new PortalError(409, "STALE_ORDER");
  return result;
}

async function claimPurchase(strapi, session, command) {
  const { actionId, ref, purchaseId, sessionVersion } = command;
  if (!enabled(strapi) || typeof actionId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(actionId) ||
      typeof purchaseId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(purchaseId)) throw denied();
  return withOrderRef(strapi, ref, async (_context, record, order) => {
    const actor = await authorize(strapi, record, session);
    if (actor.access !== "manage" || !["checkout", "guest"].includes(actor.source) ||
        actor.sessionVersion !== sessionVersion || (actor.source === "guest" && session.customerSessionDigest)) throw denied();
    const orderDocumentId = order.documentId;
    const receipt = await originalReceipt(strapi, orderDocumentId);
    if (!receipt || receipt.purchaseId !== purchaseId || !Number.isFinite(receipt.value)) throw denied();
    if (receipt.contentRevision) {
      const initial = await readPricing(strapi, orderDocumentId, receipt.contentRevision);
      if (!finalPrice(receipt) || !finalPrice(initial?.quote) || initial.quote.totalKop !== receipt.totalKop) throw denied();
      if (order.contentRevision !== receipt.contentRevision) {
        const current = await readPricing(strapi, orderDocumentId, order.contentRevision);
        if (!finalPrice(current?.quote)) throw denied();
      }
    }
    const actions = strapi.db.query(ACTION);
    const actionKey = hash(JSON.stringify(["purchase", orderDocumentId]));
    const fingerprint = hash(JSON.stringify([actionId, sessionVersion, session.sessionDigest]));
    const prior = await actions.findOne({ where: { actionKey } });
    if (prior) return { purchase: prior.fingerprint === fingerprint };
    const outcome = { event: "purchase", transaction_id: purchaseId, currency: "UAH", value: receipt.value };
    await actions.create({ data: { orderDocumentId, actionKey, fingerprint, outcome } });
    return { purchase: true };
  });
}

async function executeOrderAction(strapi, session, command) {
  if (command?.kind === "claimPurchase") return claimPurchase(strapi, session, command);
  if (command?.kind === "decideProposal") return decideProposal(strapi, session, command);
  const { ref, kind, actionId, expectedRevision, payload } = command ?? {};
  if (typeof actionId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(actionId) || !Number.isSafeInteger(expectedRevision)) {
    throw new PortalError(400, "INVALID_ACTION");
  }
  return withOrderRef(strapi, ref, async (context, record, order) => {
    await guestSession(strapi, context.trx, session.sessionDigest);
    const actor = await authorize(strapi, record, session);
    if (actor.source !== "guest") throw denied();
    const orderDocumentId = order.documentId;
    const actionKey = hash(JSON.stringify([orderDocumentId, session.sessionDigest, actionId]));
    const fingerprint = hash(JSON.stringify({ kind, expectedRevision, payload }));
    const actions = strapi.db.query(ACTION);
    const saved = await actions.findOne({ where: { actionKey } });
    if (saved) {
      if (saved.fingerprint !== fingerprint) throw new PortalError(409, "ACTION_CONFLICT");
      return { outcome: saved.outcome, view: await orderView(strapi, context.trx, actor, order) };
    }
    if (order.revision !== expectedRevision) throw new PortalError(409, "STALE_ORDER");
    if (kind !== "cancelTransfer" || !payload || typeof payload !== "object" || Object.keys(payload).length) {
      throw new PortalError(400, "INVALID_ACTION");
    }
    const updated = await strapi.db.query(ACCESS).update({
      where: { orderDocumentId, sessionDigest: session.sessionDigest },
      data: { transferDigest: null, transferExpiresAt: null },
    });
    if (!updated) throw denied();
    await recordChange(strapi, context, kind, actor.source);
    const outcome = { accepted: true };
    await actions.create({ data: { orderDocumentId, actionKey, fingerprint, outcome } });
    const current = await strapi.db.query(ORDER_UID).findOne({ where: { documentId: orderDocumentId } });
    return { outcome, view: await orderView(strapi, context.trx, actor, current) };
  });
}

module.exports = { executeOrderAction };
