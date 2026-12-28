"use strict";

const { ACTIVE, STATUS, advancesTracking, isClosed } = require("../api/order/utils/order-domain");
const { laterThan, messageKey, newerMessage } = require("../api/order/utils/order-decisions");
const { parseOrderItems, toInteger } = require("../api/order/utils/order-pricing");
const { isShippingNote, parseComment } = require("./commands");

const PAYMENT_KINDS = ["payment", "partial-refund"];

const kindOf = (command) => {
  if (command?.type === "items" && command.kind === "add" && command.lines.length) return "addition";
  if (command?.type === "payment" && command.action === "refund" && command.amount !== null) return "partial-refund";
  return command?.type ?? "note";
};

const editedBeforeClaim = (row, rows) => !row.is_edit && rows.some((other) => other.is_edit &&
  other.message_id === row.message_id && (other.id < row.id || PAYMENT_KINDS.includes(row.kind)));

const commandFacts = ({ tracking, described }) => {
  if (tracking) return { kind: tracking.kind, slot: tracking.slot, positions: tracking.positions };
  const command = parseComment(described.text);
  return { status: command?.status, action: command?.action, shippingNote: isShippingNote(command, described.text) };
};

const orderPositions = (order) => {
  const lines = parseOrderItems(order?.order);
  // Removed lines keep their numbers. Additions append to the original list.
  const positionCount = (parseOrderItems(order?.originalItems) ?? lines)?.length ?? 0;
  const activePositions = new Set();
  if (Array.isArray(lines)) {
    for (const [index, line] of lines.entries()) {
      if (toInteger(line?.quantity) > 0) {
        activePositions.add(order.originalItems == null ? index + 1 : toInteger(line.position));
      }
    }
  }
  return { positionCount, activePositions };
};

const positionsOf = (row, command) => {
  const positions = row.positions ?? command?.positions;
  return typeof positions === "string" ? JSON.parse(positions) : positions ?? [];
};

const needsEarlierCommand = (row, command, pending, { order, positionCount, activePositions }) => {
  if (row.denied) return false;
  const cancelled = order?.orderStatus === STATUS.cancelled;
  if (row.kind === "partial-refund") {
    if (pending.payment || (cancelled && pending.leavesCancellation)) return true;
    return pending.completes && order?.orderStatus !== STATUS.done && !order?.paid && !order?.refund;
  }
  // Refunds and their resets keep the paid flag. Only a new payment decision replaces it.
  if (command?.action === "refund" || command?.action === "unrefund") return pending.changesPaid;
  if (row.kind === "addition" && pending.addition) return true;
  if (cancelled && pending.leavesCancellation && ["items", "addition"].includes(row.kind)) return true;
  if (row.kind === "tracking") {
    if (command?.kind === "resume" && pending.affectsResume) return true;
    if (pending.registrations.has(command?.slot)) return true;
    if (pending.registrations.size && ["total", "resume"].includes(command?.kind)) return true;
    if (pending.activates && !ACTIVE.includes(order?.orderStatus) && (command?.kind !== "remove" || !cancelled)) return true;
  }
  return positionsOf(row, command).some((position) => {
    if (pending.addition && position > positionCount) return true;
    if (row.kind === "tracking" && activePositions?.has(position)) return false;
    return pending.positions.has(position);
  });
};

const pendingStatus = (row, command, { order, statusComments }) => {
  const saved = !row.is_edit && statusComments?.get(messageKey(row.message_id));
  if (!saved) return command;
  if (saved.statusSet || saved.commandState?.settled || saved.commandState?.outcome) return;
  const current = statusComments.get(messageKey(order?.statusCommentId));
  if (current && current !== saved && current.statusSet === order.orderStatus && current.commandState?.decision) {
    const event = {
      messageId: saved.messageId,
      at: new Date(saved.editedAt ?? saved.sentAt).getTime(),
      updateId: saved.commandState?.updateId,
    };
    if (laterThan(current, event)) return;
  }
  const effective = saved.editedAt ? commandFacts({ described: saved }) : command;
  if (effective?.shippingNote && isClosed(saved.commandState?.expected?.status)) return;
  return effective;
};

const remember = (row, command, pending, dependencies) => {
  if (row.denied) return;
  if (row.kind === "status") {
    const effective = pendingStatus(row, command, dependencies);
    if (!effective?.status || (effective.shippingNote && isClosed(dependencies.order?.orderStatus))) return;
    const current = pending.trackingStatus ?? dependencies.order?.orderStatus;
    // A forward change keeps active tracking running but invalidates a pending resume confirmation.
    if (effective.status !== current && (dependencies.trackingPaused || !advancesTracking(current, effective.status))) {
      pending.affectsResume = true;
    }
    pending.trackingStatus = effective.status;
    if (effective.status !== STATUS.cancelled) pending.leavesCancellation = true;
    if (effective.status === STATUS.done) pending.completes = true;
    if (ACTIVE.includes(effective.status)) pending.activates = true;
  }
  if (PAYMENT_KINDS.includes(row.kind)) {
    if (newerMessage(dependencies.latestPaymentId, row.message_id)) return;
    if (["paid", "unpaid"].includes(command?.action)) pending.changesPaid = true;
    if (pending.changesPaid || ["refund", "unrefund"].includes(command?.action)) pending.payment = true;
  }
  if (row.kind === "addition") pending.addition = true;
  if (command?.kind === "add") pending.registrations.add(command.slot);
  if (row.kind === "items") {
    for (const position of positionsOf(row, command)) pending.positions.add(position);
  }
};

const selectNext = (rows, target, now, dependencies) => {
  const { order, commands } = dependencies;
  const active = rows.filter((row) => row.owner && row.ready_at > now);
  const direct = rows.find((row) => row.id === target);
  const originals = new Map(rows.filter((row) => !row.is_edit).map((row) => [row.message_id, row]));
  // Row ids identify edits admitted before the original. Drain those edits in Telegram order.
  const corrections = new Map();
  for (const row of rows) {
    if (!row.is_edit) continue;
    const original = originals.get(row.message_id);
    if (original?.kind === "status" && row.id < original.id && !corrections.has(original)) {
      corrections.set(original, row);
    }
  }
  if (active.length) {
    // Live statuses may supersede each other during authorization, but an original and its edit must serialize.
    if (!direct || direct.deferred || corrections.has(direct) || active.some((row) => row.deferred)) return;
    if (active.includes(direct)) return direct;
    if (direct.kind !== "status" || (direct.is_edit && originals.has(direct.message_id))) return;
    if (active.some((row) => row.kind !== "status" || (!direct.is_edit && row.message_id === direct.message_id))) return;
    return direct;
  }
  const pending = { positions: new Set(), registrations: new Set() };
  for (const row of rows) {
    const correction = corrections.get(row);
    if (correction) {
      if (correction.ready_at <= now || correction === direct) return correction;
      continue;
    }
    const ready = row.ready_at <= now || row === direct;
    const command = commands?.get(row.id);
    if (row.is_edit) {
      const original = originals.get(row.message_id);
      if (ready && !original) return row;
      if (row.kind !== "status") continue;
      if (original?.kind !== "status" && messageKey(order?.statusCommentId) !== messageKey(row.message_id)) continue;
    } else if (ready && !needsEarlierCommand(row, command, pending, dependencies)) {
      return row;
    }
    remember(row, command, pending, dependencies);
  }
};

module.exports = { PAYMENT_KINDS, kindOf, commandFacts, orderPositions, selectNext, editedBeforeClaim };
