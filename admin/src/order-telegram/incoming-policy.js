"use strict";

const { ACTIVE, STATUS, advancesTracking, isClosed } = require("../api/order/utils/order-domain");
const { hasNewerDecision, laterThan, messageKey, newerMessage, statusVersion } = require("../api/order/utils/order-decisions");
const { parseOrderItems, toInteger } = require("../api/order/utils/order-pricing");
const { eventCommand, syntaxAllows } = require("./commands");

const PAYMENT_KINDS = ["payment", "partial-refund"];

const kindOf = (command) => {
  if (command?.type === "items" && command.kind === "add" && command.lines.length) return "addition";
  if (command?.type === "payment" && command.action === "refund" && command.amount !== null) return "partial-refund";
  return command?.type ?? "note";
};

const editedBeforeClaim = (row, rows) => !row.is_edit && rows.some((other) => other.is_edit &&
  other.message_id === row.message_id);

const commandFacts = (input) => {
  const { described, priorEdit, updateId } = input;
  if (priorEdit) return { changesItems: false, priorEdit };
  const command = eventCommand(input);
  if (!command) return { changesItems: false };
  if (command?.type === "tracking") {
    const { kind, slot, positions, token } = command;
    return { kind, slot, positions, token };
  }
  if (command?.type === "items") {
    const changesItems = command.lines.length > 0;
    if (!changesItems || command.kind !== "remove") return { changesItems };
    const event = { messageId: described.messageId, at: new Date(described.sentAt).getTime(), updateId };
    return { changesItems, removals: command.lines, event };
  }
  return { status: command?.status, action: command?.action };
};

const orderPositions = (order) => {
  const lines = parseOrderItems(order?.order);
  // Removed lines keep their numbers. Additions append to the original list.
  const positionCount = (parseOrderItems(order?.originalItems) ?? lines)?.length ?? 0;
  const activePositions = new Map();
  if (Array.isArray(lines)) {
    for (const [index, line] of lines.entries()) {
      const quantity = toInteger(line?.quantity);
      if (quantity > 0) activePositions.set(order.originalItems == null ? index + 1 : toInteger(line.position), quantity);
    }
  }
  return { positionCount, activePositions };
};

const positionsOf = (row, command) => {
  const positions = row.positions ?? command?.positions;
  return typeof positions === "string" ? JSON.parse(positions) : positions ?? [];
};

const restoresPosition = (position, command, { positionCount, activePositions }) =>
  command?.changesItems && !command.removals && position <= positionCount && !activePositions.has(position);

const waitsForTracking = ({ kind, slot }, pending, { shipments, liveTracking }) => {
  if (pending.registrations.has(slot)) return true;
  if (kind === "resume") return pending.affectsResume;
  if (!pending.affectsProposal) return false;
  const shipment = shipments?.get(slot);
  if (kind === "verify") return pending.closes || (shipment && (liveTracking || shipment.observed));
  if (kind === "add") return Boolean(shipment);
  if (kind === "remove" || kind === "replace") return pending.closes || Boolean(shipment);
  return kind === "confirm" || kind === "total";
};

const needsEarlierCommand = (row, command, pending, dependencies) => {
  const { order, positionCount, activePositions } = dependencies;
  if (row.denied) return false;
  const cancelled = order?.orderStatus === STATUS.cancelled;
  if (row.kind === "partial-refund") return pending.payment || pending.affectsRefund;
  // Refunds and their resets keep the paid flag. Only a new payment decision replaces it.
  if (command?.action === "refund" || command?.action === "unrefund") return pending.changesPaid;
  if (row.kind === "addition" && (pending.addition || (pending.supersededRemoval && command?.changesItems))) return true;
  if (cancelled && pending.leavesCancellation && ["items", "addition"].includes(row.kind)) return true;
  if (row.kind === "tracking" && command) {
    if (waitsForTracking(command, pending, dependencies)) return true;
    if (pending.activates && !ACTIVE.includes(order?.orderStatus) && (command.kind !== "remove" || !cancelled)) return true;
  }
  return positionsOf(row, command).some((position) => {
    if (pending.addition && position > positionCount) return true;
    if (pending.supersededRemoval && restoresPosition(position, command, dependencies)) return true;
    if (row.kind === "tracking" && activePositions?.has(position)) {
      const expands = pending.addition || pending.restoresPosition;
      if (expands && pending.removesAll) return true;
      if (!expands && activePositions.size === 1) return false;
      return pending.remaining && !pending.remaining.has(position);
    }
    return pending.positions.has(position);
  });
};

const recordRemovalsAndCheckEmpty = (removals, pending, activePositions) => {
  if (!activePositions?.size || !removals?.length) return false;
  // Removing all current lines cancels without deleting them, unless another position becomes active.
  if (removals.length === activePositions.size && removals.every(({ position, quantity }) =>
    activePositions.has(position) && (quantity === null || quantity === activePositions.get(position)))) {
    pending.removesAll = true;
    return true;
  }
  pending.remaining ??= new Map(activePositions);
  for (const { position, quantity } of removals) {
    const left = pending.remaining.get(position);
    if (!left) continue;
    if (quantity === null || quantity >= left) pending.remaining.delete(position);
    else pending.remaining.set(position, left - quantity);
  }
  return pending.remaining.size === 0;
};

const savedEvent = (saved) => ({
  messageId: saved.messageId,
  at: new Date(saved.editedAt ?? saved.sentAt).getTime(),
  updateId: saved.commandState?.updateId,
});

const supersededCancellation = (saved, command, { order, cancellationHistory }) => {
  if (!cancellationHistory || order.orderStatus === STATUS.cancelled) return false;
  const expected = saved ? saved.commandState?.expected
    : command.receivedAt ? statusVersion(order, command.receivedAt) : command.expected;
  return hasNewerDecision(order, saved ? savedEvent(saved) : command.event, expected, cancellationHistory);
};

const pendingStatus = (saved, command, { order, comments }) => {
  if (command?.priorEdit || saved?.commandState?.statusInterrupted) return;
  if (!saved) return command;
  const current = comments.get(messageKey(order?.statusCommentId));
  if (current && current !== saved && current.statusSet === order.orderStatus && current.commandState?.decision) {
    if (laterThan(current, savedEvent(saved))) return;
  }
  return saved.editedAt ? commandFacts({ described: saved, syntax: saved.commandState?.syntax }) : command;
};

const rememberStatus = (saved, command, pending, dependencies) => {
  const { order, trackingPaused } = dependencies;
  const effective = pendingStatus(saved, command, dependencies);
  if (!effective?.status) return;
  const current = pending.trackingStatus ?? order?.orderStatus;
  const next = effective.status;
  if (next !== current) {
    const transition = [current, next];
    if (transition.includes(STATUS.cancelled) || (transition.includes(STATUS.done) && !order?.paid && !order?.refund)) {
      pending.affectsRefund = true;
    }
    pending.affectsProposal = true;
    if (isClosed(next)) pending.closes = true;
    if (trackingPaused || !advancesTracking(current, next)) pending.affectsResume = true;
  }
  pending.trackingStatus = next;
  if (next !== STATUS.cancelled) pending.leavesCancellation = true;
  if (ACTIVE.includes(next)) pending.activates = true;
};

const remember = (row, command, pending, dependencies) => {
  if (row.denied) return;
  const { comments, activePositions } = dependencies;
  const saved = !row.is_edit && comments?.get(messageKey(row.message_id));
  if (saved && !syntaxAllows(saved.commandState?.syntax, command?.extended)) return;
  if (saved?.statusSet || saved?.commandState?.settled || saved?.commandState?.outcome) return;
  if (row.kind === "status") return rememberStatus(saved, command, pending, dependencies);
  if (row.kind === "items" || row.kind === "addition") {
    if (saved?.editedAt || command?.changesItems === false) return;
    pending.affectsRefund = true;
    if (row.kind === "addition") {
      pending.addition = true;
      return;
    }
    for (const position of positionsOf(row, command)) {
      pending.positions.add(position);
      if (restoresPosition(position, command, dependencies)) pending.restoresPosition = true;
    }
    if (recordRemovalsAndCheckEmpty(command?.removals, pending, activePositions)) {
      // Expanding first would turn a superseded cancellation into a partial stock change.
      pending.supersededRemoval ||= supersededCancellation(saved, command, dependencies);
      rememberStatus(saved, { status: STATUS.cancelled }, pending, dependencies);
    }
    return;
  }
  if (PAYMENT_KINDS.includes(row.kind)) {
    if (newerMessage(dependencies.latestPaymentId, row.message_id)) return;
    if (["paid", "unpaid"].includes(command?.action)) pending.changesPaid = true;
    if (pending.changesPaid || ["refund", "unrefund"].includes(command?.action)) pending.payment = true;
  }
  if (command?.kind === "add") pending.registrations.add(command.slot);
  const assignsPositions = command?.kind === "replace" && command.positions && !dependencies.shipments?.get(command.slot)?.positioned;
  if (command?.kind === "add" || command?.kind === "confirm" || assignsPositions) {
    pending.affectsProposal = true;
    pending.affectsResume = true;
  }
};

const selectNext = (rows, target, now, dependencies) => {
  const { order, commands } = dependencies;
  const active = rows.filter((row) => row.owner && row.ready_at > now);
  const direct = rows.find((row) => row.id === target);
  const originals = new Map(rows.filter((row) => !row.is_edit).map((row) => [row.message_id, row]));
  // Save all pending edits before deciding which status the original can apply.
  const corrections = new Map();
  for (const row of rows) {
    if (!row.is_edit) continue;
    const original = originals.get(row.message_id);
    if (original && !corrections.has(original)) {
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
    if (row.kind === "status" && correction) {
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
    if (!correction) remember(row, command, pending, dependencies);
  }
};

module.exports = { PAYMENT_KINDS, kindOf, commandFacts, orderPositions, selectNext, editedBeforeClaim };
