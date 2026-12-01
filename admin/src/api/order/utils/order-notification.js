"use strict";

const ORDER_UID = "api::order.order";
const NOTIFY_CLAIM_TTL_MS = 2 * 60 * 1000;

const markOrderNotified = async (strapi, orderId) => {
  const query = strapi.db.query(ORDER_UID);
  const { count } = await query.updateMany({
    where: { id: orderId, notifiedAt: { $null: true } },
    data: { notifiedAt: new Date() },
  });
  if (count > 0) return { found: true, marked: true };
  const order = await query.findOne({ where: { id: orderId } });
  return { found: Boolean(order), marked: false };
};

const claimOrderNotification = async (strapi, orderId, now = new Date()) => {
  const query = strapi.db.query(ORDER_UID);
  const expired = new Date(now.getTime() - NOTIFY_CLAIM_TTL_MS);
  const { count } = await query.updateMany({
    where: {
      id: orderId,
      notifiedAt: { $null: true },
      stockReserved: true,
      $or: [
        { notifyClaimedAt: { $null: true } },
        { notifyClaimedAt: { $lt: expired } },
      ],
    },
    data: { notifyClaimedAt: now },
  });
  if (count > 0) return { found: true, claimed: true, notified: false };
  const order = await query.findOne({ where: { id: orderId } });
  return {
    found: Boolean(order),
    claimed: false,
    notified: Boolean(order?.notifiedAt),
  };
};

module.exports = {
  NOTIFY_CLAIM_TTL_MS,
  claimOrderNotification,
  markOrderNotified,
};
