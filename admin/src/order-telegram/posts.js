"use strict";

const { randomBytes } = require("node:crypto");
const { ORDER_UID, parseOrderItems } = require("../api/order/utils/order-stock");
const { isProductIdRepair, loadOrderView } = require("../api/order/utils/order-item-changes");
const { ORDER_POST_UID } = require("./content-types");
const { queueActiveRefresh } = require("./active-scheduler");
const { queueOrderPin } = require("./pins");
const { postMatchesItems } = require("./post-body");
const { matchesDisplay, sameItem, samePricing } = require("./post-display");
const { findPostByThread, postsOf, readOrderDisplay, readPostedOrder } = require("./post-reads");
const { FORWARDED_CONTINUATION, STATUS } = require("./texts");

const CONTINUATION_CLAIM_MS = 2 * 60 * 1000;

const getPostTables = (strapi) => {
  const meta = strapi.db.metadata.get(ORDER_POST_UID);
  const orderMeta = strapi.db.metadata.get(ORDER_UID);
  const link = meta.attributes.order.joinTable;
  const schema = strapi.db.getSchemaName?.();
  const open = (db, name) => (schema ? db(name).withSchema(schema) : db(name));
  return {
    columns: Object.fromEntries(
      [
        "channelMessageId",
        "threadMessageId",
        "part",
        "text",
        "baseText",
        "snapshotVersion",
        "snapshot",
        "header",
        "createdAt",
        "updatedAt",
        "publishedAt",
      ].map((attribute) => [attribute, meta.attributes[attribute].columnName])
    ),
    documentId: meta.attributes.documentId.columnName,
    link: {
      post: link.joinColumn.name,
      order: link.inverseJoinColumn.name,
      position: link.inverseOrderColumnName,
    },
    postedAt: orderMeta.attributes.postedAt.columnName,
    posts: (db) => open(db, meta.tableName),
    links: (db) => open(db, link.name),
    orders: (db) => open(db, orderMeta.tableName),
  };
};

const firstLine = (text) => text.split("\n", 1)[0];

const withContinuation = (strapi, orderId, part, work) => {
  const t = getPostTables(strapi);
  return strapi.db.connection.transaction(async (trx) => {
    const order = await t.orders(trx).where("id", orderId).forUpdate().first("id");
    if (!order) return null;
    const linked = t.links(trx).where(t.link.order, orderId).select(t.link.post);
    // A longer repost can have an original part with the same number as this continuation.
    const post = await t.posts(trx).whereIn("id", linked)
      .where(t.columns.part, part).where(t.columns.baseText, "").orderBy("id").first();
    return work(trx, t, post);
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
  withContinuation(strapi, orderId, part, async (trx, t, post) => {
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
    return { recovered: pending };
  });

const releaseContinuation = (strapi, orderId, part, claimedAt) =>
  withContinuation(strapi, orderId, part, async (trx, t, post) => {
    if (post?.[t.columns.channelMessageId] !== null) return;
    if (new Date(post[t.columns.updatedAt]).getTime() !== claimedAt.getTime()) return;
    await t.links(trx).where(t.link.post, post.id).delete();
    await t.posts(trx).where("id", post.id).delete();
  });

const registerOrderPosts = async (strapi, orderId, posts, { firstPart = 1 } = {}) => {
  if (posts.length === 0) return 0;
  const display = readOrderDisplay(posts, firstPart);
  if (display === null) throw new TypeError("Invalid post snapshot");
  const sent = display ? posts.map(({ messageId, text, snapshot }) => ({
    messageId, text, snapshot: JSON.stringify(snapshot), version: snapshot.version,
  })) : posts;
  const t = getPostTables(strapi);
  const now = new Date();
  const count = await strapi.db.connection.transaction(async (trx) => {
    let registered = 0;
    for (const [index, post] of sent.entries()) {
      const part = firstPart + index;
      await t
        .posts(trx)
        .insert({
          [t.documentId]: randomBytes(12).toString("hex"),
          [t.columns.channelMessageId]: post.messageId,
          [t.columns.createdAt]: now,
          [t.columns.updatedAt]: now,
          [t.columns.publishedAt]: now,
        })
        .onConflict(t.columns.channelMessageId)
        .ignore();
      const existing = await t
        .posts(trx)
        .where(t.columns.channelMessageId, post.messageId)
        .forUpdate()
        .first("id", t.columns.part, t.columns.snapshotVersion);
      const { id } = existing;
      const linkedElsewhere = await t
        .links(trx)
        .where(t.link.post, id)
        .whereNot(t.link.order, orderId)
        .first(t.link.post);
      if (linkedElsewhere) continue;
      if (existing[t.columns.part] != null && (existing[t.columns.snapshotVersion] != null || post.snapshot)) {
        if (existing[t.columns.part] === part) registered += 1;
        continue;
      }
      await t
        .posts(trx)
        .where("id", id)
        .update({
          [t.columns.part]: part,
          [t.columns.text]: post.text,
          [t.columns.header]: part === 1 ? firstLine(post.text) : null,
          ...(post.baseText !== undefined && { [t.columns.baseText]: post.baseText }),
          ...(post.snapshot && {
            [t.columns.snapshotVersion]: post.version,
            [t.columns.snapshot]: post.snapshot,
          }),
          [t.columns.updatedAt]: now,
        });
      await t
        .links(trx)
        .insert({
          [t.link.post]: id,
          [t.link.order]: orderId,
          [t.link.position]: part,
        })
        .onConflict([t.link.post, t.link.order])
        .ignore();
      registered += 1;
    }
    if (registered > 0) {
      await t
        .orders(trx)
        .where("id", orderId)
        .whereNull(t.postedAt)
        .update({ [t.postedAt]: now });
    }
    return registered;
  });
  if (count) {
    queueActiveRefresh(strapi);
    queueOrderPin(strapi, orderId);
  }
  return count;
};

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
  await t
    .posts(strapi.db.connection)
    .insert({
      [t.documentId]: randomBytes(12).toString("hex"),
      [t.columns.channelMessageId]: channelMessageId,
      [t.columns.threadMessageId]: threadMessageId,
      [t.columns.createdAt]: now,
      [t.columns.updatedAt]: now,
      [t.columns.publishedAt]: now,
    })
    .onConflict(t.columns.channelMessageId)
    .merge([t.columns.threadMessageId, t.columns.updatedAt]);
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
  let active = 0;
  for (const [index, source] of original.entries()) {
    const position = view.positions[index];
    const removed = Object.values(position.removed).reduce((sum, count) => sum + count, 0);
    const expected = Number(source.quantity) - removed;
    if (position.quantity !== expected) return false;
    if (!expected) continue;
    const item = current[active++];
    if (item?.position !== index + 1 || Number(item.quantity) !== expected) return false;
    if (sameItem(source, item)) continue;
    if (!samePricing(source, item) || !(await isProductIdRepair(strapi, db, item, source))) return false;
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
  if (order.orderStatus === STATUS.cancelled || parseOrderItems(order.originalItems) != null) return true;
  const items = parseOrderItems(order.order);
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
