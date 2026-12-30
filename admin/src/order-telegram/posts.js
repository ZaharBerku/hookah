"use strict";

const { randomBytes } = require("node:crypto");
const { withTransaction } = require("../database/transaction");
const { ORDER_REFRESH_UID } = require("./content-types");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { lineAmountsKop } = require("../api/order/utils/order-amounts");
const { parseOrderItems } = require("../api/order/utils/order-stock");
const { isProductIdRepair, loadOrderView } = require("../api/order/utils/order-item-changes");
const { postMatchesItems } = require("./post-body");
const { matchesDisplay, sameIdentifiers, samePricing } = require("./post-display");
const { findPostByThread, hasPricing, postsOf, readOrderDisplay, readPostedOrder } = require("./post-reads");
const { registerOrderPosts } = require("./post-registration");
const { getPostTables, inPostChannel } = require("./post-tables");
const { FORWARDED_CONTINUATION, STATUS } = require("./texts");

const CONTINUATION_CLAIM_MS = 2 * 60 * 1000;

const firstLine = (text) => text.split("\n", 1)[0];

const withContinuation = (strapi, orderId, part, work) => {
  const t = getPostTables(strapi);
  return withTransaction(strapi, async (trx, onCommit) => {
    const order = await t.orders(trx).where("id", orderId).forUpdate().first("id");
    if (!order) return null;
    const linked = t.links(trx).where(t.link.order, orderId).select(t.link.post);
    // A longer repost can have an original part with the same number as this continuation.
    const post = await t.posts(trx).whereIn("id", linked)
      .where(t.columns.part, part).where(t.columns.baseText, "").orderBy("id").first();
    if (post?.[t.columns.channelId] != null && Number(post[t.columns.channelId]) !== t.channelId) return null;
    return work(trx, t, post, onCommit);
  });
};

const claimContinuation = (strapi, orderId, part, text, { retryMissing } = {}) =>
  withContinuation(strapi, orderId, part, async (trx, t, post) => {
    const now = new Date();
    if (post) {
      if (retryMissing?.id !== post.id || post[t.columns.channelMessageId] !== null) return null;
      const lastAttempt = new Date(post[t.columns.updatedAt] ?? post[t.columns.createdAt]);
      if (now - lastAttempt < CONTINUATION_CLAIM_MS || new Date(retryMissing.claimedAt).getTime() !== lastAttempt.getTime()) {
        return null;
      }
      await t.posts(trx).where("id", post.id).update({
        [t.columns.text]: text,
        [t.columns.updatedAt]: now,
      });
      return now;
    }
    const [{ id }] = await t.posts(trx).insert({
      [t.documentId]: randomBytes(12).toString("hex"),
      [t.columns.channelId]: t.channelId,
      [t.columns.part]: part,
      [t.columns.text]: text,
      [t.columns.baseText]: "",
      [t.columns.createdAt]: now,
      [t.columns.updatedAt]: now,
      [t.columns.publishedAt]: now,
    }).returning("id");
    await t.links(trx).insert({
      [t.link.post]: id,
      [t.link.order]: orderId,
      [t.link.position]: part,
    });
    return now;
  });

const finishContinuation = (strapi, orderId, part, channelMessageId, { claimedAt, threadMessageId } = {}) =>
  withContinuation(strapi, orderId, part, async (trx, t, post, onCommit) => {
    if (!post) return null;
    const currentMessageId = post[t.columns.channelMessageId];
    if (currentMessageId !== null && Number(currentMessageId) !== channelMessageId) return null;
    const pending = currentMessageId === null;
    const updatedAt = new Date(post[t.columns.updatedAt]).getTime();
    if (pending && claimedAt && updatedAt !== claimedAt.getTime()) return null;
    // A forward after a retry can carry the earlier text. Refresh it from the order.
    const retriedForward = pending && threadMessageId !== undefined &&
      updatedAt !== new Date(post[t.columns.createdAt]).getTime();
    await t.posts(trx).where("id", post.id).update({
      [t.columns.channelMessageId]: channelMessageId,
      ...(threadMessageId !== undefined && { [t.columns.threadMessageId]: threadMessageId }),
      ...(retriedForward && { [t.columns.text]: null }),
      [t.columns.updatedAt]: new Date(),
    });
    if (pending && threadMessageId !== undefined) {
      await strapi.service(ORDER_REFRESH_UID).schedule({ trx, onCommit }, orderId, { registered: true });
    }
    return { recovered: pending };
  });

const releaseContinuation = (strapi, orderId, part, claimedAt) =>
  withContinuation(strapi, orderId, part, async (trx, t, post) => {
    if (post?.[t.columns.channelMessageId] !== null) return;
    if (new Date(post[t.columns.updatedAt]).getTime() !== claimedAt.getTime()) return;
    await t.links(trx).where(t.link.post, post.id).delete();
    await t.posts(trx).where("id", post.id).delete();
  });

const recordThread = async (strapi, { channelMessageId, threadMessageId, text }) => {
  const continuation = typeof text === "string" && FORWARDED_CONTINUATION.exec(firstLine(text));
  if (continuation) {
    const [, order, part] = continuation;
    const orderId = Number(order);
    if (Number.isSafeInteger(orderId) && Number.isSafeInteger(Number(part))) {
      const finished = await finishContinuation(strapi, orderId, Number(part), channelMessageId, { threadMessageId });
      if (finished) return { orderId, recovered: finished.recovered };
    }
  }
  const t = getPostTables(strapi);
  const now = new Date();
  const upsert = t.posts(strapi.db.connection)
    .insert({
      [t.documentId]: randomBytes(12).toString("hex"),
      [t.columns.channelId]: t.channelId,
      [t.columns.channelMessageId]: channelMessageId,
      [t.columns.threadMessageId]: threadMessageId,
      [t.columns.createdAt]: now,
      [t.columns.updatedAt]: now,
      [t.columns.publishedAt]: now,
    })
    .onConflict(t.columns.channelMessageId)
    .merge([t.columns.channelId, t.columns.threadMessageId, t.columns.updatedAt]);
  const saved = await inPostChannel(upsert, `${t.postName}.${t.columns.channelId}`, t.channelId).returning("id");
  if (!saved.length) return { ignored: true };
};

const displayMatchesOrder = async (strapi, display, order, { view, db = strapi.db.connection } = {}) => {
  const current = parseOrderItems(order.order);
  const original = parseOrderItems(order.originalItems);
  if (!display || !Array.isArray(current)) return false;
  if (order.originalItems == null) {
    return current.length === display.lines.length && matchesDisplay(display, current);
  }
  if (!matchesDisplay(display, original)) return false;
  view ??= await loadOrderView(strapi, order.id, db);
  if (!view?.changed || view.positions.length !== original.length) return false;
  let sale;
  if (original.some((line) => line?.salePricing)) {
    const identity = order.contentRevision && order.documentId ? order : await strapi.db.query("api::order.order")
      .findOne({ where: { id: order.id }, select: ["documentId", "contentRevision"] });
    if (!identity) return false;
    sale = await readPricing(strapi, identity.documentId, identity.contentRevision);
    if (!sale || sale.quote.lines.length !== current.length) return false;
  }
  let active = 0;
  for (const [index, source] of original.entries()) {
    const position = view.positions[index];
    const removed = Object.values(position.removed).reduce((sum, count) => sum + count, 0);
    const expected = Number(source.quantity) - removed;
    if (position.quantity !== expected) return false;
    if (!expected) continue;
    const item = current[active++];
    if (item?.position !== index + 1 || Number(item.quantity) !== expected) return false;
    if (sale) {
      const quoted = sale.quote.lines.find((line) => line.lineId === index + 1);
      const terms = sale.privateTerms.lines[index];
      const prices = sale.quote.minimumLost ? terms?.withoutCode : terms?.withCode;
      const agreed = prices ?? source;
      const expectedPrice = sale.quote.packingState === "final" && active === 1
        ? { ...agreed, salePricing: { ...agreed.salePricing, packingKop: sale.quote.packingKop } } : agreed;
      if (!quoted || quoted.lineId !== item.lineId || quoted.compositeId !== item.compositeId ||
          quoted.quantity !== item.quantity || quoted.unitKop !== item.salePricing?.unitKop ||
          quoted.lineKop !== lineAmountsKop(item).totalKop || !samePricing(expectedPrice, item)) return false;
    } else if (!samePricing(source, item)) return false;
    if (sameIdentifiers(source, item)) {
      if (source.added && source.name !== item.name) return false;
    } else if (!(await isProductIdRepair(strapi, db, item, source))) return false;
  }
  return active === current.length;
};

const linesMatchPost = async (strapi, order) => {
  const { posts, reference } = await readPostedOrder(strapi, order.id);
  if (reference === null) return false;
  if (reference) {
    if (order.originalItems != null && strapi.db.inTransaction()) {
      return strapi.db.transaction(({ trx }) => displayMatchesOrder(strapi, reference, order, { db: trx }));
    }
    return displayMatchesOrder(strapi, reference, order);
  }
  const items = parseOrderItems(order.order);
  const original = parseOrderItems(order.originalItems);
  if (hasPricing(original) || hasPricing(items)) return false;
  if (order.orderStatus === STATUS.cancelled || original != null) return true;
  return postMatchesItems(
    posts.map((post) => post.baseText ?? post.text ?? ""),
    Array.isArray(items) ? items : [],
  );
};

module.exports = {
  claimContinuation,
  displayMatchesOrder,
  findPostByThread,
  finishContinuation,
  linesMatchPost,
  postsOf,
  readOrderDisplay,
  recordThread,
  registerOrderPosts,
  releaseContinuation,
};
