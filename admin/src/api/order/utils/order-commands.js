"use strict";

const { randomUUID } = require("node:crypto");
const { errors } = require("@strapi/utils");
const { ORDER_CHANGE_UID, ORDER_COMMENT_UID, REASON, STATUS, isClosed } = require("./order-domain");
const { PAYMENT_SET } = require("./order-uk");
const { ERROR_CODES, getTable, runLockedOrder, tableOf } = require("./order-stock");
const { changeOrderItems, consumeOrderStock } = require("./order-item-changes");
const { updateOrderStatus } = require("./order-status");
const { applyPayment } = require("./order-payment");
const { recordOrderRefresh } = require("../../../order-telegram/refresh-queue");

const PAYMENT_MARKS = Object.values(PAYMENT_SET);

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
  return versionChanged || Number(comment.messageId) > event.messageId;
};

const newerPayment = (strapi, order, messageId) =>
  strapi.db.query(ORDER_COMMENT_UID).findOne({
    where: {
      order: { id: order.id },
      messageId: { $gt: messageId },
      statusSet: { $in: PAYMENT_MARKS },
    },
    select: ["id"],
  });

const newerDecision = async (strapi, order, event, expected, cancelling) => {
  const current = statusVersion(order);
  const changed = expected && (
    expected.at !== current.at || expected.status !== current.status || expected.reason !== current.reason
  );
  if (changed && !order.statusCommentId) return true;

  const marks = Object.values(STATUS);
  if (cancelling) marks.push(...PAYMENT_MARKS);
  const candidates = [{ statusSet: { $in: marks } }];
  if (cancelling) candidates.push({ messageId: { $gt: event.messageId } });
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany({
    where: { order: { id: order.id }, $or: candidates },
    select: ["messageId", "sentAt", "editedAt", "statusSet", "commandState"],
  });
  const active = Number(order.statusCommentId);
  const missingActive = active && !comments.some((comment) => Number(comment.messageId) === active);
  if (missingActive && (changed || active > event.messageId)) return true;
  // A reason-only change keeps the status author and timestamp. Only a matching receipt proves its event order.
  if (changed && expected.at === current.at) {
    const updated = new Date(order.updatedAt).getTime();
    const matches = comments.some(({ commandState }) =>
      commandState?.decision?.updated === updated && commandState.decision.reason === current.reason
    );
    if (!matches) return true;
  }
  for (const comment of comments) {
    const id = Number(comment.messageId);
    if (id === event.messageId) continue;
    const tracking = cancelling && comment.commandState?.outcome === "tracking";
    if (id !== active && !marks.includes(comment.statusSet) && !tracking) continue;
    if (laterThan(comment, event, changed && id === active)) return true;
  }
  if (!cancelling) return false;
  const change = await strapi.db.query(ORDER_CHANGE_UID).findOne({
    where: { order: { id: order.id }, commentMessageId: { $gt: event.messageId } },
    orderBy: { commentMessageId: "desc" },
    select: ["commentMessageId"],
  });
  if (!change) return false;
  const source = comments.find((comment) => Number(comment.messageId) === Number(change.commentMessageId));
  return !source || laterThan(source, event);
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
  }, { refreshInReply: true });
  if (saved?.id !== order.id || saved.orderStatus !== status || saved.cancelReason !== cancelReason) {
    throw new Error("The order status was not saved");
  }
  const reasonStamp = reasonOnly ? { reason: saved.cancelReason, updated: new Date(saved.updatedAt).getTime() } : undefined;
  return { outcome: "changed", statusSet: status, reasonOnly, reasonStamp, ...stock };
};

const applyItems = async (strapi, order, command, author, matchesPost) => {
  if (!command.lines.length) return { outcome: "rejected", refusal: "noPositions" };
  if (!(await matchesPost(order))) return { outcome: "rejected", refusal: "itemsEdited" };
  const result = await changeOrderItems(strapi, order.id, command, author);
  switch (result.outcome) {
    case "done-before": return { outcome: "duplicate" };
    case "cancelled": return {
      outcome: "rejected", refusal: "orderCancelled", recovered: Number(order.statusCommentId) === author.commentMessageId,
    };
    case "edited": return { outcome: "rejected", refusal: "itemsEdited" };
    case "stale":
    case "empties":
    case "rejected": return result;
    case "changed": return { ...result, outcome: "items" };
    default: throw new Error("Unknown item change outcome");
  }
};

const applyCommand = async (strapi, context, order, input, state, event) => {
  const { command, author, admin, isEdit, shippingNote, matchesPost } = input;
  const messageId = author.commentMessageId;
  const closed = shippingNote && (isClosed(state.expected?.status) || isClosed(order.orderStatus));
  if (isEdit && (Number(order.statusCommentId) !== messageId || closed)) return { outcome: "note" };
  if (!admin) {
    return { outcome: "denied", statusSet: !isEdit && (shippingNote || command.type === "payment") ? "rejected" : undefined };
  }
  if (closed) return { outcome: "rejected", refusal: "closedNote", statusSet: "rejected" };
  if (command.type === "payment") {
    if (await newerPayment(strapi, order, messageId)) return { outcome: "stale" };
    return applyPayment(context, order, command);
  }
  const items = command.type === "items";
  if (items) {
    const result = await applyItems(strapi, order, command, author, matchesPost);
    if (result.outcome !== "empties") return result;
  }
  const transition = items ? { status: STATUS.cancelled, cancelReason: command.reason } : command;
  if (await newerDecision(strapi, order, event, state.expected, transition.status === STATUS.cancelled)) {
    return { outcome: "stale" };
  }
  return { ...await applyStatus(strapi, order, transition, author), emptied: items };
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
    const comments = getTable(strapi, ORDER_COMMENT_UID, ["text", "statusSet", "commandState", "sentAt", "editedAt"]);
    const c = comments.columns;
    const saved = await tableOf(trx, comments).where("id", comment.id).forUpdate().first(...Object.values(c));
    if (!saved) throw new Error("Missing order comment");
    const raw = saved[c.commandState];
    const state = (typeof raw === "string" ? JSON.parse(raw) : raw) ?? {};
    if (state.revision !== comment.state?.revision || saved[c.text] !== comment.text) return { outcome: "note" };
    if (state.outcome || (!isEdit && (state.settled || saved[c.statusSet]))) {
      return { outcome: repeatOutcome(state, input), repeated: true };
    }
    const event = {
      messageId: input.author.commentMessageId,
      at: new Date(saved[c.editedAt] ?? saved[c.sentAt]).getTime(),
      updateId: state.updateId,
    };
    let decision;
    try {
      decision = await strapi.db.savepoint(() => applyCommand(strapi, context, order, input, state, event));
    } catch (error) {
      const shortage = error?.details?.code === ERROR_CODES.outOfStock;
      if (!shortage && !(error instanceof errors.ValidationError)) throw error;
      decision = { outcome: "failed", shortage };
    }
    if (decision.outcome === "payment") await recordOrderRefresh(strapi, trx, orderId);
    const receipt = randomUUID();
    const applied = ["changed", "same", "items", "payment"].includes(decision.outcome);
    const marked = await strapi.db.query(ORDER_COMMENT_UID).update({
      where: { id: comment.id },
      data: {
        commandState: {
          revision: state.revision, updateId: state.updateId, settled: true, outcome: decision.outcome, receipt,
          decision: applied ? { at: event.at, updateId: event.updateId, ...decision.reasonStamp } : state.decision,
        },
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
