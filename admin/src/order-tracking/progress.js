"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { BLOCKED } = require("./evidence");
const { MAX_DOCUMENTS } = require("./nova");
const { TRACKING, RECIPIENT_FIELDS, freshEvidence, recipientKey, statusStamp, trackingRows } = require("./store");

const progressOf = ({ total, shipments }, key, now) => {
  const result = { total, registered: shipments.length, delivered: 0, accepted: 0, problem: null };
  if (!total && !shipments.length) return result;
  if (!Number.isInteger(total) || total < 1 || total > MAX_DOCUMENTS || shipments.length !== total ||
    shipments.some(({ slot }, index) => slot !== index + 1)) result.problem = "slots";
  for (const { carrier, confirmedFor } of shipments) {
    if (!carrier) continue;
    const { stage, identity } = carrier;
    if (!freshEvidence(carrier, key, now)) {
      result.problem = "stale";
    } else if (!["accepted", "created", "delivered"].includes(stage)) {
      result.problem = stage === "retry" || BLOCKED.has(stage) ? stage : "unknown";
    } else if (identity !== "matched" && !(identity === "missing" && confirmedFor === key)) {
      result.problem = "verify";
    } else if (stage !== "created") {
      result.accepted += 1;
      if (stage === "delivered") result.delivered += 1;
    }
  }
  return result;
};

const readTrackingProgress = async (strapi, orderIds, now = Date.now()) => {
  const result = new Map();
  for (let i = 0; i < orderIds.length; i += 200) {
    const ids = orderIds.slice(i, i + 200);
    const orders = await strapi.db.query(ORDER_UID).findMany({
      where: { id: { $in: ids } }, select: ["id", "orderStatus", "statusChangedAt", ...RECIPIENT_FIELDS],
    });
    const rows = await trackingRows(strapi.db.connection).clearSelect()
      .select(TRACKING + ".order_id", "status_stamp", "total", "slot", "carrier", "confirmed_for")
      .whereIn(TRACKING + ".order_id", ids).orderBy("slot");
    const grouped = Map.groupBy(rows, (row) => row.order_id);
    for (const order of orders) {
      const group = grouped.get(order.id) ?? [];
      const total = group[0]?.total ?? 0;
      const shipments = group.filter((row) => row.slot != null).map((row) => ({
        slot: row.slot, carrier: JSON.parse(row.carrier), confirmedFor: row.confirmed_for,
      }));
      const progress = progressOf({ total, shipments }, recipientKey(order), now);
      if (total && group[0].status_stamp !== statusStamp(order)) progress.problem = "manual";
      result.set(order.id, progress);
    }
  }
  return result;
};

module.exports = { progressOf, readTrackingProgress };
