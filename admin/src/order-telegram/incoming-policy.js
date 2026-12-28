"use strict";

const { ACTIVE, STATUS, isClosed } = require("../api/order/utils/order-domain");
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
  if (tracking) return { kind: tracking.kind, positions: tracking.positions };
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
  if (row.kind === "tracking" && pending.activates &&
    !ACTIVE.includes(order?.orderStatus) && (command?.kind !== "remove" || !cancelled)) return true;
  return positionsOf(row, command).some((position) => {
    if (pending.addition && position > positionCount) return true;
    if (row.kind === "tracking" && activePositions?.has(position)) return false;
    return pending.positions.has(position);
  });
};

const remember = (row, command, pending, order) => {
  if (row.denied) return;
  if (command?.status) {
    if (command.shippingNote && isClosed(order?.orderStatus)) return;
    if (command.status !== STATUS.cancelled) pending.leavesCancellation = true;
    if (command.status === STATUS.done) pending.completes = true;
    if (ACTIVE.includes(command.status)) pending.activates = true;
  }
  if (PAYMENT_KINDS.includes(row.kind)) {
    if (["paid", "unpaid"].includes(command?.action)) pending.changesPaid = true;
    if (pending.changesPaid || ["refund", "unrefund"].includes(command?.action)) pending.payment = true;
  }
  if (row.kind === "addition") pending.addition = true;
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
  const pending = { positions: new Set() };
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
      if (row.kind !== "status" || (original?.kind !== "status" && order?.statusCommentId !== row.message_id)) continue;
    } else if (ready && !needsEarlierCommand(row, command, pending, dependencies)) {
      return row;
    }
    remember(row, command, pending, order);
  }
};

module.exports = { PAYMENT_KINDS, kindOf, commandFacts, orderPositions, selectNext, editedBeforeClaim };
