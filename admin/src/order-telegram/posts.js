"use strict";

const { randomBytes } = require("node:crypto");
const { ORDER_UID, parseOrderItems } = require("../api/order/utils/order-stock");
const { ORDER_POST_UID } = require("./content-types");
const { queueActiveRefresh } = require("./active-scheduler");
const { queueOrderPin } = require("./pins");
const { postMatchesItems } = require("./post-body");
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
    const post = await t.posts(trx).whereIn("id", linked)
      .where(t.columns.part, part).orderBy("id").first();
    return work(trx, t, post);
  });
};

const claimContinuation = (strapi, orderId, part, text) =>
  withContinuation(strapi, orderId, part, async (trx, t, post) => {
    const now = new Date();
    if (post) {
      if (post[t.columns.channelMessageId] !== null || post[t.columns.baseText] !== "") return null;
      const lastAttempt = new Date(post[t.columns.updatedAt] ?? post[t.columns.createdAt]);
      if (now - lastAttempt < CONTINUATION_CLAIM_MS) return null;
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
    if (!post || post[t.columns.baseText] !== "") return null;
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
    if (post?.[t.columns.channelMessageId] !== null || post[t.columns.baseText] !== "") return;
    if (new Date(post[t.columns.updatedAt]).getTime() !== claimedAt.getTime()) return;
    await t.links(trx).where(t.link.post, post.id).delete();
    await t.posts(trx).where("id", post.id).delete();
  });

const registerOrderPosts = async (strapi, orderId, posts, { firstPart = 1 } = {}) => {
  if (posts.length === 0) return 0;
  const t = getPostTables(strapi);
  const now = new Date();
  const count = await strapi.db.connection.transaction(async (trx) => {
    let registered = 0;
    for (const [index, post] of posts.entries()) {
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
      const { id } = await t
        .posts(trx)
        .where(t.columns.channelMessageId, post.messageId)
        .forUpdate()
        .first("id");
      const linkedElsewhere = await t
        .links(trx)
        .where(t.link.post, id)
        .whereNot(t.link.order, orderId)
        .first(t.link.post);
      if (linkedElsewhere) continue;
      await t
        .posts(trx)
        .where("id", id)
        .update({
          [t.columns.part]: part,
          [t.columns.text]: post.text,
          [t.columns.header]: part === 1 ? firstLine(post.text) : null,
          ...(post.baseText !== undefined && { [t.columns.baseText]: post.baseText }),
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

const findPostByThread = async (strapi, threadMessageId) => {
  const post = await strapi.db.query(ORDER_POST_UID).findOne({
    where: { threadMessageId },
    populate: { order: { select: ["id"] } },
  });
  if (!post) return null;
  return {
    id: post.id,
    orderId: post.order ? Number(post.order.id) : null,
    part: post.part ?? null,
  };
};

const postsOf = async (strapi, orderId) => {
  const rows = await strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: orderId }, part: { $notNull: true }, channelMessageId: { $notNull: true } },
    orderBy: [{ part: "asc" }, { channelMessageId: "asc" }],
  });
  const earliest = new Map();
  for (const row of rows) {
    if (!earliest.has(row.part)) earliest.set(row.part, row);
  }
  return [...earliest.values()].map((post) => ({
    id: post.id,
    part: post.part,
    channelMessageId: Number(post.channelMessageId),
    text: post.text,
    baseText: post.baseText ?? null,
    header: post.header,
  }));
};

// Before the first item change the post is the only record of which line each position number means.
const linesMatchPost = async (strapi, order) => {
  if (order.orderStatus === STATUS.cancelled || parseOrderItems(order.originalItems) != null) return true;
  const items = parseOrderItems(order.order);
  const posts = await postsOf(strapi, order.id);
  return postMatchesItems(
    posts.map((post) => post.baseText ?? post.text ?? ""),
    Array.isArray(items) ? items : [],
  );
};

module.exports = {
  claimContinuation,
  findPostByThread,
  finishContinuation,
  linesMatchPost,
  postsOf,
  recordThread,
  registerOrderPosts,
  releaseContinuation,
};
