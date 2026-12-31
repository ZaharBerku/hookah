"use strict";

const { recordReceipts } = require("./collection");
const { recordCarrierProgress, verifiedHandoff } = require("../order-portal/fulfillment");
const { SHIPPING_FIELDS, deliveryRecipient } = require("../order-portal/recipient");

const { isDeepStrictEqual } = require("node:util");
const { ORDER_UID, runLockedOrder } = require("../api/order/utils/order-stock");
const { updateOrderStatus } = require("../api/order/utils/order-status");
const { afterCommit } = require("../database/transaction");
const { queueOrderReport } = require("../order-report/events");
const { repairTrackingHeaders } = require("../order-telegram/refresh-worker");
const { wakeShipmentReviews } = require("../order-telegram/shipment-reviews");
const { queueActiveRefresh } = require("../order-telegram/active-scheduler");
const { STATUS } = require("../api/order/utils/order-domain");
const { BLOCKED, reviewObservation, provenReceipt, uncertainMovement } = require("./evidence");
const { binding, readReviews, reserved, updateEvidence, waybillKey } = require("./reviews");
const { getDocuments } = require("./nova");
const { PROBLEM_PRIORITY, progressOf, settledEvidence } = require("./progress");
const { notifiedCodes } = require("./push");
const {
  TRACKING, SHIPMENTS, ACTIVE, POLL_MS, SWEEP_MS, trackingConfig, readTracking, recipientKey,
  statusStamp,
} = require("./store");
const { novaName } = require("./uk");

const orderOf = (strapi, id) => strapi.db.query(ORDER_UID).findOne({
  where: { id },
  select: ["id", "documentId", "orderStatus", "statusChangedAt", "createdAt", "updatedAt", ...SHIPPING_FIELDS],
});

// An order waits for the daily sweep only while nothing but a carrier notification can move it.
const sweepInterval = async (strapi, trx, row, { shipments }, key) => {
  if (row.settled_at == null || !settledEvidence(shipments, key)) return POLL_MS;
  const codes = await notifiedCodes(strapi, trx, shipments.map(({ ttn }) => ttn));
  return codes.size === shipments.length ? SWEEP_MS : POLL_MS;
};

const confirmsNotifications = async (strapi, trx, shipments, rows) => {
  const codes = await notifiedCodes(strapi, trx, shipments.map(({ ttn }) => ttn));
  return codes.size === shipments.length && shipments.every(({ ttn }) => codes.get(ttn) === String(rows?.get(ttn)?.StatusCode));
};

const claim = (strapi, id, at, { live, onDemand }) => runLockedOrder(strapi, id, async ({ trx }) => {
  const row = await trx(TRACKING).where({ order_id: id }).first();
  if (!row?.total) return null;
  const order = await orderOf(strapi, id);
  if (!ACTIVE.includes(order.orderStatus)) return null;
  const state = await readTracking(trx, id);
  if (!state.shipments.length) return null;
  if (live && !onDemand && row.sweep_at != null &&
    Number(row.sweep_at) >= at - at % await sweepInterval(strapi, trx, row, state, recipientKey(order))) return null;
  const pollId = Math.max(at, Number(row.poll_at) + 1);
  if (live) {
    const claimTimes = { poll_at: pollId, settled_at: null, ...(!onDemand && { sweep_at: at }) };
    await trx(TRACKING).where({ order_id: id }).update(claimTimes);
  }
  return { order, state, at, pollId, stamp: row.status_stamp };
});

const counters = (keys) => Object.fromEntries(keys.map((key) => [key, 0]));

const countPrediction = ({ stages, identities, problems }, shipments, problem) => {
  for (const { carrier } of shipments) {
    stages[Object.hasOwn(stages, carrier.stage) ? carrier.stage : "unknown"] += 1;
    identities[Object.hasOwn(identities, carrier.identity) ? carrier.identity : "unavailable"] += 1;
  }
  if (problem) problems[Object.hasOwn(problems, problem) ? problem : "unknown"] += 1;
};

const withCurrentPoll = (strapi, snapshot, { now, live, signal }, work) => {
  const { order, state, at } = snapshot;
  const id = order.id;
  return runLockedOrder(strapi, id, async (context) => {
    const { trx } = context;
    const tracking = trx(TRACKING).where({ order_id: id });
    const current = await tracking.clone().first();
    if (!current || (live && (Number(current.poll_at) !== snapshot.pollId || trackingConfig(strapi).mode !== "live")) ||
      current.status_stamp !== snapshot.stamp || !isDeepStrictEqual(await orderOf(strapi, id), order) ||
      !isDeepStrictEqual(await readTracking(trx, id), state)) return "stale";

    const checkedAt = now();
    if (signal?.aborted || checkedAt < at || checkedAt - at > 60_000) return "stale";
    return work({ context, trx, tracking, current, checkedAt });
  });
};

const collectionKey = (shipment, key) => {
  if (BLOCKED.has(shipment.carrier.stage)) return null;
  return provenReceipt(shipment, key) ? key : shipment.collectedFor;
};

const saveShipments = async (trx, id, shipments, key, recoverySnapshot) => {
  let collectionChanged = false;
  for (const [index, shipment] of shipments.entries()) {
    const { slot, ttn, carrier, confirmedFor, collectedFor } = shipment;
    const collected = collectionKey(shipment, key);
    if ((collectedFor === key) !== (collected === key)) collectionChanged = true;
    const fields = { collected_for: collected };
    if (!recoverySnapshot || (BLOCKED.has(recoverySnapshot[index].carrier?.stage) && !BLOCKED.has(carrier.stage))) {
      fields.carrier = JSON.stringify(carrier);
    }
    if (!recoverySnapshot) fields.confirmed_for = confirmedFor;
    const changed = await trx(SHIPMENTS).where({ order_id: id, slot, ttn }).update(fields);
    if (changed !== 1) throw new Error("Shipment changed during reconciliation");
  }
  return collectionChanged;
};

const reconcile = (strapi, snapshot, rows, options, summary) => {
  const { order, state } = snapshot;
  const { id } = order;
  const key = recipientKey(order);
  let transition;
  return withCurrentPoll(strapi, snapshot, options, async ({ context, trx, tracking, current, checkedAt }) => {
    const reviews = options.live && (await readReviews(strapi, trx, [id])).get(id);
    const changes = [];
    const shipments = state.shipments.map((shipment) => {
      const entry = reviews && reviews.get(shipment.slot);
      const bound = entry && !reserved(entry) && entry.ttnKey === waybillKey(shipment.ttn);
      const prior = bound ? entry.evidence : null;
      const result = reviewObservation(shipment, order, rows, key, checkedAt, prior);
      if (result.review !== prior || (entry && !bound)) {
        changes.push({ entry, next: binding(id, shipment, state.total, bound ? entry.origin : null), evidence: result.review });
      }
      return result.shipment;
    });
    const manual = snapshot.stamp !== statusStamp(order);
    const { total, problem, accepted, delivered } = progressOf({ ...state, shipments }, key, checkedAt, manual);
    const complete = total > 0 && !manual && !problem && rows?.size === total;
    const done = complete && delivered === total;
    const ship = complete && accepted === total && order.orderStatus !== STATUS.shipped;
    const outcome = done ? "done" : ship ? "shipped" : problem ? "problem" : "waiting";
    if (!options.live) {
      countPrediction(summary, shipments, problem);
      return outcome;
    }

    if (done || ship) transition = { shipments, changes, done };
    for (const { entry, next, evidence } of changes) await updateEvidence(strapi, trx, entry, next, evidence);
    if (changes.length) afterCommit(context, () => wakeShipmentReviews(strapi, id));
    const collectionChanged = await saveShipments(trx, id, shipments, key);
    await recordCarrierProgress(strapi, context, {
      verified: accepted > 0 || verifiedHandoff(state.shipments, key, checkedAt),
      uncertain: shipments.some((shipment) => uncertainMovement(shipment, order, rows, checkedAt)),
      unverifiedMovement: shipments.some(({ carrier }) =>
        carrier.identity === "missing" && ["accepted", "delivered"].includes(carrier.stage)),
    });
    if (collectionChanged || done) await recordReceipts(strapi, context, order, done);
    if (done || ship) {
      const orderStatus = done ? STATUS.done : STATUS.shipped;
      const saved = await updateOrderStatus(strapi, order, {
        orderStatus, statusChangedBy: novaName, statusChangedAt: new Date(checkedAt), statusCommentId: null,
      }, { actor: "carrier" });
      if (saved?.id !== id || saved.orderStatus !== orderStatus) throw new Error("Tracking transition was not saved");
      const stamp = statusStamp(saved);
      await tracking.update({ status_stamp: stamp, pending_header: stamp, failed_for: null });
    } else if (current.failed_for != null) {
      await tracking.update({ failed_for: null });
    }
    // Only a regular sweep that saw every notified status in a normal state returns the order to the daily sweep.
    if (!options.onDemand && settledEvidence(shipments, key) &&
      await confirmsNotifications(strapi, trx, shipments, rows)) {
      await trx(TRACKING).where({ order_id: id }).update({ settled_at: checkedAt });
    }
    if (collectionChanged) queueOrderReport(strapi, id);
    queueActiveRefresh(strapi);
    return outcome;
  }).catch(async (error) => {
    if (!transition) throw error;
    // The rollback released the order lock. A newer poll or manual edit may already have won.
    await withCurrentPoll(strapi, snapshot, options, async ({ context, trx, tracking }) => {
      const reviews = (await readReviews(strapi, trx, [id])).get(id);
      for (const { next, evidence } of transition.changes) {
        await updateEvidence(strapi, trx, reviews?.get(next.slot), next, evidence);
      }
      if (transition.changes.length) afterCommit(context, () => wakeShipmentReviews(strapi, id));
      const collectionChanged = await saveShipments(trx, id, transition.shipments, key, state.shipments);
      await recordCarrierProgress(strapi, context, { verified: true });
      if (collectionChanged || transition.done) await recordReceipts(strapi, context, order, transition.done);
      await tracking.update({ failed_for: key });
      if (collectionChanged) queueOrderReport(strapi, id);
      queueActiveRefresh(strapi);
    });
    return "failed";
  });
};

const pollOrder = async (strapi, id, options, summary) => {
  const { apiKey, now, fetchImpl, signal } = options;
  let rows = null;
  try {
    const snapshot = await claim(strapi, id, now(), options);
    if (!snapshot || signal?.aborted) return { outcome: "skipped", rows };
    rows = await getDocuments({
      apiKey, shipments: snapshot.state.shipments, phoneNumber: deliveryRecipient(snapshot.order).phoneNumber, signal, fetchImpl,
    });
    if (signal?.aborted) return { outcome: "skipped", rows };
    const outcome = await reconcile(strapi, snapshot, rows, options, summary);
    return { outcome: outcome ?? "stale", rows };
  } catch {
    return { outcome: "failed", rows };
  }
};

const syncOrder = async (strapi, id, { now = Date.now, fetchImpl, signal } = {}) => {
  const { mode, apiKey } = trackingConfig(strapi);
  if (mode !== "live" || signal?.aborted) return { outcome: "skipped", codes: null };
  const { outcome, rows } = await pollOrder(strapi, id, { now, fetchImpl, signal, apiKey, live: true, onDemand: true });
  if (!rows) return { outcome, codes: null };
  const codes = new Map();
  for (const [ttn, { StatusCode: code }] of rows) {
    if (typeof code === "string" || Number.isInteger(code)) codes.set(ttn, String(code));
  }
  return { outcome, codes };
};

const syncTracking = async (strapi, { now = Date.now, fetchImpl, signal } = {}) => {
  const { mode, apiKey } = trackingConfig(strapi);
  const summary = { mode, done: 0, shipped: 0, waiting: 0, problem: 0, stale: 0, failed: 0 };
  if (mode === "off" || signal?.aborted) return summary;
  const live = mode === "live";
  if (!live) {
    summary.stages = counters([...BLOCKED, "created", "accepted", "delivered", "linked", "retry", "unknown"]);
    summary.identities = counters(["matched", "missing", "mismatch", "unavailable"]);
    summary.problems = counters(PROBLEM_PRIORITY);
  }
  if (live) await repairTrackingHeaders(strapi, signal);
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_UID);
  const candidates = await strapi.db.connection(TRACKING)
    .join(tableName, tableName + ".id", TRACKING + ".order_id")
    .whereIn(tableName + "." + attributes.orderStatus.columnName, ACTIVE)
    .where("total", ">", 0).orderBy("order_id").pluck("order_id");
  for (const id of candidates) {
    if (signal?.aborted) break;
    const { outcome } = await pollOrder(strapi, id, { now, live, signal, apiKey, fetchImpl }, summary);
    if (outcome !== "skipped") summary[outcome] += 1;
  }
  return summary;
};

module.exports = { syncOrder, syncTracking, trackingConfig };
