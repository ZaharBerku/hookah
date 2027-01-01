"use strict";

const { ORDER_UID, REFUND, STATUS } = require("../api/order/utils/order-domain");
const { runOrderCommand, verifyCommand } = require("../api/order/utils/order-commands");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { agreedMoney, readPayments, paymentTotals } = require("../order-portal/settlement");
const { MAX_DELIVERY_LOSS, isDeliveryLoss } = require("../api/order/utils/order-delivery-loss");
const { queueOrderReport } = require("../order-report/events");
const { applyTracking } = require("../order-tracking/operations");
const { refreshTracking } = require("../order-tracking/scheduler");
const { replies: trackingReplies } = require("../order-tracking/uk");
const { trackingConfig, trackingEvent } = require("../order-tracking/store");
const { createAdminCheck } = require("../telegram/admin-check");
const { TelegramError, scrub } = require("../telegram/client");
const { failureText, toSafeError } = require("../telegram/failure");
const { describeMessage, hasDecision, itemChangeExists, refuseEditedCommand, saveComment } = require("./comments");
const { ORDER_COMMENT_UID } = require("./content-types");
const { eventCommand, requiredSyntax, syntaxAllows } = require("./commands");
const { confirmForward } = require("./delivery");
const { PostBodyError, refreshFailure, refreshOrderHeader } = require("./header");
const { createIncoming, LostClaim } = require("./incoming");
const { linesMatchPost, recordThread } = require("./posts");
const { handleReviewCallback, wakeShipmentReviews } = require("./shipment-reviews");
const { manualWarnings } = require("./shipment-reviews.uk");
const {
  LOSS_REPLIES,
  PAYMENT_REPLIES,
  REPLIES,
  describeChange,
  describeProductProblems,
  describeProblems,
  describeUnmatched,
  describeZeroed,
  splitReply,
} = require("./texts");

const THUMBS_UP = [{ type: "emoji", emoji: "👍" }];

const holdsMoney = (payment) =>
  payment?.refund === REFUND.partial || (Boolean(payment?.paid) && payment.refund !== REFUND.full);

const repliesOf = (command) =>
  isDeliveryLoss(command) ? LOSS_REPLIES : command.type === "payment" ? PAYMENT_REPLIES : REPLIES;

const createUpdateHandler = (strapi, { client, config, now = () => new Date(), adminCacheMs }) => {
  const checkAdmin = createAdminCheck({ client, now, adminCacheMs });

  const errorText = (error) => error?.code || error?.sql || error?.bindings
    ? "Order operation failed" : error instanceof TelegramError ? failureText(error) : scrub(error?.message ?? error, config.botToken);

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

  const authorize = async ({ anonymous, authorId }, context, refresh) => {
    if (context.denied) return false;
    const admin = anonymous || await checkAdmin(config.groupId, authorId, context.refresh || refresh);
    if (!admin) await context.deny();
    return admin;
  };

  const statusSetOf = async (commentId) =>
    (await strapi.db.query(ORDER_COMMENT_UID).findOne({ where: { id: commentId }, select: ["statusSet"] }))
      ?.statusSet ?? null;

  // Runs after a committed change, so a failed read must not cost the report about that change.
  const paymentWarning = async (orderId, status) => {
    const completed = status === STATUS.done;
    const cancelled = status === STATUS.cancelled;
    try {
      const payment = await strapi.db.query(ORDER_UID).findOne({
        where: { id: orderId },
        select: ["paid", "refund", "checkoutVersion", "documentId", "revision", "order", "contentRevision",
          ...(completed ? ["orderStatus"] : [])],
      });
      if (completed && payment?.orderStatus !== STATUS.done) return null;
      if (payment?.checkoutVersion === 2 && payment.order?.some((line) => line.salePricing)) {
        if (!cancelled && !completed) return null;
        const entries = (await readPayments(strapi, [payment])).get(payment.documentId);
        if (completed) {
          const sale = await readPricing(strapi, payment.documentId, payment.contentRevision);
          if (!sale) return PAYMENT_REPLIES.verifyFailed;
          const money = agreedMoney(payment, sale.quote, entries);
          return money.awaitingPaymentVerification ? PAYMENT_REPLIES.verify(money.collectibleKop / 100) : null;
        }
        const { paidKop, refundedKop } = paymentTotals(entries);
        return paidKop > refundedKop ? PAYMENT_REPLIES.returnBalance((paidKop - refundedKop) / 100) : null;
      }
      if (completed) return null;
      if (cancelled) return holdsMoney(payment) ? PAYMENT_REPLIES.returnMoney : null;
      return payment?.refund === REFUND.partial ? PAYMENT_REPLIES.itemsChanged : null;
    } catch (error) {
      strapi.log.error(`Order ${orderId} payment could not be read: ${errorText(error)}`);
      return completed ? PAYMENT_REPLIES.verifyFailed : PAYMENT_REPLIES.unknown;
    }
  };

  const refreshPosts = async (orderId) => {
    let timer;
    const delivery = refreshOrderHeader(strapi, orderId).then(() => null, (error) => {
      refreshFailure(strapi, orderId, error);
      return error;
    });
    try {
      return await Promise.race([
        delivery,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2500); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const refreshStatus = async (orderId, messageId) => {
    const failure = await refreshPosts(orderId);
    if (failure) await reply(messageId, failure instanceof PostBodyError ? REPLIES.bodyFailed : REPLIES.headerFailed);
  };

  const answerStatus = async (orderId, messageId, result) => {
    await thumbsUp(messageId);
    const reminder = manualWarnings[result.shipmentWarning];
    if (reminder && trackingConfig(strapi).mode === "live") void reply(messageId, reminder, { privateReply: true });
    if (result.statusSet === STATUS.done) {
      const warning = await paymentWarning(orderId, STATUS.done);
      if (warning) await reply(messageId, warning);
    }
    if (result.outcome === "same") return;
    const { reasonOnly, emptied, zeroed, unmatched, statusSet } = result;
    const zeroedText = describeZeroed(zeroed);
    const summary = emptied
      ? [REPLIES.emptied, zeroedText].filter(Boolean).join("\n")
      : reasonOnly ? REPLIES.reasonOnly : zeroedText;
    if (summary) await reply(messageId, summary);
    if (statusSet === STATUS.cancelled && !reasonOnly) {
      const warning = await paymentWarning(orderId, STATUS.cancelled);
      const notes = [warning, result.remindLoss && LOSS_REPLIES.remind].filter(Boolean);
      if (notes.length) await reply(messageId, notes.join("\n"));
    }
    if (unmatched.length) await reply(messageId, describeUnmatched(unmatched));
    await refreshStatus(orderId, messageId);
  };

  const settlePayment = async (orderId, messageId, outcome, lines, postFailed) => {
    queueOrderReport(strapi, orderId);
    if (outcome === "payment") {
      await thumbsUp(messageId);
      if (lines.some(Boolean)) await reply(messageId, lines.filter(Boolean).join("\n"), { privateReply: true });
    }
    if (await refreshPosts(orderId) && outcome === "payment") await reply(messageId, postFailed, { privateReply: true });
  };

  const answerPayment = async (orderId, messageId, command, result) => {
    const { outcome, refusal, notice, total, itemsChanged, noStatus } = result;
    if (outcome === "denied") return reply(messageId, PAYMENT_REPLIES.notAdmin, { privateReply: true });
    if (refusal === "chooseRefund") return reply(messageId, PAYMENT_REPLIES.chooseRefund(result), { privateReply: true });
    if (refusal) {
      const text = ["tooMuch", "abovePayment"].includes(refusal) ? PAYMENT_REPLIES[refusal](total) : PAYMENT_REPLIES[refusal];
      return reply(messageId, text, { privateReply: true });
    }
    const answer = result.returnedKop ? PAYMENT_REPLIES.returned(result)
      : notice === "partial" ? PAYMENT_REPLIES.partial(command.amount, total)
      : notice === "full" ? PAYMENT_REPLIES.full(total) : PAYMENT_REPLIES[notice];
    const lines = [answer, itemsChanged && PAYMENT_REPLIES.itemsChanged, noStatus && PAYMENT_REPLIES.noStatus];
    await settlePayment(orderId, messageId, outcome, lines, PAYMENT_REPLIES.postFailed);
  };

  const answerLoss = async (orderId, messageId, result) => {
    const { outcome, refusal, amount, noStatus } = result;
    if (outcome === "denied") return reply(messageId, LOSS_REPLIES.notAdmin, { privateReply: true });
    if (refusal) {
      const text = refusal === "tooMuch" ? LOSS_REPLIES.tooMuch(MAX_DELIVERY_LOSS) : LOSS_REPLIES[refusal];
      return reply(messageId, text, { privateReply: true });
    }
    const lines = [amount && LOSS_REPLIES.recorded(amount), noStatus && PAYMENT_REPLIES.noStatus];
    await settlePayment(orderId, messageId, outcome, lines, amount ? LOSS_REPLIES.postFailed : LOSS_REPLIES.clearFailed);
  };

  const answerItems = async (orderId, messageId, command, result) => {
    queueOrderReport(strapi, orderId);
    await thumbsUp(messageId);
    const summary = describeChange({ ...result, kind: command.kind, reason: command.reason });
    const warning = command.kind === "remove"
      ? await paymentWarning(orderId)
      : null;
    await reply(messageId, [summary, warning].filter(Boolean).join("\n"));
    if (await refreshPosts(orderId)) await reply(messageId, REPLIES.postFailed);
  };

  // The inbox has verified the outer COMMIT. A failed follow-up read cannot undo the saved decision.
  const checkReceipt = (orderId, read) => read().catch(read).catch(() => {
    strapi.log.warn(`Order ${orderId} command receipt could not be reread after commit`);
    return "committed";
  });

  const handleCommand = async (orderId, comment, event, command, context) => {
    const { described, isEdit, updateId, expected } = event;
    const { messageId, authorName, authorId } = described;
    const payment = command.type === "payment";
    const loss = isDeliveryLoss(command);
    const items = command.type === "items";
    const failure = items ? REPLIES.itemsFailed : repliesOf(command).failed;
    const { redelivered } = comment;
    const admin = !comment.state?.outcome && await authorize(described, context, payment || !comment.created);
    let result;
    try {
      result = await context.commit(() => runOrderCommand(strapi, orderId, {
        comment, command, admin, isEdit,
        submission: !isEdit && comment.state?.unchangedStatus && comment.text === described.text
          ? { at: described.sentAt.getTime(), updateId, expected } : null,
        author: { authorName, authorId, commentMessageId: messageId, at: now() },
        matchesPost: (current) => linesMatchPost(strapi, current),
      }));
      if (!result) return "queued";
    } catch (error) {
      if (error instanceof LostClaim) throw error;
      const action = items ? "items were" : loss ? "delivery loss was" : payment ? "payment was" : "status was";
      strapi.log.error(`Order ${orderId} ${action} not changed or confirmation failed for comment ${messageId}: ${errorText(error)}`);
      if (await context.notify()) await reply(messageId, failure, { privateReply: true });
      throw new Error("Could not process the order command");
    }
    const verified = await checkReceipt(orderId, () => verifyCommand(strapi, comment, result));
    if (verified === "superseded") {
      if (payment || items) queueOrderReport(strapi, orderId);
      await refreshPosts(orderId);
      return "note";
    }
    if (verified === "missing") {
      if (await context.notify()) await reply(messageId, failure, { privateReply: true });
      throw new Error("The order command was not committed");
    }

    const { outcome, repeated, refusal, problems, productProblems } = result;
    if (outcome === "ignored" || outcome === "note") return outcome;
    if (outcome === "proposed") {
      await reply(messageId, REPLIES.proposed, { privateReply: true });
    } else if (outcome === "stale") {
      await reply(messageId, REPLIES.stale, { privateReply: true });
    } else if (outcome === "failed") {
      const shortage = items
        ? command.kind === "add" ? REPLIES.addShortage : REPLIES.restoreShortage
        : REPLIES.outOfStock;
      if (!repeated) await reply(messageId, result.shortage ? shortage : REPLIES.invalid, { privateReply: true });
    } else if (loss) {
      await answerLoss(orderId, messageId, result);
    } else if (payment) {
      await answerPayment(orderId, messageId, command, result);
    } else if (outcome === "duplicate" || repeated) {
      if (outcome === "duplicate" && items) await refreshPosts(orderId);
    } else if (outcome === "denied") {
      await reply(messageId, REPLIES.notAdmin, { privateReply: true });
    } else if (outcome === "rejected") {
      if (result.recovered) await refreshPosts(orderId);
      else {
        const text = productProblems ? describeProductProblems(productProblems)
          : problems?.length ? describeProblems(problems) : REPLIES[refusal] ?? REPLIES.noPositions;
        await reply(messageId, text, { privateReply: true });
      }
    } else if (outcome === "items") {
      await answerItems(orderId, messageId, command, result);
    } else {
      await answerStatus(orderId, messageId, result);
      if (redelivered && outcome === "same") await refreshPosts(orderId);
    }
    return outcome;
  };

  // The edited text is never run, but a command saved before the edit may still miss its post and sheet row.
  const handleEditedPayment = async (order, comment) => {
    if (await statusSetOf(comment.id)) {
      queueOrderReport(strapi, order.id);
      await refreshPosts(order.id);
    }
    return "note";
  };

  const handleEditedOriginal = async (order, comment, described, command, context) => {
    const { messageId } = described;
    const payment = command.type === "payment";
    const tracking = command.type === "tracking";
    if (hasDecision(comment)) return payment ? handleEditedPayment(order, comment) : "note";
    if (["items", "status"].includes(command.type) && Number(order.statusCommentId) === messageId) return "note";
    if (command.type === "items" && await itemChangeExists(strapi, order.id, messageId)) return "note";
    const admin = await authorize(described, context, true);
    const refused = await context.commit((trx) => refuseEditedCommand(strapi, trx, comment, admin));
    if (refused) {
      const messages = repliesOf(command);
      const text = admin ? messages.edited : tracking ? trackingReplies.denied : messages.notAdmin;
      await reply(messageId, text, { privateReply: true });
    }
    return "note";
  };

  const handleTracking = async (order, event, command, actor, context) => {
    const { described, thread, isEdit, updateId, syntax } = event;
    const { messageId } = described;
    try {
      const orderId = order.id;
      const comment = await saveComment(strapi, orderId, { ...described, text: "[tracking]" }, {
        updateId, syntax, check: context.check,
      });
      if (comment.ignored) return "ignored";
      if (isEdit || hasDecision(comment) || !syntaxAllows(comment.state?.syntax, requiredSyntax(event))) return "note";
      if (comment.outdated || context.editedBeforeClaim) {
        return await handleEditedOriginal(order, comment, described, command, context);
      }
      const admin = await authorize(described, context, true);
      const refreshed = admin && command.kind === "verify" ? await refreshTracking(strapi, orderId) : null;
      const unchecked = command.kind === "verify" && trackingConfig(strapi).mode === "live" &&
        !["waiting", "problem", "shipped", "done"].includes(refreshed?.outcome);
      const result = await context.commit(() => applyTracking(strapi, orderId, command, {
        messageId, threadId: thread, groupId: config.groupId, channelId: config.channelId,
        comment, actor, admin, now, unchecked,
        matchesPost: (current) => linesMatchPost(strapi, current), mismatch: REPLIES.itemsEdited,
      }));
      if (!result) return "ignored";
      const verified = await checkReceipt(orderId, async () =>
        await trackingEvent(strapi, messageId) ? "confirmed" : "missing");
      if (verified === "missing") throw new Error("Missing tracking result");
      if (result.outcome === "tracking" && command.kind === "confirm") wakeShipmentReviews(strapi, orderId);
      if (result.text) await reply(messageId, result.text, { privateReply: true });
      return result.outcome ?? "ignored";
    } catch (error) {
      if (error instanceof LostClaim) throw error;
      // Database errors can include the query and its bound tracking number.
      throw new Error("Could not process a tracking command");
    }
  };

  const handleComment = async (orderId, event, context) => {
    const { described, isEdit, senderChatId, updateId, expected } = event;
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { id: orderId },
      select: ["id", "orderStatus", "statusCommentId", "statusChangedAt", "cancelReason"],
    });
    if (!order) return "ignored";
    const incoming = eventCommand(event);
    if (await trackingEvent(strapi, described.messageId)) {
      return isEdit ? "note" : "duplicate";
    }
    if (incoming?.type === "tracking") {
      const actor = described.anonymous ? `chat:${senderChatId}` : `user:${described.authorId}`;
      return handleTracking(order, event, incoming, actor, context);
    }
    const comment = await saveComment(strapi, order.id, described, {
      updateId, expected, unchangedStatus: event.unchangedStatus, syntax: event.syntax, check: context.check,
    });
    if (comment.ignored) return "ignored";
    const { messageId } = described;
    if (!incoming || !syntaxAllows(comment.state?.syntax, requiredSyntax(event))) return "note";
    if (isEdit && (event.unchangedStatus || comment.outdated || comment.state?.decision?.emptied ||
      Number(order.statusCommentId) !== messageId)) return "note";
    const sameText = comment.text === described.text;
    const command = sameText ? incoming : eventCommand({ described: comment, syntax: comment.state?.syntax });
    const unverifiedRepeat = sameText && !comment.state?.unchangedStatus && !hasDecision(comment);
    const editedStatus = incoming?.type === "status" &&
      ((comment.outdated && (command?.type !== "status" || unverifiedRepeat)) || !context.hasRequiredEdit(comment));
    const editedCommand = ["items", "payment"].includes(incoming?.type) && (comment.outdated || context.editedBeforeClaim);
    if (!isEdit && (editedStatus || editedCommand)) {
      return handleEditedOriginal(order, comment, described, incoming, context);
    }
    if (command?.type === "tracking" || (isEdit && command?.type !== "status")) return "note";
    if (!sameText && [incoming?.type, command?.type].includes("payment")) {
      return handleEditedPayment(order, comment);
    }
    if (!command || (comment.outdated && (command.type !== "status" || incoming?.type !== "status"))) return "note";
    return handleCommand(orderId, comment, event, command, context);
  };

  const incoming = createIncoming(strapi, config, handleComment,
    (messageId) => reply(messageId, REPLIES.exhausted, { privateReply: true }));

  const handle = async (update) => {
    if (update?.callback_query) return handleReviewCallback(strapi, update.callback_query, { client, config, checkAdmin });
    const message = update?.message ?? update?.edited_message;
    if (config.ready === false || !message || message.chat?.id !== config.groupId) return "ignored";
    if (strapi.db.inTransaction()) throw new Error("Order updates require a committed transaction");

    if (message.is_automatic_forward) {
      const origin = message.forward_origin;
      if (update.message && origin?.chat?.id === config.channelId) {
        const post = await recordThread(strapi, {
          channelMessageId: origin.message_id,
          threadMessageId: message.message_id,
          text: message.text,
        });
        if (!post && message.text) {
          await confirmForward(strapi, { channelMessageId: origin.message_id, text: message.text });
        }
      }
      return "thread";
    }

    const described = describeMessage(message, config.groupId, config.channelId);
    if (update.edited_message) described.editedAt ??= described.sentAt;
    const botAuthor = message.from?.is_bot && !described.anonymous;
    if (botAuthor || (!described.text && !described.media)) return "ignored";
    if (![message.message_thread_id, message.message_id].every((id) => Number.isSafeInteger(id) && id > 0)) {
      return "ignored";
    }

    return incoming.submit({
      described, thread: message.message_thread_id, isEdit: !update.message,
      senderChatId: message.sender_chat?.id, updateId: update.update_id,
    }, message);
  };

  return {
    recover: incoming.recover,
    async handle(update) {
      try {
        return await handle(update);
      } catch (error) {
        const safe = error instanceof TelegramError ? toSafeError(error) : new Error(errorText(error));
        throw Object.assign(safe, { retryable: true });
      }
    },
  };
};

module.exports = { createUpdateHandler };
