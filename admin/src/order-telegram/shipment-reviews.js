"use strict";

const { botIdOf } = require("../telegram/client");
const { canRetryReply, claimReview, dueReviews, finishReview } = require("../order-tracking/reviews");
const { trackingConfig } = require("../order-tracking/store");
const { workers } = require("./refresh-queue");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { answers, buttons, reviewText } = require("./shipment-reviews.uk");

const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const currentConfig = (strapi, config) => {
  const current = readOrderTelegramConfig(strapi);
  return current.ready && current.botToken === config.botToken && current.groupId === config.groupId &&
    current.channelId === config.channelId && trackingConfig(strapi).mode === "live";
};

const botAuthor = (from, config) => from?.is_bot === true &&
  positiveId(from.id) && String(from.id) === botIdOf(config.botToken);

const inDiscussion = (message, job, config) => positiveId(message?.message_id) &&
  (!message.chat || message.chat.id === job.scope.groupId) && (!message.from || botAuthor(message.from, config)) &&
  (message.message_thread_id == null || message.message_thread_id === job.scope.threadId);

const send = async (client, config, job, replyTo) => {
  const sent = await client.call("sendMessage", {
    chat_id: job.scope.groupId, text: reviewText(job), reply_parameters: { message_id: replyTo },
  });
  if (!inDiscussion(sent, job, config) || sent.message_id === replyTo ||
    (sent.reply_to_message && sent.reply_to_message.message_id !== replyTo)) {
    return { failed: true };
  }
  return { messageId: sent.message_id };
};

const reply = async (strapi, client, config, job, signal) => {
  const { commentId, scope: { threadId } } = job;
  if (positiveId(commentId) && commentId !== threadId) {
    try {
      return await send(client, config, job, commentId);
    } catch (error) {
      if (error?.status !== 400 || !/message to be replied (?:to )?not found\.?$/i.test(error.message)) throw error;
      if (signal?.aborted || !await canRetryReply(strapi, job)) return { failed: true };
    }
  }
  if (signal?.aborted || !currentConfig(strapi, config)) return { failed: true };
  return send(client, config, job, threadId);
};

const edit = async (client, config, job) => {
  const keyboard = job.kind === "buttons" ? Object.entries(buttons).map(([action, text]) =>
    [{ text, callback_data: action + ":" + job.token }]) : [];
  try {
    const edited = await client.call("editMessageText", {
      chat_id: job.scope.groupId, message_id: job.messageId, text: reviewText(job),
      reply_markup: { inline_keyboard: keyboard },
    });
    if (edited !== true && (!inDiscussion(edited, job, config) || edited.message_id !== job.messageId)) {
      return { failed: true };
    }
  } catch (error) {
    if (error?.status !== 400 || !/message is not modified/i.test(error.message)) throw error;
  }
  return {};
};

const deliver = async (strapi, id, signal) => {
  // Only a second claim on the persisted message can obtain a button token.
  for (let pass = 0; pass < 3 && !signal?.aborted; pass++) {
    const job = await claimReview(strapi, id);
    if (!job) return;
    const config = readOrderTelegramConfig(strapi);
    const client = orderTelegramClient(strapi);
    if (signal?.aborted || !client || job.leaseUntil <= Date.now() || !currentConfig(strapi, config) ||
      job.scope.groupId !== config.groupId || job.scope.channelId !== config.channelId) return;
    let result;
    try {
      result = job.kind === "prompt" || job.kind === "notice"
        ? await reply(strapi, client, config, job, signal) : await edit(client, config, job);
      if (!currentConfig(strapi, config)) result.failed = true;
    } catch (error) {
      result = { failed: true, retryAfter: error?.retryAfter };
    }
    const saved = await finishReview(strapi, job, result);
    if (saved && (job.kind !== "prompt" || result.failed)) return;
  }
};

const drain = async (strapi, orderId, signal) => {
  if (signal?.aborted || !readOrderTelegramConfig(strapi).ready) return;
  const ids = await dueReviews(strapi, { orderId });
  for (const id of ids) {
    if (signal?.aborted) return;
    await deliver(strapi, id, signal).catch(() => strapi.log.warn("Shipment review delivery deferred"));
  }
};

const recoverShipmentReviews = async (strapi, { orderId, signal } = {}) => {
  if (strapi.db.inTransaction()) throw new Error("Shipment reviews require committed orders");
  const worker = workers.get(strapi);
  const stop = worker?.signal;
  const work = drain(strapi, orderId, signal && stop && signal !== stop ? AbortSignal.any([signal, stop]) : signal ?? stop);
  worker?.active.add(work);
  try {
    await work;
  } finally {
    worker?.active.delete(work);
  }
};

const wakeShipmentReviews = (strapi, orderId) => {
  recoverShipmentReviews(strapi, { orderId }).catch(() => strapi.log.warn("Shipment review recovery deferred"));
};

const trustedCallback = ({ from, message, inline_message_id, game_short_name }, config) =>
  inline_message_id == null && game_short_name == null && from?.is_bot === false && positiveId(from.id) &&
  positiveId(message?.date) && positiveId(message.message_id) && positiveId(message.message_thread_id) &&
  message.chat?.id === config.groupId && (message.chat.type == null || ["group", "supergroup"].includes(message.chat.type)) &&
  botAuthor(message.from, config) && from.id !== message.from.id &&
  !message.sender_chat && !message.via_bot && !message.is_automatic_forward &&
  !Object.keys(message).some((field) => field.startsWith("forward_"));

const decide = async (strapi, query, config, checkAdmin) => {
  const data = typeof query.data === "string" && /^(yes|no):([a-f0-9]{32})$/.exec(query.data);
  if (!data || !trustedCallback(query, config) || !currentConfig(strapi, config)) return "stale";
  const actorId = query.from.id;
  if (!await checkAdmin(config.groupId, actorId, true)) return "denied";
  if (!currentConfig(strapi, config)) return "stale";
  const { decideReview } = require("../order-tracking/decisions");
  const { outcome, orderId } = await decideReview(strapi, {
    action: data[1], token: data[2], actorId, groupId: config.groupId, channelId: config.channelId,
    threadId: query.message.message_thread_id, messageId: query.message.message_id,
  });
  if (orderId) wakeShipmentReviews(strapi, orderId);
  return outcome;
};

const handleReviewCallback = async (strapi, query, { client, config, checkAdmin }) => {
  if (typeof query?.id !== "string" || !query.id.trim()) return "ignored";
  if (strapi.db.inTransaction()) throw new Error("Shipment review callbacks require committed orders");
  let result = "failed";
  try {
    result = await decide(strapi, query, config, checkAdmin);
  } catch {
    strapi.log.warn("Shipment review decision could not be confirmed");
  }
  try {
    await client.call("answerCallbackQuery", { callback_query_id: query.id, text: answers[result] ?? answers.stale });
  } catch {
    strapi.log.warn("Shipment review callback could not be answered");
  }
  return result;
};

module.exports = { handleReviewCallback, recoverShipmentReviews, wakeShipmentReviews };
