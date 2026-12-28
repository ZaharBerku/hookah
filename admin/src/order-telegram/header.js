"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { loadOrderView } = require("../api/order/utils/order-item-changes");
const { scrub, TelegramError } = require("../supplier-watch/telegram");
const { ORDER_POST_UID } = require("./content-types");
const { patchPostTexts } = require("./post-body");
const { readPostedOrder } = require("./post-reads");
const { claimContinuation, displayMatchesOrder, finishContinuation, releaseContinuation } = require("./posts");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { formatHeader, replaceHeader } = require("./status");
const { EMOJI_BY_STATUS, TEXT_MAX, continuationTitle } = require("./texts");

class PostBodyError extends Error {
  constructor(message) {
    super(message);
    this.name = "PostBodyError";
  }
}

const chains = new WeakMap();

const serializePerOrder = (strapi, orderId, work) => {
  let byOrder = chains.get(strapi);
  if (!byOrder) chains.set(strapi, (byOrder = new Map()));
  const key = String(orderId);
  const run = (byOrder.get(key) ?? Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  byOrder.set(key, tail);
  tail.then(() => {
    if (byOrder.get(key) === tail) byOrder.delete(key);
  });
  return run;
};

const isNotModified = (error) => /message is not modified/i.test(String(error?.message ?? ""));

const withHeader = (post, text, header) => (post.part === 1 ? replaceHeader(text, header) : text);

const partAt = (posts, index) => posts[index]?.part ?? posts.at(-1).part + index - posts.length + 1;

const planTexts = async (strapi, { posts, display, reference }, header, order) => {
  const view = await loadOrderView(strapi, order.id);
  const bases = posts.map((post) => post.baseText ?? post.text ?? "");
  if (reference === null ||
      (reference && view?.changed && !(await displayMatchesOrder(strapi, reference, order, { view })))) {
    return { failure: "the displayed positions do not line up with the order items" };
  }
  let overflow = false;
  const patched = view ? patchPostTexts(bases, view, {
    display,
    continuation: (index) => continuationTitle(order.id, partAt(posts, index)),
    fits: (text, index, reserve = 0) => {
      const length = posts[index] ? withHeader(posts[index], text, header).length : text.length;
      if (length + reserve <= TEXT_MAX) return true;
      overflow = true;
      return false;
    },
  }) : bases;
  const targets = patched?.map((text, index) => posts[index] ? withHeader(posts[index], text, header) : text);
  if ((!patched && overflow) || targets?.some((text) => text.length > TEXT_MAX)) {
    return { failure: `a post text would be too long (over ${TEXT_MAX} characters)` };
  }
  if (!patched) return { failure: "the post texts do not line up with the order items" };
  return { bases, patched, targets };
};

const sendContinuation = async (strapi, client, channelId, orderId, part, text) => {
  // A timeout can mean Telegram accepted the message. Its automatic forward can finish the claim.
  const claimedAt = await claimContinuation(strapi, orderId, part, text);
  if (!claimedAt) {
    throw new PostBodyError(`Order ${orderId} continuation ${part} already has a delivery claim`);
  }
  let sent;
  try {
    sent = await client.call("sendMessage", {
      chat_id: channelId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  } catch (error) {
    if (error instanceof TelegramError && error.status >= 400 && error.status < 500) {
      await releaseContinuation(strapi, orderId, part, claimedAt);
    }
    throw error;
  }
  const messageId = sent?.message_id;
  if (!Number.isSafeInteger(messageId) || messageId < 1 ||
    !(await finishContinuation(strapi, orderId, part, messageId, { claimedAt }))) {
    throw new PostBodyError(`Order ${orderId} continuation ${part} could not be recorded`);
  }
};

const refreshNow = async (strapi, orderId) => {
  const client = orderTelegramClient(strapi);
  const { channelId } = readOrderTelegramConfig(strapi);
  if (!client || channelId === null) return "off";
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId },
    select: ["id", "order", "originalItems", "orderStatus", "statusChangedBy", "statusChangedAt", "cancelReason", "paid", "refund", "refundAmount"],
  });
  if (!order) return "no-post";
  if (!Object.hasOwn(EMOJI_BY_STATUS, order.orderStatus ?? "")) return "unchanged";
  const posted = await readPostedOrder(strapi, order.id);
  const { posts } = posted;
  if (posts.length === 0) return "no-post";
  const header = formatHeader({
    status: order.orderStatus,
    by: order.statusChangedBy,
    at: order.statusChangedAt ? new Date(order.statusChangedAt) : null,
    reason: order.cancelReason,
    payment: order,
  });
  const plan = await planTexts(strapi, posted, header, order);
  const targets = plan.targets ?? posts.map((post) => withHeader(post, post.text ?? "", header));

  let updated = false;
  for (const [offset, text] of targets.slice(posts.length).entries()) {
    await sendContinuation(strapi, client, channelId, order.id, partAt(posts, posts.length + offset), text);
    updated = true;
  }
  for (const [index, post] of posts.entries()) {
    const text = targets[index];
    if (text === (post.text ?? "")) continue;
    try {
      await client.call("editMessageText", {
        chat_id: channelId,
        message_id: post.channelMessageId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (!isNotModified(error)) throw error;
    }
    const data = { text };
    if (post.part === 1) data.header = header;
    if (plan.targets && post.baseText === null && plan.patched[index] !== plan.bases[index]) {
      data.baseText = plan.bases[index];
    }
    await strapi.db.query(ORDER_POST_UID).update({ where: { id: post.id }, data });
    updated = true;
  }
  if (plan.failure) throw new PostBodyError(`Order ${order.id} post bodies were not refreshed: ${plan.failure}`);
  return updated ? "updated" : "unchanged";
};

const refreshOrderHeader = (strapi, orderId) => serializePerOrder(strapi, orderId, () => refreshNow(strapi, orderId));

const queueHeaderRefresh = (strapi, orderId) => {
  const failed = (error) => {
    const message = scrub(error?.message ?? error, readOrderTelegramConfig(strapi).botToken);
    if (error instanceof PostBodyError) strapi.log.error(message);
    else strapi.log.error(`Order ${orderId} header was not refreshed in Telegram: ${message}`);
  };
  const run = () => refreshOrderHeader(strapi, orderId).catch(failed);
  try {
    if (!orderTelegramClient(strapi)) return;
    strapi.db.transaction(({ onCommit }) => onCommit(run)).catch(failed);
  } catch (error) {
    failed(error);
  }
};

module.exports = { PostBodyError, queueHeaderRefresh, refreshOrderHeader };
