"use strict";

const { withOrderAccess } = require("../../../order-portal/types");
const { afterCommit } = require("../../../database/transaction");
const { queueActiveRefresh } = require("../../../order-telegram/active-scheduler");
const { queueOrderPin } = require("../../../order-telegram/pins");
const { recordOrderRefresh, wakeOrderRefresh } = require("../../../order-telegram/header");
const { recoverIncomingOrders } = require("../../../order-telegram/webhook");

module.exports = ({ strapi }) => {
  const record = (trx, orderId) => recordOrderRefresh(strapi, trx, orderId);

  const schedule = async (context, orderId, { registered = false, inReply = false, proposal = false } = {}) => {
    await record(context.trx, orderId);
    if (inReply || typeof context.onCommit !== "function") return;
    afterCommit(context, async () => {
      if (!strapi.server?.httpServer?.listening && !strapi.orderTelegramClient) return;
      if (registered || proposal) queueActiveRefresh(strapi);
      if (!registered) return wakeOrderRefresh(strapi, orderId);
      queueOrderPin(strapi, orderId);
      await Promise.all([
        wakeOrderRefresh(strapi, orderId),
        withOrderAccess(() => recoverIncomingOrders(strapi, orderId)).catch(() =>
          strapi.log.error(`Order ${orderId} comment recovery deferred`)),
      ]);
    });
  };

  return { record, schedule };
};
