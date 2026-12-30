"use strict";

const { runTransaction } = require("../database/transaction");
const { requireSession } = require("../customer-account/sessions");
const { PROPOSAL, enabled: accountEnabled } = require("../customer-account/types");
const { changeOrderItems } = require("../api/order/utils/order-item-changes");
const { updateOrderStatus } = require("../api/order/utils/order-status");
const { ORDER_UID, ORDER_REFRESH_UID, STATUS } = require("../api/order/utils/order-domain");
const { withOrderRef, authorize, guestSession, orderView } = require("./access");
const { originalReceipt, purchaseKey, deferred, settled, firstSettlement } = require("./commerce");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { finalPrice, readPayments, agreedMoney } = require("./settlement");
const { basketRefusal, canFollowUp, latestProposal } = require("./fulfillment");
const { details } = require("./delivery");
const { settlePacking } = require("./packing-actions");
const { recordChange } = require("./events");
const { checkoutOwnerKey } = require("./checkout");
const { ACTION, ACCESS, hash, denied, enabled, PortalError } = require("./types");

async function decideProposal(strapi, session, command) {
  const { ref, sessionVersion, expectedRevision, proposalId, decision } = command;
  if (!enabled(strapi) || !accountEnabled(strapi)) throw denied();
  if (!["accept", "decline", "ordinary", "change", "cancel"].includes(decision) || !Number.isSafeInteger(expectedRevision) ||
      typeof proposalId !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(proposalId)) throw new PortalError(400, "INVALID_ACTION");
  const result = await runTransaction(strapi, async (trx) => {
    const buyer = await requireSession(strapi, trx, session.customerSessionDigest);
    if (buyer.sessionVersion !== sessionVersion) throw denied();
    return withOrderRef(strapi, ref, async (context, record, order) => {
      if (record.source !== "checkout" || record.access !== "manage" || record.customerId !== buyer.customerId) throw denied();
      const proposals = strapi.db.query(PROPOSAL);
      const proposal = await proposals.findOne({ where: { orderDocumentId: order.documentId, proposalId } });
      if (!proposal) throw new PortalError(409, "STALE_ORDER");
      if (proposal.payload.next.privateTerms.ownerKey !== checkoutOwnerKey(order, buyer.customerId)) throw denied();
      const packing = proposal.payload.command.kind === "packing";
      let followUp = false;
      if (packing && proposal.payload.decision === "decline" && ["change", "cancel"].includes(decision)) {
        const latest = await latestProposal(strapi, order.documentId);
        const sale = await readPricing(strapi, order.documentId, order.contentRevision);
        if (latest?.id !== proposal.id || sale?.privateTerms.ownerKey !== proposal.payload.next.privateTerms.ownerKey) {
          throw new PortalError(409, "STALE_ORDER");
        }
        const entries = (await readPayments(strapi, [order])).get(order.documentId);
        followUp = canFollowUp(latest, order, sale.quote, agreedMoney(order, sale.quote, entries));
      }
      if (!followUp && (proposal.payload.followUpRevision ?? proposal.revision) !== expectedRevision) {
        throw new PortalError(409, "STALE_ORDER");
      }
      if (!packing && !["accept", "decline"].includes(decision)) throw new PortalError(409, "STALE_ORDER");
      const accepted = decision === "accept" || decision === "ordinary";
      const state = accepted ? "accepted" : "declined";
      if (!followUp && proposal.state === state) {
        if ((proposal.payload.decision ?? (accepted ? "accept" : "decline")) !== decision) throw new PortalError(409, "STALE_ORDER");
      } else {
        if ((!followUp && proposal.state !== "pending") || order.revision !== expectedRevision || await basketRefusal(strapi, context) ||
            (accepted && proposal.payload.proposal.unavailable)) throw new PortalError(409, "STALE_ORDER");
        const { command: change, author, next } = proposal.payload;
        if (packing) {
          const selected = decision === "ordinary" ? proposal.payload.ordinary : next;
          if (!selected || !order.stockReserved) throw new PortalError(409, "STALE_ORDER");
          await proposals.update({ where: { id: proposal.id }, data: {
            state, payload: { ...proposal.payload, decision, decidedAt: new Date().toISOString(),
              ...(followUp && { followUpRevision: expectedRevision }) },
          } });
          if (accepted) {
            const privateTerms = decision === "accept" && proposal.payload.ordinary
              ? { ...selected.privateTerms, declinedOrdinary: proposal.payload.ordinary.quote } : selected.privateTerms;
            await settlePacking(strapi, context, { ...selected, privateTerms }, "checkout");
          } else if (decision === "cancel") {
            await updateOrderStatus(strapi, order, { orderStatus: STATUS.cancelled, cancelReason: "client_refused" }, { actor: "checkout" });
          } else {
            await recordChange(strapi, context, "declined", "checkout");
            await strapi.service(ORDER_REFRESH_UID).schedule(context, order.id, { proposal: true });
          }
        } else if (accepted && next.order.length) {
          const outcome = await changeOrderItems(strapi, order.id, change, { ...author, at: new Date(author.at) }, proposal);
          if (outcome.outcome === "proposed") return { stale: true };
          if (outcome.outcome !== "changed") throw new PortalError(409, "STALE_ORDER");
        }
        if (!packing) await proposals.update({ where: { id: proposal.id }, data: { state } });
        if (!packing && !accepted) {
          await recordChange(strapi, context, "declined", "checkout");
          await strapi.service(ORDER_REFRESH_UID).schedule(context, order.id, { proposal: true });
        } else if (!packing && !next.order.length) {
          await updateOrderStatus(strapi, order, { orderStatus: STATUS.cancelled, cancelReason: change.reason }, { actor: "checkout" });
        }
      }
      const current = await strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
      return { outcome: { accepted }, view: await orderView(strapi, trx, { ...record, sessionVersion }, current) };
    });
  });
  if (result.stale) throw new PortalError(409, "STALE_ORDER");
  return result;
}

async function paymentDetails(strapi, session, { ref, expectedRevision, sessionVersion, intent }) {
  if (!enabled(strapi) || !accountEnabled(strapi)) throw denied();
  if (!["copy", "view"].includes(intent) || !Number.isSafeInteger(expectedRevision)) throw new PortalError(400, "INVALID_ACTION");
  return runTransaction(strapi, async (trx) => {
    const buyer = await requireSession(strapi, trx, session.customerSessionDigest);
    if (buyer.sessionVersion !== sessionVersion) throw denied();
    return withOrderRef(strapi, ref, async (_context, record, order) => {
      if (record.source !== "checkout" || record.access !== "manage" || record.customerId !== buyer.customerId) throw denied();
      const view = await orderView(strapi, trx, { ...record, sessionVersion }, order);
      if (order.revision !== expectedRevision || !view.transfer) throw new PortalError(409, "STALE_ORDER");
      return { details: details(strapi), amountKop: view.transfer.amountKop, revision: order.revision };
    });
  });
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
    if (!receipt || receipt.purchaseId !== purchaseId || receipt.transaction_id !== String(order.id)) throw denied();
    const late = deferred(receipt);
    let currentQuote;
    if (receipt.contentRevision) {
      const initial = await readPricing(strapi, orderDocumentId, receipt.contentRevision);
      const current = order.contentRevision === receipt.contentRevision
        ? initial : await readPricing(strapi, orderDocumentId, order.contentRevision);
      const owner = checkoutOwnerKey(order, actor.customerId);
      if (actor.source !== "checkout" || !initial?.quote || !current?.quote ||
          initial.quote.totalKop !== receipt.totalKop || initial.quote.packingState !== receipt.packingState ||
          initial.privateTerms.ownerKey !== owner || current.privateTerms.ownerKey !== owner) throw denied();
      if (!late && (!finalPrice(receipt) || !finalPrice(initial.quote))) throw denied();
      currentQuote = current.quote;
    } else if (late) throw denied();
    const actions = strapi.db.query(ACTION);
    const actionKey = purchaseKey(orderDocumentId);
    const fingerprint = hash(JSON.stringify([actionId, sessionVersion, session.sessionDigest]));
    const prior = await actions.findOne({ where: { actionKey } });
    if (prior && prior.fingerprint !== fingerprint) return { purchase: false };
    if (!prior) {
      if (order.orderStatus === STATUS.cancelled) throw denied();
      if (currentQuote && (!settled(currentQuote) || (await latestProposal(strapi, orderDocumentId))?.state === "pending")) throw denied();
    }
    const agreed = late ? await firstSettlement(strapi, order, receipt) : null;
    const value = agreed?.value ?? receipt.value;
    if (!Number.isFinite(value)) throw denied();
    if (prior && (prior.orderDocumentId !== orderDocumentId || prior.outcome.event !== "purchase" ||
        prior.outcome.transaction_id !== purchaseId || prior.outcome.currency !== "UAH" || prior.outcome.value !== value)) throw denied();
    if (!prior) {
      const outcome = { event: "purchase", transaction_id: purchaseId, currency: "UAH", value };
      await actions.create({ data: { orderDocumentId, actionKey, fingerprint, outcome } });
    }
    return { purchase: true, ...(agreed && { receipt: agreed }) };
  });
}

async function executeOrderAction(strapi, session, command) {
  if (command?.kind === "paymentDetails") return paymentDetails(strapi, session, command);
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
      data: { transferDigest: null, transferExpiresAt: null, transferVersion: null },
    });
    if (!updated) throw denied();
    await recordChange(strapi, context, kind, actor.source);
    const outcome = { accepted: true };
    await actions.create({ data: { orderDocumentId, actionKey, fingerprint, outcome } });
    const current = await strapi.db.query(ORDER_UID).findOne({ where: { documentId: orderDocumentId } });
    return { outcome, view: await orderView(strapi, context.trx, { ...actor, transferActive: false }, current) };
  });
}

module.exports = { executeOrderAction };
