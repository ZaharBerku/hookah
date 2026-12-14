"use strict";

const { randomBytes } = require("node:crypto");
const { ORDER_UID } = require("../api/order/utils/order-stock");
const { ORDER_POST_UID } = require("./content-types");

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

const registerOrderPosts = async (strapi, orderId, posts) => {
  if (posts.length === 0) return 0;
  const t = getPostTables(strapi);
  const now = new Date();
  return strapi.db.connection.transaction(async (trx) => {
    let registered = 0;
    for (const [index, post] of posts.entries()) {
      const part = index + 1;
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
};

const recordThread = async (strapi, { channelMessageId, threadMessageId }) => {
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

const firstPostOf = async (strapi, orderId) => {
  const post = await strapi.db.query(ORDER_POST_UID).findOne({
    where: { order: { id: orderId } },
    orderBy: [{ part: "asc" }, { channelMessageId: "asc" }],
  });
  if (!post) return null;
  return {
    id: post.id,
    channelMessageId: Number(post.channelMessageId),
    text: post.text,
    header: post.header,
  };
};

const postsOf = async (strapi, orderId) => {
  const rows = await strapi.db.query(ORDER_POST_UID).findMany({
    where: { order: { id: orderId }, part: { $notNull: true } },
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

module.exports = {
  findPostByThread,
  firstPostOf,
  postsOf,
  recordThread,
  registerOrderPosts,
};
