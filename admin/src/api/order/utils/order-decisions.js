"use strict";

const { PAYMENT_SET } = require("./order-uk");

const PAYMENT_MARKS = Object.values(PAYMENT_SET);

// Strapi maps bigint columns to strings, while raw SQLite rows use numbers.
const messageKey = (id) => id == null ? null : String(id);
const newerMessage = (id, reference) => id != null && id > BigInt(reference);

const statusVersion = (order) => ({
  status: order.orderStatus,
  at: order.statusChangedAt == null ? null : new Date(order.statusChangedAt).getTime(),
  reason: order.cancelReason,
});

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

const newerPaymentWhere = (orderId, messageId) => ({
  order: { id: orderId },
  messageId: { $gt: messageId },
  statusSet: { $in: PAYMENT_MARKS },
});

module.exports = { PAYMENT_MARKS, laterThan, messageKey, newerMessage, newerPaymentWhere, statusVersion };
