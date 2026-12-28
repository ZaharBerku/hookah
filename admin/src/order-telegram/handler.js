"use strict";

const { errors } = require("@strapi/utils");
const { ERROR_CODES, ORDER_UID, getTable, parseOrderItems, runLockedOrder, tableOf } = require("../api/order/utils/order-stock");
const { changeOrderItems, consumeOrderStock, orderAmounts } = require("../api/order/utils/order-item-changes");
const { queueOrderReport } = require("../order-report/events");
const { applyTracking } = require("../order-tracking/operations");
const { refreshTracking } = require("../order-tracking/scheduler");
const { replies: trackingReplies } = require("../order-tracking/uk");
const { trackingConfig, trackingEvent } = require("../order-tracking/store");
const { scrub } = require("../supplier-watch/telegram");
const { describeMessage, saveComment } = require("./comments");
const { ORDER_COMMENT_UID } = require("./content-types");
const { parseComment } = require("./commands");
const { confirmForward } = require("./delivery");
const { PostBodyError, refreshOrderHeader } = require("./header");
const { findPostByThread, linesMatchPost, recordThread } = require("./posts");
const {
  PAYMENT_REPLIES,
  PAYMENT_SET,
  REASON,
  REFUND,
  REPLIES,
  STATUS,
  describeChange,
  describeProductProblems,
  describeProblems,
  describeUnmatched,
  describeZeroed,
  splitReply,
} = require("./texts");

const ADMIN_STATUSES = new Set(["creator", "administrator"]);
const THUMBS_UP = [{ type: "emoji", emoji: "👍" }];

const isClosed = (status) => status === STATUS.cancelled || status === STATUS.done;
const paymentChange = ({ action, amount }, { status, total, stored }) => {
  if (action === "invalid-paid") return { refused: PAYMENT_REPLIES.invalidPaid };
  if (action === "invalid-refund") return { refused: PAYMENT_REPLIES.invalidRefund };
  if (action === "paid") {
    const answer = status === STATUS.cancelled ? PAYMENT_REPLIES.returnMoney : undefined;
    return { data: { paid: true, refund: null, refundAmount: null }, answer };
  }
  if (action === "unpaid") return { data: { paid: false, refund: null, refundAmount: null } };
  if (action === "unrefund") return { data: { refund: null, refundAmount: null } };
  if (amount === null) return { data: { refund: REFUND.full, refundAmount: null }, answer: PAYMENT_REPLIES.full(total) };
  if (status === STATUS.cancelled) return { refused: PAYMENT_REPLIES.cancelled };
  if (status !== STATUS.done && !stored.paid && !stored.refund) return { refused: PAYMENT_REPLIES.notPaid };
  if (amount > total) return { refused: PAYMENT_REPLIES.tooMuch(total) };
  if (amount === total) return { data: { refund: REFUND.full, refundAmount: null }, answer: PAYMENT_REPLIES.full(total) };
  return {
    data: { refund: REFUND.partial, refundAmount: amount },
    answer: PAYMENT_REPLIES.partial(amount, total),
  };
};

const holdsMoney = (payment) =>
  payment?.refund === REFUND.partial || (Boolean(payment?.paid) && payment.refund !== REFUND.full);

const isShippingNote = (command, text) => command?.status === STATUS.shipped && !/^📦\uFE0F?$/u.test(text.trim());

const createUpdateHandler = (strapi, { client, config, now = () => new Date(), adminCacheMs = 300000 }) => {
  const admins = new Map();
  const queues = new Map();

  const errorText = (error) => scrub(error?.message ?? error, config.botToken);

  const serialize = (key, work) => {
    const run = (queues.get(key) ?? Promise.resolve()).then(work);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  };

  const reply = async (messageId, text, { privateReply = false } = {}) => {
    for (const part of splitReply(text)) {
      try {
        await client.call("sendMessage", {
          chat_id: config.groupId,
          text: part,
          reply_parameters: { message_id: messageId },
        });
      } catch (error) {
        const detail = privateReply ? "" : `: ${errorText(error)}`;
        strapi.log.error(`Order comment ${messageId} got no reply in Telegram${detail}`);
      }
    }
  };

  const thumbsUp = async (messageId) => {
    try {
      await client.call("setMessageReaction", {
        chat_id: config.groupId,
        message_id: messageId,
        reaction: THUMBS_UP,
      });
    } catch (error) {
      strapi.log.warn(`Order comment ${messageId} got no reaction in Telegram: ${errorText(error)}`);
    }
  };

  const isAdmin = async ({ anonymous, authorId }, refresh = false) => {
    if (anonymous) return true;
    if (authorId === null) return false;
    const cached = admins.get(authorId);
    if (!refresh && cached && now().getTime() - cached.at < adminCacheMs) return cached.admin;
    const member = await client.call("getChatMember", { chat_id: config.groupId, user_id: authorId });
    const admin = ADMIN_STATUSES.has(member?.status);
    admins.set(authorId, { admin, at: now().getTime() });
    return admin;
  };

  const markStatusSet = (commentId, status) =>
    strapi.db.query(ORDER_COMMENT_UID).update({ where: { id: commentId }, data: { statusSet: status } });

  const statusSetOf = async (commentId) =>
    (await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { id: commentId }, select: ["statusSet"] }))
      ?.statusSet ?? null;

  // Runs after a committed change, so a failed read must not cost the report about that change.
  const paymentWarning = async (orderId, applies, text) => {
    try {
      const payment = await strapi.db.query(ORDER_UID).findOne({ where: { id: orderId }, select: ["paid", "refund"] });
      return applies(payment) ? text : null;
    } catch (error) {
      strapi.log.error(`Order ${orderId} payment could not be read: ${errorText(error)}`);
      return PAYMENT_REPLIES.unknown;
    }
  };

  const refreshPosts = async (orderId) => {
    try {
      await refreshOrderHeader(strapi, orderId);
      return null;
    } catch (error) {
      strapi.log.error(`Order ${orderId} posts were not refreshed in Telegram: ${errorText(error)}`);
      return error;
    }
  };

  const statusChange = ({ status, cancelReason }, described) => ({
    orderStatus: status,
    cancelReason,
    statusChangedBy: described.authorName,
    statusChangedAt: now(),
    statusCommentId: described.messageId,
  });

  const refreshStatus = async (orderId, messageId) => {
    const failure = await refreshPosts(orderId);
    if (failure) await reply(messageId, failure instanceof PostBodyError ? REPLIES.bodyFailed : REPLIES.headerFailed);
  };

  const handleShippingNote = async (order, comment, described, command, isEdit) => {
    const { messageId } = described;
    if (!isEdit && !comment.created && await statusSetOf(comment.id)) return "duplicate";
    const admin = await isAdmin(described);
    const outcome = await runLockedOrder(strapi, order.id, async ({ row, orders }) => {
      const stored = await strapi.db.query(ORDER_COMMENT_UID).findOne({
        where: { id: comment.id }, select: ["statusSet", "text"],
      });
      if (!stored || stored.text !== comment.text) return "note";
      // A second handler may have finished while this one was checking permissions.
      if (!isEdit && stored.statusSet) return "duplicate";
      const status = row[orders.columns.orderStatus];
      const closed = isClosed(order.orderStatus) || isClosed(status);
      if (isEdit) {
        const current = await strapi.db.query(ORDER_UID).findOne({
          where: { id: order.id }, select: ["statusCommentId"],
        });
        if (Number(current.statusCommentId) !== messageId || closed) return "note";
      }
      const rejected = !admin || closed;
      if (!rejected && status !== STATUS.shipped) {
        await strapi.documents(ORDER_UID).update({
          documentId: order.documentId, data: statusChange(command, described),
        });
      }
      if (!isEdit || !rejected) {
        const saved = await markStatusSet(comment.id, rejected ? "rejected" : STATUS.shipped);
        if (!saved) throw new Error("Missing shipping note");
      }
      if (rejected) return admin ? "rejected" : "denied";
      return status === STATUS.shipped ? "same" : "changed";
    }).catch(async (error) => {
      const outOfStock = error?.details?.code === ERROR_CODES.outOfStock;
      if (!outOfStock && !(error instanceof errors.ValidationError)) throw error;
      if (!outOfStock) strapi.log.error("Order status change by shipping note failed validation");
      if (comment.created || isEdit) {
        await reply(messageId, outOfStock ? REPLIES.outOfStock : REPLIES.failed, { privateReply: true });
      }
      return "failed";
    });
    if (outcome === "denied" || outcome === "rejected") {
      await reply(messageId, outcome === "denied" ? REPLIES.notAdmin : trackingReplies.closedNote, { privateReply: true });
    } else if (outcome === "changed" || outcome === "same") {
      await thumbsUp(messageId);
      if (outcome === "changed") await refreshStatus(order.id, messageId);
    }
    return outcome ?? "ignored";
  };

  // A supplier cancel zeroes the stock instead of returning it, so the status update must find nothing reserved.
  const updateStatus = async (order, data, consumesStock) => {
    const update = () => strapi.documents(ORDER_UID).update({ documentId: order.documentId, data });
    if (!consumesStock) {
      await update();
      return { unmatched: [], zeroed: [] };
    }
    return strapi.db.transaction(async () => {
      const consumed = await consumeOrderStock(strapi, order.id, { at: data.statusChangedAt });
      await update();
      return consumed;
    });
  };

  const handleStatus = async (order, comment, described, command, redelivered, { emptied = false } = {}) => {
    const { messageId } = described;
    const { status, cancelReason } = command;
    if (redelivered && (await statusSetOf(comment.id))) return "duplicate";
    const reasonChanged = status === STATUS.cancelled && order.cancelReason !== cancelReason;
    if (status === order.orderStatus && !reasonChanged) {
      await thumbsUp(messageId);
      await markStatusSet(comment.id, status);
      if (redelivered) await refreshPosts(order.id);
      return "same";
    }

    const reasonOnly = status === order.orderStatus;
    const data = reasonOnly ? { cancelReason } : statusChange(command, described);
    const consumesStock = !reasonOnly && cancelReason === REASON.supplierOut;
    let unmatched;
    let zeroed;
    try {
      ({ unmatched, zeroed } = await updateStatus(order, data, consumesStock));
    } catch (error) {
      const outOfStock = error?.details?.code === ERROR_CODES.outOfStock;
      if (!outOfStock) {
        strapi.log.error(`Order ${order.id} status was not changed by comment ${messageId}: ${errorText(error)}`);
      }
      if (!redelivered) await reply(messageId, outOfStock ? REPLIES.outOfStock : REPLIES.failed);
      return "failed";
    }

    await thumbsUp(messageId);
    await markStatusSet(comment.id, status);
    const zeroedText = describeZeroed(zeroed);
    const moneyWarning = status === STATUS.cancelled && !reasonOnly
      ? await paymentWarning(order.id, holdsMoney, PAYMENT_REPLIES.returnMoney)
      : null;
    const summary = emptied
      ? [REPLIES.emptied, zeroedText].filter(Boolean).join("\n")
      : reasonOnly
        ? REPLIES.reasonOnly
        : zeroedText;
    if (summary) await reply(messageId, summary);
    if (moneyWarning) await reply(messageId, moneyWarning);
    if (unmatched.length) await reply(messageId, describeUnmatched(unmatched));
    await refreshStatus(order.id, messageId);
    return "changed";
  };

  const handleItems = async (order, comment, described, command, redelivered) => {
    const { messageId } = described;
    const answer = (text) => (redelivered ? undefined : reply(messageId, text));
    if (redelivered && (await statusSetOf(comment.id))) return "duplicate";
    if (command.lines.length === 0) {
      await answer(REPLIES.noPositions);
      return "rejected";
    }
    if (!(await linesMatchPost(strapi, order))) {
      await answer(REPLIES.itemsEdited);
      return "rejected";
    }

    let result;
    try {
      result = await changeOrderItems(
        strapi,
        order.id,
        { kind: command.kind, reason: command.reason, lines: command.lines },
        { authorName: described.authorName, authorId: described.authorId, commentMessageId: messageId, at: now() },
      );
    } catch (error) {
      const outOfStock = error?.details?.code === ERROR_CODES.outOfStock;
      if (!outOfStock) {
        strapi.log.error(`Order ${order.id} items were not changed by comment ${messageId}: ${errorText(error)}`);
      }
      const shortage = command.kind === "add" ? REPLIES.addShortage : REPLIES.restoreShortage;
      await answer(outOfStock ? shortage : REPLIES.itemsFailed);
      return "failed";
    }

    switch (result.outcome) {
      case "done-before":
        await refreshPosts(order.id);
        return "duplicate";
      case "empties":
        return handleStatus(
          order,
          comment,
          described,
          { status: STATUS.cancelled, cancelReason: command.reason },
          redelivered,
          { emptied: true },
        );
      case "changed": {
        queueOrderReport(strapi, order.id);
        await thumbsUp(messageId);
        const summary = describeChange({ ...result, kind: command.kind, reason: command.reason });
        const moneyWarning = command.kind === "remove"
          ? await paymentWarning(order.id, (payment) => payment?.refund === REFUND.partial, PAYMENT_REPLIES.itemsChanged)
          : null;
        await reply(messageId, [summary, moneyWarning].filter(Boolean).join("\n"));
        if (await refreshPosts(order.id)) await reply(messageId, REPLIES.postFailed);
        return "items";
      }
      case "cancelled":
        if (redelivered) await refreshPosts(order.id);
        await answer(REPLIES.orderCancelled);
        return "rejected";
      case "edited":
        await answer(REPLIES.itemsEdited);
        return "rejected";
      case "rejected":
        await answer(result.productProblems
          ? describeProductProblems(result.productProblems)
          : result.problems?.length ? describeProblems(result.problems) : REPLIES.noPositions);
        return "rejected";
      default:
        strapi.log.error(`Order ${order.id} items change by comment ${messageId} ended as "${result.outcome}"`);
        await answer(REPLIES.itemsFailed);
        return "failed";
    }
  };

  // Written past the order lifecycles: they drop payment fields, so a stale admin form cannot undo a command.
  const handlePayment = async (order, comment, described, command, redelivered, admin) => {
    const { messageId } = described;
    let result;
    try {
      result = await runLockedOrder(strapi, order.id, async ({ trx, row, orders }) => {
        if (await statusSetOf(comment.id)) return { outcome: "duplicate" };
        const table = getTable(strapi, ORDER_UID, ["paid", "refund", "refundAmount", "updatedAt"]);
        const { columns } = table;
        const saved = await tableOf(trx, table).where("id", order.id).first(columns.paid, columns.refund);
        const { data, answer, refused } = admin
          ? paymentChange(command, {
              status: row[orders.columns.orderStatus],
              total: orderAmounts(parseOrderItems(row[orders.columns.order])).amountWithDiscount,
              stored: { paid: saved[columns.paid], refund: saved[columns.refund] },
            })
          : { refused: PAYMENT_REPLIES.notAdmin };
        const marked = await markStatusSet(comment.id, refused ? "rejected" : PAYMENT_SET[command.action]);
        if (!marked) throw new Error("the comment is gone");
        if (refused) return { outcome: admin ? "rejected" : "denied", answer: refused };
        const changed = Object.fromEntries(Object.entries(data).map(([field, value]) => [columns[field], value]));
        await tableOf(trx, table).where("id", order.id).update({ ...changed, [columns.updatedAt]: new Date() });
        const lines = [
          answer,
          data.refund === REFUND.partial && row[orders.columns.originalItems] && PAYMENT_REPLIES.itemsChanged,
          !row[orders.columns.orderStatus] && PAYMENT_REPLIES.noStatus,
        ];
        return { outcome: "payment", answer: lines.filter(Boolean).join("\n") };
      });
    } catch (error) {
      strapi.log.error(`Order ${order.id} payment was not changed by comment ${messageId}: ${errorText(error)}`);
      if (!redelivered) await reply(messageId, PAYMENT_REPLIES.failed);
      return "failed";
    }
    if (!result) return "ignored";
    // A COMMIT that Postgres refuses resolves like a successful one, so the mark is read back.
    // A failed read is thrown on: Telegram delivers the comment again and the lock tells what was saved.
    if (!(await statusSetOf(comment.id))) {
      strapi.log.error(`Order ${order.id} payment by comment ${messageId} was not committed`);
      if (!redelivered) await reply(messageId, PAYMENT_REPLIES.failed);
      return "failed";
    }
    const changed = result.outcome === "payment" || result.outcome === "duplicate";
    if (changed) queueOrderReport(strapi, order.id);
    if (result.outcome === "payment") await thumbsUp(messageId);
    if (result.answer) await reply(messageId, result.answer);
    if (changed && (await refreshPosts(order.id)) && result.outcome === "payment") {
      await reply(messageId, PAYMENT_REPLIES.postFailed);
    }
    return result.outcome;
  };

  // The edited text is never run, but a command saved before the edit may still miss its post and sheet row.
  const handleEditedPayment = async (order, comment) => {
    if (await statusSetOf(comment.id)) {
      queueOrderReport(strapi, order.id);
      await refreshPosts(order.id);
    }
    return "note";
  };

  const handleTracking = async (order, described, command, actor, isEdit) => {
    const { messageId } = described;
    try {
      const orderId = order.id;
      if (!isEdit && command.positions && !isClosed(order.orderStatus) && !(await linesMatchPost(strapi, order))) {
        const admin = await isAdmin(described, true);
        await reply(messageId, admin ? REPLIES.itemsEdited : trackingReplies.denied, { privateReply: true });
        return admin ? "rejected" : "denied";
      }
      const comment = await saveComment(strapi, orderId, { ...described, text: "[tracking]" });
      if (isEdit || comment.outdated) return "note";
      const admin = await isAdmin(described, true);
      const refreshed = admin && command.kind === "verify" ? await refreshTracking(strapi, orderId) : null;
      const unchecked = command.kind === "verify" && trackingConfig(strapi).mode === "live" &&
        !["waiting", "problem", "shipped", "done"].includes(refreshed?.outcome);
      const result = await applyTracking(strapi, orderId, command, { messageId, actor, admin, now, unchecked });
      if (result?.text) await reply(messageId, result.text, { privateReply: true });
      return result?.outcome ?? "ignored";
    } catch {
      // Database errors can include the query and its bound tracking number.
      throw new Error("Could not process a tracking command");
    }
  };

  const handleComment = async (orderId, described, isEdit, senderChatId) => {
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { id: orderId },
      select: ["id", "documentId", "orderStatus", "statusCommentId", "cancelReason", "order", "originalItems"],
    });
    if (!order) return "ignored";
    const incoming = parseComment(described.text);
    if ((isEdit || incoming?.type === "tracking" || isShippingNote(incoming, described.text)) &&
      await trackingEvent(strapi, described.messageId)) {
      return isEdit ? "note" : "duplicate";
    }
    if (incoming?.type === "tracking") {
      const actor = described.anonymous ? `chat:${senderChatId}` : `user:${described.authorId}`;
      return handleTracking(order, described, incoming, actor, isEdit);
    }
    const comment = await saveComment(strapi, order.id, described);
    const { messageId } = described;
    if (isEdit && (comment.outdated || Number(order.statusCommentId) !== messageId)) return "note";
    const command = comment.text === described.text ? incoming : parseComment(comment.text);
    if (command?.type === "tracking") return "note";
    if (!command && incoming?.type === "payment" && !isEdit) return handleEditedPayment(order, comment);
    if (!command || (isEdit && command.type !== "status")) return "note";
    if (comment.text !== described.text && [incoming?.type, command.type].includes("payment")) {
      return handleEditedPayment(order, comment);
    }
    if (isShippingNote(command, comment.text)) {
      try {
        return await handleShippingNote(order, comment, described, command, isEdit);
      } catch {
        throw new Error("Could not process a shipping note");
      }
    }

    const redelivered = !comment.created && !isEdit;
    if (command.type === "payment") {
      return handlePayment(order, comment, described, command, redelivered, await isAdmin(described, true));
    }
    if (!(await isAdmin(described))) {
      if (!redelivered) await reply(messageId, REPLIES.notAdmin);
      return "denied";
    }
    return command.type === "items"
      ? handleItems(order, comment, described, command, redelivered)
      : handleStatus(order, comment, described, command, redelivered);
  };

  const handle = async (update) => {
    const message = update?.message ?? update?.edited_message;
    if (!message || message.chat?.id !== config.groupId) return "ignored";

    if (message.is_automatic_forward) {
      const origin = message.forward_origin;
      if (update.message && origin?.chat?.id === config.channelId) {
        const post = await recordThread(strapi, {
          channelMessageId: origin.message_id,
          threadMessageId: message.message_id,
          text: message.text,
        });
        if (post?.recovered) await refreshPosts(post.orderId);
        if (!post && message.text) {
          await confirmForward(strapi, { channelMessageId: origin.message_id, text: message.text });
        }
      }
      return "thread";
    }

    const described = describeMessage(message, config.groupId, config.channelId);
    const botAuthor = message.from?.is_bot && !described.anonymous;
    if (!message.message_thread_id || botAuthor || (!described.text && !described.media)) return "ignored";

    const post = await findPostByThread(strapi, message.message_thread_id);
    if (!post?.orderId) return "ignored";
    return serialize(post.orderId, () => handleComment(post.orderId, described, !update.message, message.sender_chat?.id));
  };

  return { handle };
};

module.exports = { createUpdateHandler };
