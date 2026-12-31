'use strict';

/**
 * order controller
 */

const { portalHandlers } = require('../../../order-portal/storefront-routes');
const { createCoreController } = require('@strapi/strapi').factories;
const { quotePromocode } = require('../utils/order-pricing');
const {
  claimOrderNotification,
  markOrderNotified,
  markOrderPosted,
} = require('../utils/order-notification');
const {
  DELIVERY_VERSION,
  DeliveryConflictError,
  claimDelivery,
  recordPart,
} = require('../../../order-telegram/delivery');
const { MAX_SNAPSHOT_POSTS } = require('../../../order-telegram/post-display');
const { areAllParts, readOrderDisplay } = require('../../../order-telegram/post-reads');
const { PostConflictError } = require('../../../order-telegram/post-registration');

const MAX_POSTS = 10;
const MAX_POST_TEXT_LENGTH = 16384;
const OWNER = /^[A-Za-z0-9_-]{16,64}$/;
const ATTEMPT = /^[a-f0-9]{24}$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPositive = (value) => Number.isSafeInteger(value) && value > 0;
const isPart = (value) => isPositive(value) && value <= MAX_SNAPSHOT_POSTS;

const parsePosts = (posts, orderId) => {
  const valid =
    Array.isArray(posts) &&
    posts.length > 0 &&
    posts.length <= MAX_SNAPSHOT_POSTS &&
    posts.every(
      (post) =>
        post !== null &&
        typeof post === 'object' &&
        isPositive(post.messageId) &&
        typeof post.text === 'string' &&
        post.text.length >= 1 &&
        post.text.length <= MAX_POST_TEXT_LENGTH
    );
  if (!valid) return null;
  const complete = areAllParts(posts.map(({ text }) => text), orderId);
  const parsed = posts.map((post) => ({
    messageId: post.messageId,
    text: post.text,
    ...(Object.hasOwn(post, 'snapshot') && { snapshot: post.snapshot }),
  }));
  const display = readOrderDisplay(parsed);
  if (!complete || display === null || (!display && posts.length > MAX_POSTS)) return null;
  return parsed;
};

// The parts have no message IDs yet, so they are checked with their positions instead.
const parseParts = (parts, orderId) =>
  Array.isArray(parts)
    ? parsePosts(parts.map((part, index) => part && { ...part, messageId: index + 1 }), orderId)
    : null;

const isDecision = (resolve) =>
  resolve === undefined ||
  (resolve !== null &&
    typeof resolve === 'object' &&
    isPart(resolve.part) &&
    typeof resolve.attempt === 'string' &&
    ATTEMPT.test(resolve.attempt) &&
    (resolve.messageId === null || isPositive(resolve.messageId)));

const isDelivery = (delivery) =>
  delivery !== null &&
  typeof delivery === 'object' &&
  delivery.version === DELIVERY_VERSION &&
  typeof delivery.owner === 'string' &&
  OWNER.test(delivery.owner);

const isOutcome = ({ outcome, id, part, messageId }) =>
  outcome === 'not-sent' ||
  (typeof id === 'string' &&
    isPart(part) &&
    (outcome === 'unknown' || (outcome === 'sent' && isPositive(messageId))));

const parseOrderId = (ctx) => {
  const orderId = Number(ctx.params.id);
  return Number.isInteger(orderId) && orderId > 0 ? orderId : null;
};

const orderNotFound = (ctx) => ctx.notFound('Order not found', { code: 'ORDER_NOT_FOUND' });

const orConflict = async (ctx, work) => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof DeliveryConflictError) && !(error instanceof PostConflictError)) throw error;
    return ctx.conflict(error.message, { code: 'DELIVERY_CONFLICT' });
  }
};

module.exports = createCoreController('api::order.order', ({ strapi }) => ({
  ...portalHandlers(strapi),
  async promoQuote(ctx) {
    ctx.set('Cache-Control', 'no-store');
    return quotePromocode(strapi, ctx.request.body);
  },
  async markNotified(ctx) {
    const orderId = parseOrderId(ctx);
    if (orderId === null) return ctx.badRequest('Order id is invalid');
    const { body } = ctx.request;
    if (body === undefined || (isObject(body) && Object.keys(body).length === 0)) {
      const { found, marked } = await markOrderNotified(strapi, orderId);
      return found ? { data: { id: orderId, marked } } : orderNotFound(ctx);
    }
    const isBatch = isObject(body) && Object.keys(body).every((key) => key === 'posts');
    const posts = isBatch ? parsePosts(body.posts, orderId) : null;
    if (!posts) {
      const known = await strapi.db.query('api::order.order').count({ where: { id: orderId } });
      return known ? ctx.badRequest('Posts are invalid') : orderNotFound(ctx);
    }
    return orConflict(ctx, async () => {
      const { found, marked, count } = await markOrderPosted(strapi, orderId, posts);
      return found ? { data: { id: orderId, marked, posts: count } } : orderNotFound(ctx);
    });
  },
  async claimNotification(ctx) {
    const orderId = parseOrderId(ctx);
    if (orderId === null) return ctx.badRequest('Order id is invalid');
    const { delivery } = ctx.request.body ?? {};
    if (delivery === undefined) {
      const { found, claimed, notified } = await claimOrderNotification(strapi, orderId);
      return found ? { data: { id: orderId, claimed, notified } } : orderNotFound(ctx);
    }
    const isReceipt = isObject(delivery) && delivery.outcome !== undefined;
    if (!isDelivery(delivery) || !(isReceipt ? isOutcome(delivery) : isDecision(delivery.resolve))) {
      return ctx.badRequest('Delivery is invalid');
    }
    if (isReceipt) {
      return orConflict(ctx, async () => {
        const step = await recordPart(strapi, orderId, { ...delivery, more: delivery.more === true });
        return step ? { data: { id: orderId, delivery: step } } : orderNotFound(ctx);
      });
    }
    const parts = delivery.parts === undefined ? null : parseParts(delivery.parts, orderId);
    const repost = delivery.repost === true;
    return orConflict(ctx, async () => {
      const claim = await claimDelivery(strapi, orderId, {
        owner: delivery.owner,
        parts,
        repost,
        resolve: delivery.resolve,
      });
      if (!claim) return orderNotFound(ctx);
      const settled = repost ? claim.posted : claim.notified;
      if (delivery.parts !== undefined && !parts && claim.delivery.state === 'none' && !settled) {
        return ctx.badRequest('Parts are invalid', { code: 'PARTS_INVALID' });
      }
      return { data: { id: orderId, claimed: claim.delivery.state === 'next', ...claim } };
    });
  },
}));
