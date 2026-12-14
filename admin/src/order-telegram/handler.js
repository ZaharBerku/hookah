"use strict";

const { ERROR_CODES } = require("../api/order/utils/order-stock");
const { scrub } = require("../supplier-watch/telegram");
const { describeMessage, saveComment } = require("./comments");
const { ORDER_COMMENT_UID } = require("./content-types");
const { refreshOrderHeader } = require("./header");
const { findPostByThread, recordThread } = require("./posts");
const { parseStatusComment } = require("./status");
const { REPLIES } = require("./texts");

const ORDER_UID = "api::order.order";
const ADMIN_STATUSES = new Set(["creator", "administrator"]);
const THUMBS_UP = [{ type: "emoji", emoji: "👍" }];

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

  const reply = async (messageId, text) => {
    try {
      await client.call("sendMessage", {
        chat_id: config.groupId,
        text,
        reply_parameters: { message_id: messageId },
      });
    } catch (error) {
      strapi.log.error(`Order comment ${messageId} got no reply in Telegram: ${errorText(error)}`);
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

  const isAdmin = async ({ anonymous, authorId }) => {
    if (anonymous) return true;
    if (authorId === null) return false;
    const cached = admins.get(authorId);
    if (cached && now().getTime() - cached.at < adminCacheMs) return cached.admin;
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

  const handleComment = async (orderId, described, isEdit) => {
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { id: orderId },
      select: ["id", "documentId", "orderStatus", "statusCommentId"],
    });
    if (!order) return "ignored";
    const comment = await saveComment(strapi, order.id, described);
    const { messageId } = described;
    if (isEdit && Number(order.statusCommentId) !== messageId) return "note";
    const status = parseStatusComment(comment.text);
    if (!status) return "note";

    const redelivered = !comment.created && !isEdit;
    if (!(await isAdmin(described))) {
      if (!redelivered) await reply(messageId, REPLIES.notAdmin);
      return "denied";
    }
    if (redelivered && (await statusSetOf(comment.id))) return "duplicate";
    if (status === order.orderStatus) {
      await thumbsUp(messageId);
      await markStatusSet(comment.id, status);
      return "same";
    }

    try {
      await strapi.documents(ORDER_UID).update({
        documentId: order.documentId,
        data: {
          orderStatus: status,
          statusChangedBy: described.authorName,
          statusChangedAt: now(),
          statusCommentId: messageId,
        },
      });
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
    try {
      await refreshOrderHeader(strapi, order.id);
    } catch (error) {
      strapi.log.error(`Order ${order.id} header was not refreshed in Telegram: ${errorText(error)}`);
      await reply(messageId, REPLIES.headerFailed);
    }
    return "changed";
  };

  const handle = async (update) => {
    const message = update?.message ?? update?.edited_message;
    if (!message || message.chat?.id !== config.groupId) return "ignored";

    if (message.is_automatic_forward) {
      const origin = message.forward_origin;
      if (update.message && origin?.chat?.id === config.channelId) {
        await recordThread(strapi, { channelMessageId: origin.message_id, threadMessageId: message.message_id });
      }
      return "thread";
    }

    const described = describeMessage(message, config.groupId, config.channelId);
    const botAuthor = message.from?.is_bot && !described.anonymous;
    if (!message.message_thread_id || botAuthor || (!described.text && !described.media)) return "ignored";

    const post = await findPostByThread(strapi, message.message_thread_id);
    if (!post?.orderId) return "ignored";
    return serialize(post.orderId, () => handleComment(post.orderId, described, !update.message));
  };

  return { handle };
};

module.exports = { createUpdateHandler };
