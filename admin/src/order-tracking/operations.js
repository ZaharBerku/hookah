"use strict";

const { currentSale, dispatchHeld, recordCarrierProgress, retireTrackedProposal, verifiedHandoff } = require("../order-portal/fulfillment");
const { packingAssignment } = require("./packed");
const { REPLIES } = require("../order-telegram/texts");
const { SHIPPING_FIELDS } = require("../order-portal/recipient");

const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { ORDER_UID, parseOrderItems, runLockedOrder, toInteger } = require("../api/order/utils/order-stock");
const { queueOrderReport } = require("../order-report/events");
const { ORDER_COMMENT_UID, STATUS } = require("../api/order/utils/order-domain");
const { afterCommit } = require("../database/transaction");
const { queueActiveRefresh } = require("../order-telegram/active-scheduler");
const { readOrderTelegramConfig } = require("../order-telegram/settings");
const { queuePushSync } = require("./push");
const { refreshTracking } = require("./scheduler");
const { binding, readReviews, reserved, retireReview, saveReview, schedule, waybillKey } = require("./reviews");
const { correctReceipt } = require("./collection");
const {
  TRACKING, SHIPMENTS, COMMANDS, ACTIVE, trackingConfig, freshEvidence, readTracking, recipientKey, statusStamp,
} = require("./store");
const { replies } = require("./uk");

const CONFIRM_MS = 10 * 60 * 1000;
const reject = (text) => ({ outcome: "rejected", text });
const suffix = (ttn) => ttn.slice(-4);
const progress = (count, total, positions) => ({
  outcome: "tracking",
  text: replies.progress(count, total) + (positions ? replies.withPositions(positions) : ""),
});

const activePositions = (row, columns) => {
  const lines = parseOrderItems(row[columns.order]);
  const active = new Set();
  if (Array.isArray(lines)) {
    // Before the first item change, the order post numbers lines by array index.
    const initial = row[columns.originalItems] == null;
    for (const [index, line] of lines.entries()) {
      if (toInteger(line?.quantity) > 0) {
        active.add(initial ? index + 1 : toInteger(line.position));
      }
    }
  }
  return active;
};

const validatePositions = (active, shipments, { slot, positions }) => {
  const bad = positions.filter((n) => !active.has(n));
  if (bad.length) return reject(replies.badPositions(bad));
  const taken = new Set(shipments.flatMap((entry) => entry.slot === slot ? [] : entry.positions ?? []));
  const conflicts = positions.filter((n) => taken.has(n));
  if (conflicts.length) return reject(replies.takenPositions(conflicts));
};

const validate = async (trx, state, command, recipient, now, order, unchecked) => {
  const { kind, slot, ttn, total } = command;
  if (kind === "resume") {
    if (!state.total || !state.shipments.length) return reject(replies.absent);
    const row = await trx(TRACKING).where({ order_id: order.id }).first("status_stamp");
    if (row.status_stamp === statusStamp(order)) return reject(replies.running);
    return { summary: replies.resume };
  }
  const current = state.shipments.find((entry) => entry.slot === slot);
  if (kind === "remove") {
    if (reserved(state.reviews.get(slot))) return { summary: replies.clearReservation(slot) };
    if (!current) return reject(replies.absent);
    return { summary: replies.remove(slot, suffix(current.ttn)) };
  }
  if (kind === "total") {
    if (!state.total) return reject(replies.absent);
    if (total === state.total) return reject(replies.same);
    const slots = [...state.shipments, ...state.reservations];
    const removed = slots.filter((entry) => entry.slot > total)
      .map((entry) => reserved(entry) ? replies.reservation(entry.slot) : `№${entry.slot} (…${suffix(entry.ttn)})`);
    return { summary: replies.total(state.total, total, removed, removed.length === slots.length) };
  }
  if (kind === "verify") {
    if (current?.ttn !== ttn) return reject(replies.absent);
    if (unchecked || current.carrier?.identity !== "missing" ||
      !freshEvidence(current.carrier, recipient, now().getTime())) {
      return reject(replies.blocked);
    }
    if (current.confirmedFor === recipient) return reject(replies.verified);
    return { summary: replies.verify(slot, suffix(ttn)) };
  }
  if (state.total && state.total !== total) return reject(replies.conflict);
  if (kind === "positions") {
    if (current?.ttn !== ttn) return reject(replies.absent);
    if (!current.positions) return {};
    if (isDeepStrictEqual(current.positions, command.positions)) {
      return progress(state.shipments.length, total, current.positions);
    }
    return { summary: replies.changePositions(slot, current.positions, command.positions) };
  }
  if (kind === "replace" && !current) return reject(replies.absent);
  if (await trx(SHIPMENTS).where({ ttn }).first("slot")) return reject(replies.used);
  if (kind === "add") return current ? reject(replies.occupied) : {};
  const summary = replies.replace(slot, suffix(current.ttn), suffix(ttn));
  const positions = command.positions ?? current.positions;
  return { summary: positions ? summary + replies.withPositions(positions) : summary };
};

const mutate = async (strapi, trx, orderId, state, command, recipient, order, origin) => {
  const { kind, slot, ttn } = command;
  let total = command.total ?? state.total;
  let count = state.shipments.length;
  const shipments = () => trx(SHIPMENTS).where({ order_id: orderId });
  if (kind === "remove") {
    count -= await shipments().where({ slot }).delete();
  } else if (kind === "total") {
    count -= await shipments().where("slot", ">", total).delete();
  } else if (kind === "verify") {
    await shipments().where({ slot, ttn }).update({ confirmed_for: recipient });
  } else if (kind === "positions") {
    await shipments().where({ slot, ttn }).update({ positions: JSON.stringify(command.positions) });
  } else if (kind !== "resume") {
    const contents = command.positions ? { positions: JSON.stringify(command.positions) } : {};
    // Another order can claim the number after validation. Roll back the replacement too.
    try {
      await trx.transaction(async (savepoint) => {
        if (kind === "replace") {
          await savepoint(SHIPMENTS).where({ order_id: orderId, slot })
            .update({ ttn, carrier: null, confirmed_for: null, collected_for: null, ...contents });
        } else {
          await savepoint(SHIPMENTS).insert({ order_id: orderId, slot, ttn, ...contents });
          count += 1;
        }
      });
    } catch (error) {
      if (["23505", "SQLITE_CONSTRAINT_UNIQUE"].includes(error.code)) return reject(replies.used);
      throw error;
    }
  }
  const assigning = kind === "add" || kind === "replace";
  const removed = (entry) => kind === "total" ? entry.slot > total :
    (kind === "remove" || assigning) && entry.slot === slot;
  for (const entry of state.reviews.values()) {
    if (removed(entry)) await retireReview(strapi, trx, entry);
    else if (kind === "total" && reserved(entry) && entry.messageId && !entry.delivery &&
      entry.total !== total && trackingConfig(strapi).mode === "live") {
      await saveReview(strapi, trx, { id: entry.id, total, ...schedule("rejected") });
    }
  }
  if (assigning && trackingConfig(strapi).mode === "live") {
    await saveReview(strapi, trx, binding(orderId, command, total, origin));
  }
  if (!count && state.reservations.every(removed)) total = 0;
  const update = { total, version: state.version + 1, poll_at: null, sweep_at: null, failed_for: null };
  if (!state.total || kind === "resume") update.status_stamp = statusStamp(order);
  await trx(TRACKING).insert({ order_id: orderId, ...update }).onConflict("order_id").merge(update);
  if (kind === "resume") return { outcome: "tracking", text: replies.resumed };
  if (!total) return { outcome: "tracking", text: replies.cleared };
  if (kind === "verify") return { outcome: "tracking", text: replies.confirmed };
  const carried = kind === "replace" && state.shipments.find((entry) => entry.slot === slot).positions;
  return progress(count, total, command.positions ?? carried);
};

const queueTrackingCheck = (strapi, context, orderId) => {
  if (trackingConfig(strapi).mode !== "live") return;
  afterCommit(context, () => {
    refreshTracking(strapi, orderId)?.catch(() => strapi.log.warn("Order tracking check deferred"));
  });
};

async function recordTrackingChange(strapi, context, order, state, command, at) {
  const { trx, orderId } = context;
  const recipient = recipientKey(order);
  if (["remove", "total", "replace", "verify"].includes(command.kind)) {
    const shipments = command.kind === "verify"
      ? state.shipments.map((entry) => entry.slot === command.slot ? { ...entry, confirmedFor: recipient } : entry)
      : state.shipments;
    await recordCarrierProgress(strapi, context, { verified: verifiedHandoff(shipments, recipient, at) });
    if (["remove", "total"].includes(command.kind) && !await trx(SHIPMENTS).where({ order_id: orderId }).first("slot")) {
      await retireTrackedProposal(strapi, context);
    }
  }
  const mayHaveMoved = ["add", "replace", "remove", "total"].includes(command.kind) && state.version > 0;
  const edited = command.kind === "positions" &&
    state.shipments.some(({ slot, collectedFor }) => slot === command.slot && collectedFor === recipient);
  const corrected = (mayHaveMoved || edited) &&
    await correctReceipt(strapi, context, order, state.shipments, at);
  // Commands can clear a receipt, but only a carrier poll can create one.
  if (corrected || (state.shipments.some(({ collectedFor }) => collectedFor != null) && trackingConfig(strapi).mode === "live")) {
    queueOrderReport(strapi, orderId);
  }
}

const applyTracking = (strapi, orderId, command, {
  messageId, threadId, groupId, channelId, comment, actor, admin, now, unchecked, matchesPost, mismatch,
}) =>
  runLockedOrder(strapi, orderId, async (context) => {
    const { trx, row, orders } = context;
    const [event] = await trx(COMMANDS).insert({ order_id: orderId, message_id: messageId })
      .onConflict("message_id").ignore().returning("message_id");
    if (!event) return { outcome: "duplicate" };
    if (!admin) return { outcome: "denied", text: replies.denied };
    if (command.kind === "invalid") {
      return reject(command.reason === "positions" ? replies.invalidPositions : replies.invalid);
    }
    const status = row[orders.columns.orderStatus];
    if (status === STATUS.done) return reject(replies.closed);

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { id: orderId },
      select: ["id", ...SHIPPING_FIELDS, "orderStatus", "statusChangedAt"],
    });
    const recipient = recipientKey(order);
    const state = await readTracking(trx, orderId);
    state.reviews = (await readReviews(strapi, trx, [orderId])).get(orderId) ?? new Map();
    state.reservations = [...state.reviews.values()].filter(reserved);
    const config = readOrderTelegramConfig(strapi);
    let origin = {
      commentId: messageId, threadId, groupId: groupId ?? config.groupId, channelId: channelId ?? config.channelId,
    };
    const packedReservation = state.reservations.some((entry) => entry.decision.parcel);
    const stamp = JSON.stringify([
      state.version, recipient, order.orderStatus, order.statusChangedAt,
      ...(packedReservation ? [row[orders.columns.contentRevision]] : []),
    ]);
    const confirming = command.kind === "confirm";
    if (confirming) {
      const pending = trx(COMMANDS).where({ order_id: orderId, token: command.token });
      const entry = await pending.clone().first("proposal");
      if (!entry) return reject(replies.stale);
      const proposal = JSON.parse(entry.proposal);
      if (proposal.actor !== actor) return reject(replies.stale);
      const consumed = await pending.update({ token: null, proposal: null });
      if (consumed !== 1) return reject(replies.stale);
      if (proposal.stamp !== stamp || proposal.expires <= now().getTime()) return reject(replies.stale);
      command = proposal.command;
      origin = proposal.origin ?? null;
    }
    if (command.kind !== "remove" && !ACTIVE.includes(status)) {
      return reject(status === STATUS.cancelled ? replies.closed : replies.inactive);
    }
    const reservation = state.reviews.get(command.slot);
    if (command.kind === "add" && !command.positions && reserved(reservation) && reservation.positions) {
      const active = activePositions(row, orders.columns);
      const positions = reservation.positions.filter((n) => active.has(n));
      if (positions.length) command = { ...command, positions };
    }
    const assigning = ["add", "replace", "positions", "total"].includes(command.kind);
    const sale = assigning ? await currentSale(strapi, context) : null;
    const packed = sale?.privateTerms.parcels || packedReservation;
    if (command.positions) {
      if (matchesPost && !(await matchesPost({
        id: orderId, orderStatus: status, order: row[orders.columns.order], originalItems: row[orders.columns.originalItems],
      }))) return reject(mismatch);
      const problem = !packed && validatePositions(activePositions(row, orders.columns), [...state.shipments, ...state.reservations], command);
      if (problem) return problem;
      if (state.shipments.some(({ slot, ttn }) => slot === command.slot && ttn === command.ttn)) {
        command = { ...command, kind: "positions" };
      }
    }
    if (["add", "replace"].includes(command.kind)) {
      if (state.reservations.some((entry) => entry.ttnKey === waybillKey(command.ttn))) return reject(replies.rejectedNumber);
      if (await dispatchHeld(strapi, context, sale)) {
        return reject(status === STATUS.shipped ? replies.shippedHold : REPLIES.dispatchHeld);
      }
    }
    let assignment;
    if (assigning && packed) {
      assignment = await packingAssignment(strapi, context, state, command, sale);
      if (!assignment) return reject(replies.packing);
      if (assignment.releaseSlot) return reject(replies.repacked(assignment.releaseSlot));
      command = { ...command, positions: assignment.positions };
    }
    const check = await validate(trx, state, command, recipient, now, order, unchecked);
    if (check.outcome) return check;
    if (check.summary && !confirming) {
      const token = randomBytes(6).toString("hex");
      const proposal = JSON.stringify({ actor, stamp, command, origin, expires: now().getTime() + CONFIRM_MS });
      await trx(COMMANDS).where({ message_id: messageId }).update({ token, proposal });
      return { outcome: "pending", text: replies.confirm(check.summary, token) };
    }
    const result = await mutate(strapi, trx, orderId, state, command, recipient, order, origin);
    if (result.outcome === "tracking") {
      await assignment?.save();
      await recordTrackingChange(strapi, context, order, state, command, now().getTime());
      if (comment) {
        const marked = await strapi.db.query(ORDER_COMMENT_UID).update({
          where: { id: comment.id },
          data: { commandState: { ...comment.state, settled: true, outcome: "tracking" } },
        });
        if (!marked) throw new Error("The tracking decision was not saved");
      }
      queueActiveRefresh(strapi);
      queuePushSync(strapi);
      if (command.kind === "add" || command.kind === "replace") queueTrackingCheck(strapi, context, orderId);
    }
    return result;
  });

module.exports = { activePositions, applyTracking, queueTrackingCheck, recordTrackingChange };
