"use strict";

const {
  DeliveryConflictError,
  NOTIFY_CLAIM_TTL_MS,
  announceDelivered,
  isLeased,
  isStarted,
  keepDelivery,
  leaseFrom,
  recoverPosted,
  withOrder,
} = require("../../../order-telegram/delivery");
const { registerInTransaction } = require("../../../order-telegram/post-registration");
const { STATUS } = require("../../../order-telegram/texts");

const NOTHING_FOUND = { found: false, marked: false };

/** Marks the order as notified without a post. A delivery that has started stays, so a repost can finish it. */
const markOrderNotified = async (strapi, orderId) => {
  const result = await withOrder(strapi, orderId, async ({ order, save }) => {
    if (order.notifiedAt) return { found: true, marked: false };
    await save({ notifiedAt: new Date(), notifyDelivery: keepDelivery(order.delivery) });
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
  announceDelivered(strapi, orderId);
  return result;
};

const claimOrderNotification = async (strapi, orderId, now = new Date()) => {
  const result = await withOrder(strapi, orderId, async (context) => {
    const { order, save } = context;
    const notified = Boolean(order.notifiedAt);
    const free = !notified && order.reserved === true && order.status === STATUS.processing &&
      !isStarted(order.delivery) && !isLeased(order, now);
    const recovered = free ? await recoverPosted(context, orderId, now) : 0;
    const claimed = free && recovered === 0;
    if (claimed) {
      const kept = keepDelivery(order.delivery);
      await save({ notifyClaimedAt: now, notifyDelivery: kept && { ...kept, leaseUntil: leaseFrom(now) } });
    }
    return { found: true, claimed, notified: notified || recovered > 0, recovered };
  });
  if (!result) return { found: false, claimed: false, notified: false };
  const { recovered, ...claim } = result;
  if (recovered) announceDelivered(strapi, orderId);
  return claim;
};

module.exports = {
  NOTIFY_CLAIM_TTL_MS,
  claimOrderNotification,
  markOrderNotified,
  markOrderPosted,
};
