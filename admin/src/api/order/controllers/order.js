'use strict';

/**
 * order controller
 */

const { createCoreController } = require('@strapi/strapi').factories;
const {
  claimOrderNotification,
  markOrderNotified,
} = require('../utils/order-notification');

const parseOrderId = (ctx) => {
  const orderId = Number(ctx.params.id);
  return Number.isInteger(orderId) && orderId > 0 ? orderId : null;
};

module.exports = createCoreController('api::order.order', ({ strapi }) => ({
  async markNotified(ctx) {
    const orderId = parseOrderId(ctx);
    if (orderId === null) return ctx.badRequest('Order id is invalid');
    const { found, marked } = await markOrderNotified(strapi, orderId);
    if (!found) return ctx.notFound('Order not found');
    return { data: { id: orderId, marked } };
  },
  async claimNotification(ctx) {
    const orderId = parseOrderId(ctx);
    if (orderId === null) return ctx.badRequest('Order id is invalid');
    const { found, claimed, notified } = await claimOrderNotification(
      strapi,
      orderId
    );
    if (!found) {
      return ctx.notFound('Order not found', { code: 'ORDER_NOT_FOUND' });
    }
    return { data: { id: orderId, claimed, notified } };
  },
}));
