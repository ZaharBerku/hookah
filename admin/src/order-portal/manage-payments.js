"use strict";

const { ORDER_REFRESH_UID, ORDER_UID } = require("../api/order/utils/order-domain");
const { runLockedOrder } = require("../api/order/utils/order-stock");
const { AccountError } = require("../customer-account/types");
const { queueOrderReport } = require("../order-report/events");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { currentSale } = require("./fulfillment");
const { recordChange } = require("./events");
const { ACTION, hash } = require("./types");
const { paymentState, needsRefundChoice, movement, appendPayment } = require("./payments");
const { packingAction, packingView } = require("./packing-actions");
const { kop } = require("./settlement");

const invalid = () => new AccountError(400, "INVALID_PAYMENT");
const denied = () => new AccountError(403, "ORDER_ACCESS");
const actions = new Set(["payment", "refund", "packingCost", "undoRefund", "undoPayment"]);
const packingActions = new Set(["recordPacking", "checkContents", "withdrawProposal"]);

async function managePayment(manager, input) {
  const { strapi, staffId, ability } = manager;
  const { documentId, actionId, expectedRevision, kind, amountKop, packingKop, refundKind } = input;
  if (typeof documentId !== "string" || !documentId || !staffId || !ability.can("admin::customer-account.payments")) throw denied();
  const checker = strapi.plugin("content-manager").service("permission-checker").create({ model: ORDER_UID, userAbility: ability });
  const orders = strapi.db.query(ORDER_UID);
  const order = await orders.findOne({ where: { documentId }, select: ["id"] });
  if (!order) throw denied();
  const result = await runLockedOrder(strapi, order.id, async (context) => {
    const current = await orders.findOne({ where: { id: order.id, documentId } });
    if (!current || !["order", "orderStatus", "paid", "refund"].every((field) => checker.can.read(current, field))) throw denied();
    const sale = await currentSale(strapi, context);
    if (!sale) throw new AccountError(404, "NOT_PRICED");
    const state = await paymentState(strapi, context, sale);
    const { revision } = current;
    const view = async (money = state.money, packingCostKop = state.totals.packingCostKop, version = revision) => ({
      revision: version, money, packingCostKop, paymentHeld: state.paymentHeld,
      ...(needsRefundChoice(state, money) && { refundChoice: true }),
      ...await packingView(strapi, current, sale, context, money, state.dispatched),
    });
    if (kind === undefined && Object.keys(input).length === 1) return view();
    const packing = packingActions.has(kind);
    if ((!actions.has(kind) && !packing) || !Number.isSafeInteger(expectedRevision) ||
        typeof actionId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(actionId) ||
        (packing || kind.startsWith("undo") ? amountKop !== undefined : !kop(amountKop) || (!amountKop && kind !== "packingCost")) ||
        (packingKop !== undefined && (kind !== "refund" || !kop(packingKop))) ||
        (refundKind !== undefined && (kind !== "refund" || !["goods", "advance"].includes(refundKind))) ||
        (kind !== "recordPacking" && input.parcels !== undefined)) throw invalid();
    const actionKey = hash(JSON.stringify(["payment", documentId, actionId]));
    const fingerprint = hash(JSON.stringify([staffId, expectedRevision, kind, amountKop, packingKop,
      ...(packing ? [input.parcels] : []), ...(refundKind ? [refundKind] : [])]));
    const log = strapi.db.query(ACTION);
    const prior = await log.findOne({ where: { actionKey } });
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new AccountError(409, "ACTION_CONFLICT");
      return packing ? prior.outcome : view();
    }
    if (expectedRevision !== revision) throw new AccountError(409, "STALE_ORDER");
    if (packing) {
      const recorded = await packingAction(manager, context, sale, current, input, await view());
      const updated = await orders.findOne({ where: { id: order.id } });
      const next = await readPricing(strapi, documentId, updated.contentRevision);
      const outcome = { revision: updated.revision, contentRevision: updated.contentRevision, ...recorded,
        ...await packingView(strapi, updated, next, context) };
      await log.create({ data: { actionKey, fingerprint, orderDocumentId: documentId, outcome } });
      return outcome;
    }
    if (kind === "packingCost") {
      const { packing } = await view();
      if (packing && (packing.personal || packing.parcels.length)) throw invalid();
    }
    const change = movement(state, input);
    if (change?.refusal) throw invalid();
    let next;
    if (change) {
      next = await appendPayment(strapi, context, state, change, { actor: "admin", key: actionId, staffId });
      await recordChange(strapi, context, kind === "packingCost" ? "expense" : "payment", "admin");
      await strapi.service(ORDER_REFRESH_UID).schedule(context, order.id);
      queueOrderReport(strapi, order.id);
    }
    const version = change ? revision + 1 : revision;
    await log.create({ data: { actionKey, fingerprint, orderDocumentId: documentId, outcome: { revision: version } } });
    return view(next?.money, next?.packingCostKop, version);
  });
  if (!result) throw denied();
  return result;
}

module.exports = { managePayment };
