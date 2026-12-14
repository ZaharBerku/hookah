"use strict";

const { randomBytes } = require("node:crypto");
const { ORDER_POST_UID } = require("./content-types");

const ORDER_UID = "api::order.order";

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
  await strapi.db.connection.transaction(async (trx) => {
    for (const [index, post] of posts.entries()) {
      const part = index + 1;
      const [{ id }] = await t
        .posts(trx)
        .insert({
          [t.documentId]: randomBytes(12).toString("hex"),
          [t.columns.channelMessageId]: post.messageId,
          [t.columns.part]: part,
          [t.columns.text]: post.text,
          [t.columns.header]: part === 1 ? firstLine(post.text) : null,
          [t.columns.createdAt]: now,
          [t.columns.updatedAt]: now,
          [t.columns.publishedAt]: now,
        })
        .onConflict(t.columns.channelMessageId)
        .merge([
          t.columns.part,
          t.columns.text,
          t.columns.header,
          t.columns.updatedAt,
        ])
        .returning("id");
      await t
        .links(trx)
        .insert({
          [t.link.post]: id,
          [t.link.order]: orderId,
          [t.link.position]: part,
        })
        .onConflict([t.link.post, t.link.order])
        .ignore();
    }
    await t
      .orders(trx)
      .where("id", orderId)
      .whereNull(t.postedAt)
      .update({ [t.postedAt]: now });
  });
  return posts.length;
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

module.exports = {
  findPostByThread,
  firstPostOf,
  recordThread,
  registerOrderPosts,
};
