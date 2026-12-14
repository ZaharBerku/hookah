"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { scrub } = require("../supplier-watch/telegram");
const { ORDER_POST_UID } = require("./content-types");
const { firstPostOf } = require("./posts");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { formatHeader, replaceHeader } = require("./status");
const { EMOJI_BY_STATUS } = require("./texts");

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

const refreshNow = async (strapi, orderId) => {
  const client = orderTelegramClient(strapi);
  const { channelId } = readOrderTelegramConfig(strapi);
  if (!client || channelId === null) return "off";
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId },
    select: ["id", "orderStatus", "statusChangedBy", "statusChangedAt"],
  });
  if (!order) return "no-post";
  if (!Object.hasOwn(EMOJI_BY_STATUS, order.orderStatus ?? "")) return "unchanged";
  const post = await firstPostOf(strapi, order.id);
  if (!post) return "no-post";
  const header = formatHeader({
    status: order.orderStatus,
    by: order.statusChangedBy,
    at: order.statusChangedAt ? new Date(order.statusChangedAt) : null,
  });
  if (header === post.header) return "unchanged";
  const text = replaceHeader(post.text ?? "", header);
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
  await strapi.db.query(ORDER_POST_UID).update({ where: { id: post.id }, data: { header, text } });
  return "updated";
};

const refreshOrderHeader = (strapi, orderId) => serializePerOrder(strapi, orderId, () => refreshNow(strapi, orderId));

const queueHeaderRefresh = (strapi, orderId) => {
  const failed = (error) => {
    const message = scrub(error?.message ?? error, readOrderTelegramConfig(strapi).botToken);
    strapi.log.error(`Order ${orderId} header was not refreshed in Telegram: ${message}`);
  };
  const run = () => refreshOrderHeader(strapi, orderId).catch(failed);
  try {
    if (!orderTelegramClient(strapi)) return;
    strapi.db.transaction(({ onCommit }) => onCommit(run)).catch(failed);
  } catch (error) {
    failed(error);
  }
};

module.exports = { queueHeaderRefresh, refreshOrderHeader };
