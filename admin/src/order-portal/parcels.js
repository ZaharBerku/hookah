"use strict";

const { verifiedRecipient } = require("../order-tracking/evidence");
const { progressOf, SETTLED, settledEvidence } = require("../order-tracking/progress");
const { notifiedCodes } = require("../order-tracking/push");
const { readTracking, recipientKey, statusStamp, POLL_MS, SWEEP_MS, freshEvidence } = require("../order-tracking/store");
const { MAX_DOCUMENTS } = require("../order-tracking/nova");
const { instant } = require("./conversation");

async function loadTracking(strapi, trx, order) {
  const tracking = await readTracking(trx, order.id, { includeState: true });
  const { shipments, settled } = tracking;
  if (settled && settledEvidence(shipments, recipientKey(order))) {
    const codes = await notifiedCodes(strapi, trx, shipments.map(({ ttn }) => ttn));
    tracking.daily = shipments.every(({ ttn }) => codes.has(ttn));
  }
  return tracking;
}

const exceptions = new Set(["return", "refused", "redirected", "deleted"]);
const problemOf = (problem) => !problem ? null : exceptions.has(problem) ? problem : "pending";
function publicProgress(progress) {
  if (!progress?.total || progress.total < 1 || progress.total > MAX_DOCUMENTS) return null;
  return { total: progress.total, delivered: progress.delivered, problem: problemOf(progress.problem) };
}

function parcelView(order, now = Date.now()) {
  const { tracking } = order;
  const empty = { parcels: [], progress: null, trackingCheckedAt: null, trackingVersion: tracking?.version ?? 0 };
  if (!tracking?.total || tracking.total > MAX_DOCUMENTS || tracking.total < 1) return empty;
  const key = recipientKey(order);
  const manual = tracking.stamp !== undefined && tracking.stamp !== statusStamp(order);
  const progress = progressOf(tracking, key, now, manual, true);
  if (tracking.failedFor === key) progress.problem = "transition";
  const slots = new Map(tracking.shipments.map((item) => [item.slot, item]));
  const interval = tracking.daily ? SWEEP_MS : POLL_MS;
  let latest = null;
  const parcels = Array.from({ length: tracking.total }, (_, index) => {
    const slot = index + 1;
    const shipment = slots.get(slot);
    const carrier = shipment?.carrier;
    const current = carrier?.recipientKey === key && Number.isFinite(carrier.checkedAt) && carrier.checkedAt <= now;
    const checkedAt = current ? instant(carrier.checkedAt) : null;
    if (checkedAt && (!latest || checkedAt > latest)) latest = checkedAt;
    const fresh = freshEvidence(carrier, key, now, interval);
    if (!fresh || !SETTLED.has(carrier.stage) || !verifiedRecipient(shipment, key)) {
      return { slot, stage: fresh && exceptions.has(carrier.stage) ? carrier.stage : "pending", checkedAt };
    }
    const valid = /^[1-9]\d{13}$/.test(shipment.ttn);
    return { slot, stage: carrier.stage, checkedAt, ...(valid && { ttn: shipment.ttn }) };
  });
  return { ...empty, parcels, progress: publicProgress(progress), trackingCheckedAt: latest };
}

module.exports = { loadTracking, parcelView, publicProgress };
