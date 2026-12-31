"use strict";

const { randomUUID } = require("node:crypto");
const { errors } = require("@strapi/utils");
const { reviewWarning } = require("../../../order-tracking/reviews");
const { ACTIVE, ORDER_CHANGE_UID, ORDER_COMMENT_UID, ORDER_REFRESH_UID, REASON, STATUS, isClosed } = require("./order-domain");
const { decisionQueries, hasNewerDecision, newerPaymentWhere } = require("./order-decisions");
const { ERROR_CODES, getTable, runLockedOrder, tableOf } = require("./order-stock");
const { changeOrderItems, consumeOrderStock } = require("./order-item-changes");
const { updateOrderStatus } = require("./order-status");
const { recordChange } = require("../../../order-portal/events");
const { applyPayment } = require("./order-payment");
const { applyDeliveryLoss, isDeliveryLoss } = require("./order-delivery-loss");

const newerPayment = (strapi, order, messageId) =>
  strapi.db.query(ORDER_COMMENT_UID).findOne({ where: newerPaymentWhere(order.id, messageId), select: ["id"] });

const newerDecision = async (strapi, order, event, expected, cancelling) => {
  const queries = decisionQueries(order.id, event.messageId, cancelling);
  const comments = await strapi.db.query(ORDER_COMMENT_UID).findMany(queries.comments);
  const change = cancelling && await strapi.db.query(ORDER_CHANGE_UID).findOne(queries.change);
  return hasNewerDecision(order, event, expected, { cancelling, comments, change });
};

const applyStatus = async (strapi, order, { status, cancelReason }, author) => {
  const reasonOnly = status === order.orderStatus;
  if (reasonOnly && (status !== STATUS.cancelled || order.cancelReason === cancelReason)) {
    return { outcome: "same", statusSet: status };
  }
  const stock = !reasonOnly && cancelReason === REASON.supplierOut
    ? await consumeOrderStock(strapi, order.id, { at: author.at })
    : { unmatched: [], zeroed: [] };
  if (stock.refusal) return { outcome: "rejected", refusal: stock.refusal };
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
  const remindLoss = status === STATUS.cancelled && order.orderStatus === STATUS.shipped && !order.deliveryLoss;
  return { outcome: "changed", statusSet: status, reasonOnly, reasonStamp, remindLoss, ...stock };
};

const applyItems = async (strapi, order, command, author, matchesPost) => {
  if (!command.lines.length) {
    return { outcome: "rejected", refusal: command.needsArticleQuantities ? "articleQuantities" : "noPositions" };
  }
  if (order.orderStatus !== STATUS.cancelled && !(await matchesPost(order))) return { outcome: "rejected", refusal: "itemsEdited" };
  const result = await changeOrderItems(strapi, order.id, command, author);
  switch (result.outcome) {
    case "done-before": return { outcome: "duplicate" };
    case "cancelled": return {
      outcome: "rejected", refusal: "orderCancelled", recovered: Number(order.statusCommentId) === author.commentMessageId,
    };
    case "edited": return { outcome: "rejected", refusal: "itemsEdited" };
    case "proposed": return { outcome: "proposed" };
    case "stale":
    case "empties":
    case "rejected": return result;
    case "changed": return { ...result, outcome: "items" };
    default: throw new Error("Unknown item change outcome");
  }
};

const applyCommand = async (strapi, context, order, input, state, event) => {
  const { command, author, admin, isEdit, matchesPost } = input;
  const messageId = author.commentMessageId;
  if (isEdit && Number(order.statusCommentId) !== messageId) return { outcome: "note" };
  if (!admin) {
    return { outcome: "denied", statusSet: !isEdit && command.type === "payment" ? "rejected" : undefined };
  }
  if (command.type === "payment") {
    if (isDeliveryLoss(command)) return applyDeliveryLoss(context, order, command, messageId);
    if (await newerPayment(strapi, order, messageId)) return { outcome: "stale" };
    return applyPayment(strapi, context, order, command, messageId, author.authorId);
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
  // Closing the order retires the review, so read its reason under the same lock first.
  const reopening = isClosed(order.orderStatus) && transition.status === STATUS.shipped;
  const manualStatus = ACTIVE.includes(order.orderStatus) && [STATUS.shipped, STATUS.done].includes(transition.status);
  const shipmentWarning = reopening || manualStatus ? await reviewWarning(strapi, context.trx, order.id) : null;
  return { ...await applyStatus(strapi, order, transition, author), emptied: items, shipmentWarning };
};

const repeatOutcome = (state, input) => {
  if (state.outcome === "failed") return "failed";
  if (state.outcome === "denied" && input.command.type !== "payment") return "denied";
  return "duplicate";
};

const runOrderCommand = async (strapi, orderId, input) => {
  const { comment, isEdit, submission } = input;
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
    if (submission) state.expected = submission.expected;
    const event = {
      messageId: input.author.commentMessageId,
      at: submission?.at ?? new Date(saved[c.editedAt] ?? saved[c.sentAt]).getTime(),
      updateId: submission ? submission.updateId : state.updateId,
    };
    let decision;
    try {
      decision = await strapi.db.savepoint(() => applyCommand(strapi, context, order, input, state, event));
    } catch (error) {
      const shortage = error?.details?.code === ERROR_CODES.outOfStock;
      if (!shortage && !(error instanceof errors.ValidationError)) throw error;
      decision = error.details?.code === ERROR_CODES.dispatchBlocked
        ? { outcome: "rejected", refusal: "dispatchHeld", statusSet: "rejected" }
        : { outcome: "failed", shortage };
    }
    if (decision.outcome === "payment") {
      if (!isDeliveryLoss(input.command)) await recordChange(strapi, context, "payment", "command");
      await strapi.service(ORDER_REFRESH_UID).record(trx, orderId);
    }
    const receipt = randomUUID();
    const applied = ["changed", "same", "items", "payment"].includes(decision.outcome);
    const marked = await strapi.db.query(ORDER_COMMENT_UID).update({
      where: { id: comment.id },
      data: {
        commandState: {
          revision: state.revision, updateId: state.updateId, syntax: state.syntax, settled: true, outcome: decision.outcome, receipt,
          decision: applied ? {
            at: event.at, updateId: event.updateId, ...decision.reasonStamp, ...(decision.emptied && { emptied: true }),
          } : state.decision,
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

module.exports = { runOrderCommand, verifyCommand };
