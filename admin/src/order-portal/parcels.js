"use strict";

const { ACTIVE, STATUS } = require("../api/order/utils/order-domain");
const { buyerObservation, verifiedRecipient } = require("../order-tracking/evidence");
const { PROBLEM_PRIORITY, SETTLED, settledEvidence } = require("../order-tracking/progress");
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

function parcelView(order, now = Date.now()) {
  const { tracking } = order;
  const empty = { parcels: [], progress: null, trackingCheckedAt: null, trackingVersion: tracking?.version ?? 0 };
  if (!Number.isInteger(tracking?.total) || tracking.total > MAX_DOCUMENTS || tracking.total < 1) return empty;
  const key = recipientKey(order);
  const active = ACTIVE.includes(order.orderStatus);
  const manual = tracking.stamp !== undefined && tracking.stamp !== statusStamp(order);
  const slots = new Map(tracking.shipments.map((item) => [item.slot, item]));
  const interval = tracking.daily ? SWEEP_MS : POLL_MS;
  let pending = manual || tracking.failedFor === key;
  let latest = null;
  const parcels = Array.from({ length: tracking.total }, (_, index) => {
    const slot = index + 1;
    const shipment = slots.get(slot);
    const carrier = buyerObservation(shipment, key, now);
    const checkedAt = instant(carrier?.checkedAt);
    if (checkedAt && (!latest || checkedAt > latest)) latest = checkedAt;
    if (checkedAt && exceptions.has(carrier.stage)) return { slot, stage: carrier.stage, checkedAt };
    if (!checkedAt || !SETTLED.has(carrier.stage) || !verifiedRecipient({ carrier, confirmedFor: shipment.confirmedFor }, key)) {
      return { slot, stage: active ? "pending" : "missing", checkedAt };
    }
    if (shipment.carrier.stage === "retry" || !freshEvidence(carrier, key, now, interval)) pending = true;
    const valid = /^[1-9]\d{13}$/.test(shipment.ttn);
    return { slot, stage: carrier.stage, checkedAt, ...(valid && { ttn: shipment.ttn }) };
  });
  const stages = new Set(parcels.map((parcel) => parcel.stage));
  const exception = PROBLEM_PRIORITY.find((stage) => exceptions.has(stage) && stages.has(stage));
  const incomplete = stages.has("pending") || stages.has("missing");
  const received = parcels.filter((parcel) => parcel.stage === "delivered").length;
  const delivered = !received && (incomplete || exception || order.orderStatus === STATUS.done) ? null : received;
  const problem = exception ?? (active && (incomplete || pending) ? "pending" : incomplete ? "missing" : null);
  return { ...empty, parcels, progress: { total: tracking.total, delivered, problem }, trackingCheckedAt: latest };
}

module.exports = { loadTracking, parcelView };
