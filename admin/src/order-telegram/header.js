"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { loadOrderView } = require("../api/order/utils/order-item-changes");
const { scrub } = require("../supplier-watch/telegram");
const { ORDER_POST_UID } = require("./content-types");
const { patchPostTexts } = require("./post-body");
const { postsOf, registerOrderPosts } = require("./posts");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { HEADER_MAX, formatHeader, replaceHeader } = require("./status");
const { EMOJI_BY_STATUS, TEXT_MAX } = require("./texts");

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

const planTexts = (posts, view, header, orderId) => {
  const bases = posts.map((post) => post.baseText ?? post.text ?? "");
  const patched = view ? patchPostTexts(bases, view, {
    continuation: `🛒 <b>Замовлення № ${orderId}</b>`,
    fits: (length, index) => {
      const reserve = posts[index]?.part === 1 ? Math.max(0, HEADER_MAX - bases[index].split("\n", 1)[0].length) : 0;
      return length + reserve <= TEXT_MAX;
    },
  }) : bases;
  if (!patched) return { failure: "the post texts do not line up with the order items" };
  const targets = patched.map((text, index) => posts[index] ? withHeader(posts[index], text, header) : text);
  if (targets.some((text) => text.length > TEXT_MAX)) {
    return { failure: `a post text would be too long (over ${TEXT_MAX} characters)` };
  }
  return { bases, patched, targets };
};

const refreshNow = async (strapi, orderId) => {
  const client = orderTelegramClient(strapi);
  const { channelId } = readOrderTelegramConfig(strapi);
  if (!client || channelId === null) return "off";
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId },
    select: ["id", "orderStatus", "statusChangedBy", "statusChangedAt", "cancelReason"],
  });
  if (!order) return "no-post";
  if (!Object.hasOwn(EMOJI_BY_STATUS, order.orderStatus ?? "")) return "unchanged";
  const posts = await postsOf(strapi, order.id);
  if (posts.length === 0) return "no-post";
  const header = formatHeader({
    status: order.orderStatus,
    by: order.statusChangedBy,
    at: order.statusChangedAt ? new Date(order.statusChangedAt) : null,
    reason: order.cancelReason,
  });
  const plan = planTexts(posts, await loadOrderView(strapi, order.id), header, order.id);
  const targets = plan.targets ?? posts.map((post) => withHeader(post, post.text ?? "", header));

  let updated = false;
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
  let part = posts.at(-1).part;
  for (const text of targets.slice(posts.length)) {
    const sent = await client.call("sendMessage", {
      chat_id: channelId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    const messageId = sent?.message_id;
    if (!Number.isSafeInteger(messageId) || messageId < 1) {
      throw new PostBodyError(`Telegram did not return a message ID for order ${order.id}`);
    }
    part += 1;
    await registerOrderPosts(strapi, order.id, [{ messageId, text, baseText: "" }], { firstPart: part });
    updated = true;
  }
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
