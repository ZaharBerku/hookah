"use strict";

const { isDeepStrictEqual } = require("node:util");
const { ORDER_UID, runLockedOrder } = require("../api/order/utils/order-stock");
const { queueOrderReport } = require("../order-report/events");
const { refreshOrderHeader } = require("../order-telegram/header");
const { queueActiveRefresh } = require("../order-telegram/active-scheduler");
const { STATUS } = require("../order-telegram/texts");
const { BLOCKED, observe, provenReceipt } = require("./evidence");
const { getDocuments } = require("./nova");
const { PROBLEM_PRIORITY, progressOf } = require("./progress");
const { notifiedCodes } = require("./push");
const {
  TRACKING, SHIPMENTS, RECIPIENT_FIELDS, ACTIVE, POLL_MS, SWEEP_MS, trackingConfig, readTracking, recipientKey,
  statusStamp,
} = require("./store");
const { novaName } = require("./uk");

const orderOf = (strapi, id) => strapi.db.query(ORDER_UID).findOne({
  where: { id },
  select: ["id", "documentId", "orderStatus", "statusChangedAt", "createdAt", "updatedAt", ...RECIPIENT_FIELDS],
});

const SETTLED = new Set(["created", "accepted", "delivered"]);

// An order waits for the daily sweep only while nothing but a carrier notification can move it.
const sweepInterval = async (strapi, trx, row, { shipments }, key) => {
  if (row.settled_at == null || !shipments.length ||
    shipments.some(({ carrier }) => carrier?.recipientKey !== key || !SETTLED.has(carrier.stage))) return POLL_MS;
  const codes = await notifiedCodes(strapi, trx, shipments.map(({ ttn }) => ttn));
  return codes.size === shipments.length ? SWEEP_MS : POLL_MS;
};

const confirmsNotifications = async (strapi, trx, shipments, rows) => {
  const codes = await notifiedCodes(strapi, trx, shipments.map(({ ttn }) => ttn));
  return shipments.length > 0 && codes.size === shipments.length && shipments.every(({ ttn }) => {
    const code = codes.get(ttn);
    return code == null || code === String(rows?.get(ttn)?.StatusCode);
  });
};

const claim = (strapi, id, at, { live, onDemand }) => runLockedOrder(strapi, id, async ({ trx }) => {
  const row = await trx(TRACKING).where({ order_id: id }).first();
  if (!row?.total) return null;
  const order = await orderOf(strapi, id);
  if (!ACTIVE.includes(order.orderStatus)) return null;
  const state = await readTracking(trx, id);
  if (live && !onDemand && row.sweep_at != null &&
    Number(row.sweep_at) >= at - at % await sweepInterval(strapi, trx, row, state, recipientKey(order))) return null;
  if (live) {
    const claimTimes = onDemand ? { poll_at: at, settled_at: null } : { poll_at: at, sweep_at: at, settled_at: null };
    await trx(TRACKING).where({ order_id: id }).update(claimTimes);
  }
  return { order, state, at, stamp: row.status_stamp };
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
  return runLockedOrder(strapi, id, async ({ trx }) => {
    const tracking = trx(TRACKING).where({ order_id: id });
    const current = await tracking.clone().first();
    if (!current || (live && Number(current.poll_at) !== at) ||
      current.status_stamp !== snapshot.stamp || !isDeepStrictEqual(await orderOf(strapi, id), order) ||
      !isDeepStrictEqual(await readTracking(trx, id), state)) return "stale";

    const checkedAt = now();
    if (signal?.aborted || checkedAt < at || checkedAt - at > 60_000) return "stale";
    return work({ trx, tracking, current, checkedAt });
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
    if (!recoverySnapshot || (recoverySnapshot[index].carrier?.stage === "mismatch" && carrier.stage !== "mismatch")) {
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
  let transitionShipments;
  return withCurrentPoll(strapi, snapshot, options, async ({ trx, tracking, current, checkedAt }) => {
    const shipments = state.shipments.map((shipment) => observe(shipment, order, rows, key, checkedAt));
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

    if (done || ship) transitionShipments = shipments;
    const collectionChanged = await saveShipments(trx, id, shipments, key);
    if (done || ship) {
      const orderStatus = done ? STATUS.done : STATUS.shipped;
      const saved = await strapi.documents(ORDER_UID).update({
        documentId: order.documentId,
        data: { orderStatus, statusChangedBy: novaName, statusChangedAt: new Date(checkedAt), statusCommentId: null },
      });
      if (saved?.id !== id || saved.orderStatus !== orderStatus) throw new Error("Tracking transition was not saved");
      const stamp = statusStamp(saved);
      await tracking.update({ status_stamp: stamp, pending_header: stamp, failed_for: null });
    } else if (current.failed_for != null) {
      await tracking.update({ failed_for: null });
    }
    // Only a regular sweep that saw every notified status returns the order to the daily sweep.
    if (!options.onDemand && await confirmsNotifications(strapi, trx, shipments, rows)) {
      await trx(TRACKING).where({ order_id: id }).update({ settled_at: checkedAt });
    }
    if (collectionChanged) queueOrderReport(strapi, id);
    queueActiveRefresh(strapi);
    return outcome;
  }).catch(async (error) => {
    if (!transitionShipments) throw error;
    // The rollback released the order lock. A newer poll or manual edit may already have won.
    await withCurrentPoll(strapi, snapshot, options, async ({ trx, tracking }) => {
      const collectionChanged = await saveShipments(trx, id, transitionShipments, key, state.shipments);
      await tracking.update({ failed_for: key });
      if (collectionChanged) queueOrderReport(strapi, id);
      queueActiveRefresh(strapi);
    });
    return "failed";
  });
};

const repairHeaders = async (strapi, signal) => {
  const db = strapi.db.connection;
  const pending = await db(TRACKING).whereNotNull("pending_header").select("order_id", "pending_header");
  for (const row of pending) {
    if (signal?.aborted) return;
    try {
      const outcome = await refreshOrderHeader(strapi, row.order_id);
      if (outcome !== "off") await db(TRACKING).where(row).update({ pending_header: null });
    } catch {
      strapi.log.warn("Tracking header refresh deferred");
    }
  }
};

const pollOrder = async (strapi, id, options, summary) => {
  const { apiKey, now, fetchImpl, signal } = options;
  let rows = null;
  try {
    const snapshot = await claim(strapi, id, now(), options);
    if (!snapshot || signal?.aborted) return { outcome: "skipped", rows };
    rows = await getDocuments({
      apiKey, shipments: snapshot.state.shipments, phoneNumber: snapshot.order.phoneNumber, signal, fetchImpl,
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
  if (live) await repairHeaders(strapi, signal);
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
