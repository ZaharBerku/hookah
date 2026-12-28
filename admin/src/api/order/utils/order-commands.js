"use strict";

const { randomUUID } = require("node:crypto");
const { errors } = require("@strapi/utils");
const { ORDER_CHANGE_UID, ORDER_COMMENT_UID, REASON, STATUS, isClosed } = require("./order-domain");
const { PAYMENT_SET } = require("./order-uk");
const { ERROR_CODES, getTable, runLockedOrder, tableOf } = require("./order-stock");
const { changeOrderItems, consumeOrderStock } = require("./order-item-changes");
const { updateOrderStatus } = require("./order-status");
const { applyPayment } = require("./order-payment");

const statusVersion = (order) => ({
  status: order.orderStatus,
  at: order.statusChangedAt == null ? null : new Date(order.statusChangedAt).getTime(),
  reason: order.cancelReason,
  updated: order.updatedAt == null ? null : new Date(order.updatedAt).getTime(),
});

const newerDecision = async (strapi, order, messageId, { command: { type, status }, isEdit }, expected) => {
  const payment = type === "payment";
  if (!payment) {
    if (Number(order.statusCommentId) > messageId) return true;
    if (expected && (isEdit || !order.statusCommentId)) {
      const current = statusVersion(order);
      if (expected.at !== current.at || expected.status !== current.status || expected.reason !== current.reason) return true;
    }
  }
  const newer = await strapi.db.query(ORDER_COMMENT_UID).findOne({
    where: {
      order: { id: order.id },
      messageId: { $gt: messageId },
      statusSet: { $in: Object.values(payment ? PAYMENT_SET : STATUS) },
    },
    select: ["id"],
  });
  if (newer || (type !== "items" && status !== STATUS.cancelled)) return Boolean(newer);
  if (isEdit && expected?.updated === statusVersion(order).updated) return false;
  return Boolean(await strapi.db.query(ORDER_CHANGE_UID).findOne({
    where: { order: { id: order.id }, commentMessageId: { $gt: messageId } },
    select: ["id"],
  }));
};

const applyStatus = async (strapi, order, { status, cancelReason }, author) => {
  const reasonOnly = status === order.orderStatus;
  if (reasonOnly && (status !== STATUS.cancelled || order.cancelReason === cancelReason)) {
    return { outcome: "same", statusSet: status };
  }
  const stock = !reasonOnly && cancelReason === REASON.supplierOut
    ? await consumeOrderStock(strapi, order.id, { at: author.at })
    : { unmatched: [], zeroed: [] };
  const saved = await updateOrderStatus(strapi, order, reasonOnly ? { cancelReason } : {
    orderStatus: status,
    cancelReason,
    statusChangedBy: author.authorName,
    statusChangedAt: author.at,
    statusCommentId: author.commentMessageId,
  });
  if (saved?.id !== order.id || saved.orderStatus !== status || saved.cancelReason !== cancelReason) {
    throw new Error("The order status was not saved");
  }
  return { outcome: "changed", statusSet: status, reasonOnly, ...stock };
};

const applyItems = async (strapi, order, command, author, matchesPost) => {
  if (!command.lines.length) return { outcome: "rejected", refusal: "noPositions" };
  if (!(await matchesPost(order))) return { outcome: "rejected", refusal: "itemsEdited" };
  const result = await changeOrderItems(strapi, order.id, command, author);
  switch (result.outcome) {
    case "done-before": return { outcome: "duplicate" };
    case "cancelled": return { outcome: "rejected", refusal: "orderCancelled" };
    case "edited": return { outcome: "rejected", refusal: "itemsEdited" };
    case "rejected": return result;
    case "changed": return { ...result, outcome: "items" };
    case "empties": {
      const cancel = { status: STATUS.cancelled, cancelReason: command.reason };
      return { ...await applyStatus(strapi, order, cancel, author), emptied: true };
    }
    default: throw new Error("Unknown item change outcome");
  }
};

const applyCommand = async (strapi, context, order, input, state) => {
  const { command, author, admin, isEdit, shippingNote, matchesPost } = input;
  const messageId = author.commentMessageId;
  const closed = shippingNote && (isClosed(state.expected?.status) || isClosed(order.orderStatus));
  if (isEdit && (Number(order.statusCommentId) !== messageId || closed)) return { outcome: "note" };
  if (!admin) {
    return { outcome: "denied", statusSet: !isEdit && (shippingNote || command.type === "payment") ? "rejected" : undefined };
  }
  if (closed) return { outcome: "rejected", refusal: "closedNote", statusSet: "rejected" };
  if (await newerDecision(strapi, order, messageId, input, state.expected)) {
    return { outcome: isEdit ? "note" : "duplicate" };
  }
  if (command.type === "payment") return applyPayment(context, order, command);
  if (command.type === "items") return applyItems(strapi, order, command, author, matchesPost);
  return applyStatus(strapi, order, command, author);
};

const repeatOutcome = (state, input) => {
  if (state.outcome === "failed") return "failed";
  if (state.outcome === "denied" && !input.shippingNote && input.command.type !== "payment") return "denied";
  return "duplicate";
};

const runOrderCommand = async (strapi, orderId, input) => {
  const { comment, isEdit } = input;
  const result = await runLockedOrder(strapi, orderId, async (context) => {
    const { trx, row, orders } = context;
    const order = { id: orderId };
    for (const [key, column] of Object.entries(orders.columns)) order[key] = row[column];
    const comments = getTable(strapi, ORDER_COMMENT_UID, ["text", "statusSet", "commandState"]);
    const c = comments.columns;
    const saved = await tableOf(trx, comments).where("id", comment.id).forUpdate().first(...Object.values(c));
    if (!saved) throw new Error("Missing order comment");
    const raw = saved[c.commandState];
    const state = (typeof raw === "string" ? JSON.parse(raw) : raw) ?? {};
    if (state.revision !== comment.state?.revision || saved[c.text] !== comment.text) return { outcome: "note" };
    if (state.outcome || (!isEdit && (state.settled || saved[c.statusSet]))) {
      return { outcome: repeatOutcome(state, input), repeated: true };
    }
    let decision;
    try {
      decision = await strapi.db.savepoint(() => applyCommand(strapi, context, order, input, state));
    } catch (error) {
      const shortage = error?.details?.code === ERROR_CODES.outOfStock;
      if (!shortage && !(error instanceof errors.ValidationError)) throw error;
      decision = { outcome: "failed", shortage };
    }
    const receipt = randomUUID();
    const marked = await strapi.db.query(ORDER_COMMENT_UID).update({
      where: { id: comment.id },
      data: {
        commandState: { revision: state.revision, updateId: state.updateId, settled: true, outcome: decision.outcome, receipt },
        ...(decision.statusSet && { statusSet: decision.statusSet }),
      },
    });
    if (!marked) throw new Error("The command result was not saved");
    return { ...decision, receipt };
  });
  return result ?? { outcome: "ignored" };
};

// Strapi may resolve a transaction whose deferred constraints rejected COMMIT.
const verifyCommand = async (strapi, comment, result) => {
  if (!result.receipt) return "confirmed";
  const saved = await strapi.db.query(ORDER_COMMENT_UID).findOne({
    where: { id: comment.id }, select: ["statusSet", "commandState"],
  });
  if (saved?.commandState && saved.commandState.revision !== comment.state?.revision) return "superseded";
  if (saved?.commandState?.receipt !== result.receipt) return "missing";
  if (result.statusSet && saved.statusSet !== result.statusSet) return "missing";
  return "confirmed";
};

module.exports = { runOrderCommand, statusVersion, verifyCommand };
