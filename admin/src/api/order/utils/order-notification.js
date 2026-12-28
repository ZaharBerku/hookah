"use strict";

const { DeliveryConflictError, NOTIFY_CLAIM_TTL_MS, isLeased, isStarted, withOrder } = require("../../../order-telegram/delivery");
const { queueHeaderRefresh } = require("../../../order-telegram/header");
const { announcePosts, registerInTransaction } = require("../../../order-telegram/post-registration");

const NOTHING_FOUND = { found: false, marked: false };

/** Marks the order as notified without a post. A delivery that has started stays, so a repost can finish it. */
const markOrderNotified = async (strapi, orderId) => {
  const result = await withOrder(strapi, orderId, async ({ order, save }) => {
    if (order.notifiedAt) return { found: true, marked: false };
    await save({ notifiedAt: new Date(), ...(!isStarted(order.delivery) && { notifyDelivery: null }) });
    return { found: true, marked: true };
  });
  return result ?? NOTHING_FOUND;
};

/** Registers the posts a sender without parts delivered itself, then marks the order: both happen or neither does. */
const markOrderPosted = async (strapi, orderId, posts) => {
  const result = await withOrder(strapi, orderId, async ({ trx, t, order, save }) => {
    if (isStarted(order.delivery)) throw new DeliveryConflictError("Another delivery of the order is in progress");
    const now = new Date();
    const count = await registerInTransaction(trx, t, orderId, posts, { now });
    await save({ notifyDelivery: null, notifiedAt: order.notifiedAt ?? now, postedAt: order.postedAt ?? now });
    return { found: true, marked: !order.notifiedAt, count };
  });
  if (!result) return NOTHING_FOUND;
  announcePosts(strapi, orderId);
  queueHeaderRefresh(strapi, orderId);
  return result;
};

const claimOrderNotification = async (strapi, orderId, now = new Date()) => {
  const result = await withOrder(strapi, orderId, async ({ order, save }) => {
    const notified = Boolean(order.notifiedAt);
    const claimed = !notified && order.reserved === true && !isStarted(order.delivery) && !isLeased(order, now);
    if (claimed) await save({ notifyClaimedAt: now, notifyDelivery: null });
    return { found: true, claimed, notified };
  });
  return result ?? { found: false, claimed: false, notified: false };
};

module.exports = {
  NOTIFY_CLAIM_TTL_MS,
  claimOrderNotification,
  markOrderNotified,
  markOrderPosted,
};
