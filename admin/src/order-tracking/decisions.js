"use strict";

const { runLockedOrder } = require("../api/order/utils/order-stock");
const { currentSale } = require("../order-portal/fulfillment");
const { queueActiveRefresh } = require("../order-telegram/active-scheduler");
const { activePositions, queueTrackingCheck, recordTrackingChange } = require("./operations");
const { reservedParcel } = require("./packed");
const { queuePushSync } = require("./push");
const { SHIPMENTS, invalidatePoll, readTracking, trackingConfig } = require("./store");
const { matchesBinding, reviewForToken, saveReview, schedule, shippingOrder, verifiedScope } = require("./reviews");

const stale = { outcome: "stale", orderId: null };
const off = { outcome: "off", orderId: null };

const decideReview = async (strapi, { token, action, actorId, groupId, channelId, threadId, messageId, now = Date.now }) => {
  if (trackingConfig(strapi).mode !== "live") return off;
  if (typeof token !== "string" || !/^[a-f0-9]{32}$/.test(token) || !["yes", "no"].includes(action) ||
    ![actorId, threadId, messageId].every((id) => Number.isSafeInteger(id) && id > 0)) return stale;
  const found = await strapi.db.transaction(({ trx }) => reviewForToken(strapi, trx, token));
  if (!found) return stale;
  const { orderId } = found;
  const answer = await runLockedOrder(strapi, orderId, async (context) => {
    const { trx, row, orders } = context;
    const entry = await reviewForToken(strapi, trx, token);
    if (entry?.id !== found.id || entry.evidence?.phase !== "pending" || entry.decision ||
      entry.messageId !== messageId || !entry.scope || entry.scope.groupId !== groupId ||
      entry.scope.channelId !== channelId || entry.scope.threadId !== threadId ||
      !await matchesBinding(context, entry) || !await verifiedScope(strapi, trx, entry)) return stale;
    if (trackingConfig(strapi).mode !== "live") return off;
    const state = await readTracking(trx, orderId);
    const { total, shipments } = state;
    const shipment = shipments.find((item) => item.slot === entry.slot);
    if (!shipment || entry.slot > total || !["mismatch", "redirected"].includes(shipment.carrier?.stage) ||
      shipment.carrier.recipientKey !== entry.evidence.recipientKey) return stale;

    const at = Number(typeof now === "function" ? now() : now);
    const changes = { id: entry.id, total, token: null, decision: { action, actorId, at } };
    const outcome = action === "yes" ? "approved" : "rejected";
    if (action === "yes") {
      changes.evidence = { ...entry.evidence, phase: "approved" };
      queueTrackingCheck(strapi, context, orderId);
    } else {
      const sale = await currentSale(strapi, context);
      if (sale?.privateTerms.parcels) {
        const parcel = await reservedParcel(strapi, context, sale.privateTerms.parcels, shipment.ttn);
        if (!parcel) return stale;
        changes.decision.parcel = parcel;
      }
      const active = activePositions(row, orders.columns);
      const positions = shipment.positions?.filter((n) => active.has(n));
      changes.positions = positions?.length ? positions : null;
      const deleted = await trx(SHIPMENTS).where({ order_id: orderId, slot: entry.slot, ttn: shipment.ttn }).delete();
      if (deleted !== 1) throw new Error("The shipment changed before rejection");
      await recordTrackingChange(strapi, context, shippingOrder(context), state, { kind: "remove", slot: entry.slot }, at);
      queuePushSync(strapi);
    }
    await saveReview(strapi, trx, { ...changes, ...schedule(outcome) });
    await invalidatePoll(trx, orderId);
    queueActiveRefresh(strapi);
    return { outcome, orderId };
  });
  return answer ?? stale;
};

module.exports = { decideReview };
