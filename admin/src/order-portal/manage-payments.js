"use strict";

const { ORDER_REFRESH_UID, ORDER_UID } = require("../api/order/utils/order-domain");
const { runLockedOrder } = require("../api/order/utils/order-stock");
const { AccountError } = require("../customer-account/types");
const { queueOrderReport } = require("../order-report/events");
const { currentSale } = require("./fulfillment");
const { recordChange } = require("./events");
const { ACTION, hash } = require("./types");
const { paymentState, movement, appendPayment } = require("./payments");
const { kop } = require("./settlement");

const invalid = () => new AccountError(400, "INVALID_PAYMENT");
const denied = () => new AccountError(403, "ORDER_ACCESS");
const actions = new Set(["payment", "refund", "packingCost", "undoRefund", "undoPayment"]);

async function managePayment({ strapi, staffId, ability }, input) {
  const { documentId, actionId, expectedRevision, kind, amountKop, packingKop } = input;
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
    const state = await paymentState(strapi, context, sale.quote);
    const { revision } = current;
    const view = { revision, money: state.money, packingCostKop: state.totals.packingCostKop };
    if (kind === undefined && Object.keys(input).length === 1) return view;
    if (!actions.has(kind) || !Number.isSafeInteger(expectedRevision) ||
        typeof actionId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(actionId) ||
        (kind.startsWith("undo") ? amountKop !== undefined : !kop(amountKop) || (!amountKop && kind !== "packingCost")) ||
        (packingKop !== undefined && (kind !== "refund" || !kop(packingKop)))) throw invalid();
    const actionKey = hash(JSON.stringify(["payment", documentId, actionId]));
    const fingerprint = hash(JSON.stringify([staffId, expectedRevision, kind, amountKop, packingKop]));
    const log = strapi.db.query(ACTION);
    const prior = await log.findOne({ where: { actionKey } });
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new AccountError(409, "ACTION_CONFLICT");
      return view;
    }
    if (expectedRevision !== revision) throw new AccountError(409, "STALE_ORDER");
    const change = movement(state, input);
    if (change?.refusal) throw invalid();
    if (change) {
      const next = await appendPayment(strapi, context, state, change, { actor: "admin", key: actionId, staffId });
      Object.assign(view, next, { revision: revision + 1 });
      await recordChange(strapi, context, kind === "packingCost" ? "expense" : "payment", "admin");
      await strapi.service(ORDER_REFRESH_UID).schedule(context, order.id);
      queueOrderReport(strapi, order.id);
    }
    await log.create({ data: { actionKey, fingerprint, orderDocumentId: documentId, outcome: { revision: view.revision } } });
    return view;
  });
  if (!result) throw denied();
  return result;
}

module.exports = { managePayment };
