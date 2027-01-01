"use strict";

const { SHIPPING_FIELDS } = require("../order-portal/recipient");

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { BLOCKED, SETTLED, verifiedRecipient, provenReceipt } = require("./evidence");
const { MAX_DOCUMENTS } = require("./nova");
const { notifiedCodes } = require("./push");
const { readReviews, reserved } = require("./reviews");
const {
  TRACKING, POLL_MS, SWEEP_MS, freshEvidence, recipientKey, statusStamp, trackingConfig, trackingRows,
} = require("./store");

const PROBLEM_PRIORITY = Object.freeze([
  "refused", "return", "redirected", "deleted", "old", "mismatch", "linked",
  "slots", "verify", "manual", "transition", "unknown", "stale", "retry",
]);

const settledEvidence = (shipments, key) => shipments.length > 0 &&
  shipments.every(({ carrier }) => carrier?.recipientKey === key && SETTLED.has(carrier.stage));

const progressOf = ({ total, shipments, daily }, key, now, manual = false) => {
  const result = { total, registered: shipments.length, delivered: 0, accepted: 0, problem: null };
  if (!total && !shipments.length) return result;
  const problems = new Set();
  if (manual) problems.add("manual");
  if (!Number.isInteger(total) || total < 1 || total > MAX_DOCUMENTS || shipments.length !== total ||
    shipments.some(({ slot }, index) => slot !== index + 1)) problems.add("slots");
  for (const shipment of shipments) {
    const { carrier } = shipment;
    if (!carrier) continue;
    const { stage } = carrier;
    if (BLOCKED.has(stage)) {
      problems.add(stage);
    } else if (!freshEvidence(carrier, key, now, daily ? SWEEP_MS : POLL_MS)) {
      problems.add("stale");
    } else if (!SETTLED.has(stage)) {
      problems.add(stage === "retry" || stage === "linked" ? stage : "unknown");
    } else if (provenReceipt(shipment, key)) {
      result.accepted += 1;
      result.delivered += 1;
    } else if (!verifiedRecipient(shipment, key)) {
      problems.add("verify");
    } else if (stage === "accepted") {
      result.accepted += 1;
    }
  }
  result.problem = PROBLEM_PRIORITY.find((problem) => problems.has(problem)) ?? null;
  return result;
};

const readTrackingProgress = async (strapi, orderIds, now = Date.now(), { project } = {}) => {
  const result = new Map();
  for (let i = 0; i < orderIds.length; i += 200) {
    const ids = orderIds.slice(i, i + 200);
    const orders = await strapi.db.query(ORDER_UID).findMany({
      where: { id: { $in: ids } }, select: ["id", "orderStatus", "statusChangedAt", ...SHIPPING_FIELDS],
    });
    const rows = await trackingRows(strapi.db.connection).clearSelect()
      .select(TRACKING + ".order_id", "status_stamp", "failed_for", "settled_at", "total", "slot", "ttn", "carrier", "confirmed_for")
      .whereIn(TRACKING + ".order_id", ids).orderBy("slot");
    const numbers = rows.filter((row) => row.slot != null).map((row) => row.ttn);
    const notified = await notifiedCodes(strapi, strapi.db.connection, numbers);
    const grouped = Map.groupBy(rows, (row) => row.order_id);
    const live = trackingConfig(strapi).mode === "live";
    const reviews = live && !project ? await readReviews(strapi, strapi.db.connection, ids) : new Map();
    for (const order of orders) {
      const group = grouped.get(order.id) ?? [];
      const total = group[0]?.total ?? 0;
      const parcels = group.filter((row) => row.slot != null);
      const shipments = parcels.map((row) => ({
        slot: row.slot, ttn: row.ttn, carrier: JSON.parse(row.carrier), confirmedFor: row.confirmed_for,
      }));
      const key = recipientKey(order);
      const daily = group[0]?.settled_at != null && settledEvidence(shipments, key) &&
        parcels.every((row) => notified.has(row.ttn));
      const tracking = { total, shipments, daily, stamp: group[0]?.status_stamp, failedFor: group[0]?.failed_for };
      if (project) {
        result.set(order.id, project({ ...order, tracking }, now));
        continue;
      }
      const manual = tracking.stamp !== statusStamp(order);
      const progress = progressOf(tracking, key, now, manual);
      if (!manual && tracking.failedFor === key) progress.problem = "transition";
      const mismatches = new Set(shipments.filter(({ carrier }) => carrier?.stage === "mismatch").map(({ slot }) => slot));
      for (const entry of reviews.get(order.id)?.values() ?? []) {
        const shipment = shipments.find((item) => item.slot === entry.slot);
        if (reserved(entry) && !shipment) (progress.replacement ??= []).push(entry.slot);
        if (!shipment || reserved(entry) || entry.evidence?.recipientKey !== key) continue;
        const phase = entry.evidence.phase;
        if (["pending", "identity", "approved"].includes(phase)) mismatches.delete(entry.slot);
        if (phase === "pending") (progress.address ??= []).push(entry.slot);
        if (phase === "identity") progress.identity = true;
        if (phase === "approved" && !shipment.carrier?.destinationApproved) (progress.checking ??= []).push(entry.slot);
      }
      if (live && mismatches.size) progress.mismatchSlots = [...mismatches];
      result.set(order.id, progress);
    }
  }
  return result;
};

module.exports = { PROBLEM_PRIORITY, SETTLED, progressOf, readTrackingProgress, settledEvidence };
