'use strict';

/**
 * order controller
 */

const { createCoreController } = require('@strapi/strapi').factories;
const {
  claimOrderNotification,
  markOrderNotified,
} = require('../utils/order-notification');
const { queueHeaderRefresh } = require('../../../order-telegram/header');
const { readOrderDisplay, registerOrderPosts } = require('../../../order-telegram/posts');
const { MAX_SNAPSHOT_POSTS } = require('../../../order-telegram/post-display');

const MAX_POSTS = 10;
const MAX_POST_TEXT_LENGTH = 16384;

const parsePosts = (body) => {
  const posts = body?.posts;
  if (posts === undefined) return { posts: undefined };
  const valid =
    Array.isArray(posts) &&
    posts.length <= MAX_SNAPSHOT_POSTS &&
    posts.every(
      (post) =>
        post !== null &&
        typeof post === 'object' &&
        Number.isSafeInteger(post.messageId) &&
        post.messageId > 0 &&
        typeof post.text === 'string' &&
        post.text.length >= 1 &&
        post.text.length <= MAX_POST_TEXT_LENGTH
    );
  if (!valid) return { invalid: true };
  const parsed = posts.map((post) => ({
    messageId: post.messageId,
    text: post.text,
    ...(Object.hasOwn(post, 'snapshot') && { snapshot: post.snapshot }),
  }));
  const display = readOrderDisplay(parsed);
  if (display === null || (!display && posts.length > MAX_POSTS)) return { invalid: true };
  return { posts: parsed };
};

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
    const { posts, invalid } = parsePosts(ctx.request.body);
    if (invalid) return ctx.badRequest('Posts are invalid');
    if (posts === undefined) return { data: { id: orderId, marked } };
    const count = await registerOrderPosts(strapi, orderId, posts);
    if (count > 0) queueHeaderRefresh(strapi, orderId);
    return { data: { id: orderId, marked, posts: count } };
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
