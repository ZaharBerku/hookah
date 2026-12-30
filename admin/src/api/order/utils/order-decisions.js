"use strict";

const { LOSS_SET, PAYMENT_SET, STATUS } = require("./order-uk");

const PAYMENT_MARKS = Object.values(PAYMENT_SET);
const LOSS_MARKS = Object.values(LOSS_SET);
const STATUS_MARKS = Object.values(STATUS);
const CANCELLATION_MARKS = [...STATUS_MARKS, ...PAYMENT_MARKS];

// Strapi maps bigint columns to strings, while raw SQLite rows use numbers.
const messageKey = (id) => id == null ? null : String(id);
const newerMessage = (id, reference) => id != null && id > BigInt(reference);

const statusVersion = (order, receivedAt) => {
  let at = order.statusChangedAt == null ? null : new Date(order.statusChangedAt).getTime();
  // A manual decision after receipt cannot be the version seen by the early command.
  if (receivedAt && !order.statusCommentId && at > new Date(receivedAt).getTime()) at = null;
  return { status: order.orderStatus, at, reason: order.cancelReason };
};

const laterThan = (comment, event, versionChanged = false) => {
  const state = comment.commandState;
  const originalOnly = state?.outcome === "tracking" || PAYMENT_MARKS.includes(comment.statusSet);
  const at = originalOnly ? new Date(comment.sentAt).getTime()
    : state?.decision?.at ?? new Date(comment.editedAt ?? comment.sentAt).getTime();
  const updateId = state?.decision ? state.decision.updateId : state?.updateId;
  // Telegram can restart the update id sequence after a week without events.
  if (at && event.at && at !== event.at) return at > event.at;
  if (updateId != null && event.updateId != null && updateId !== event.updateId) {
    return updateId > event.updateId;
  }
  return versionChanged || newerMessage(comment.messageId, event.messageId);
};

const newerMarkWhere = (marks) => (orderId, messageId) => ({
  order: { id: orderId },
  messageId: { $gt: messageId },
  statusSet: { $in: marks },
});

const newerPaymentWhere = newerMarkWhere(PAYMENT_MARKS);
const newerLossWhere = newerMarkWhere(LOSS_MARKS);

const decisionQueries = (orderId, messageId, cancelling) => {
  const candidates = [{ statusSet: { $in: cancelling ? CANCELLATION_MARKS : STATUS_MARKS } }];
  if (cancelling) candidates.push({ messageId: { $gt: messageId } });
  return {
    comments: {
      where: { order: { id: orderId }, $or: candidates },
      select: ["messageId", "sentAt", "editedAt", "statusSet", "commandState"],
    },
    change: cancelling && {
      where: { order: { id: orderId }, commentMessageId: { $gt: messageId } },
      orderBy: { commentMessageId: "desc" },
      select: ["commentMessageId"],
    },
  };
};

const hasNewerDecision = (order, event, expected, { cancelling, comments, change }) => {
  const current = statusVersion(order);
  const changed = expected && (
    expected.at !== current.at || expected.status !== current.status || expected.reason !== current.reason
  );
  if (changed && !order.statusCommentId) return true;

  // One read may cover several pending removals. Apply the message cutoff to each one.
  const marks = cancelling ? CANCELLATION_MARKS : STATUS_MARKS;
  const candidates = comments.filter((comment) => marks.includes(comment.statusSet) ||
    (cancelling && newerMessage(comment.messageId, event.messageId)));
  const active = messageKey(order.statusCommentId);
  const missingActive = active && !candidates.some((comment) => messageKey(comment.messageId) === active);
  if (missingActive && (changed || newerMessage(active, event.messageId))) return true;
  // A reason-only change keeps the status author and timestamp. Only a matching receipt proves its event order.
  if (changed && expected.at === current.at) {
    const updated = new Date(order.updatedAt).getTime();
    const matches = candidates.some(({ commandState }) =>
      commandState?.decision?.updated === updated && commandState.decision.reason === current.reason
    );
    if (!matches) return true;
  }
  const eventId = messageKey(event.messageId);
  for (const comment of candidates) {
    const id = messageKey(comment.messageId);
    if (id === eventId) continue;
    const tracking = cancelling && comment.commandState?.outcome === "tracking";
    if (id !== active && !marks.includes(comment.statusSet) && !tracking) continue;
    if (laterThan(comment, event, changed && id === active)) return true;
  }
  if (!cancelling || !newerMessage(change?.commentMessageId, event.messageId)) return false;
  const source = candidates.find((comment) => messageKey(comment.messageId) === messageKey(change.commentMessageId));
  return !source || laterThan(source, event);
};

module.exports = {
  PAYMENT_MARKS, decisionQueries, hasNewerDecision, laterThan, messageKey, newerLossWhere, newerMessage, newerPaymentWhere,
  statusVersion,
};
