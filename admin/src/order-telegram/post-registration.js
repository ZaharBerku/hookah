"use strict";

const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { queueActiveRefresh } = require("./active-scheduler");
const { queueOrderPin } = require("./pins");
const { readOrderDisplay } = require("./post-reads");
const { getPostTables } = require("./post-tables");

/** The posts cannot be stored without changing a post that is already registered. */
class PostConflictError extends Error {
  constructor(message = "The posts conflict with the registered ones") {
    super(message);
    this.name = "PostConflictError";
  }
}

const newId = () => randomBytes(12).toString("hex");
const firstLine = (text) => text.split("\n", 1)[0];
const parseJson = (value) => (typeof value === "string" ? JSON.parse(value) : value);

// A status change replaces the first line of part 1, an item change keeps the sent text in `baseText`.
const sameText = (part, stored, sent) => {
  const body = (text) => (part === 1 ? text.slice(firstLine(text).length) : text);
  return typeof stored === "string" && body(stored) === body(sent);
};

/**
 * Stores the sent parts of one order in the caller's transaction and reads them back. A post that is already
 * registered is never rewritten: it has to be the same part of the same order with the same sent text.
 */
const registerInTransaction = async (trx, t, orderId, posts, { firstPart = 1, deliveryId = null, now = new Date() } = {}) => {
  const c = t.columns;
  const messageIds = posts.map((post) => post.messageId);
  const known = await t.posts(trx).whereIn(c.channelMessageId, messageIds).whereNotNull(c.part).select(c.deliveryId);
  const structured = posts.some((post) => post.snapshot);
  const batch = known.length ? known[0][c.deliveryId] : deliveryId ?? (structured ? newId() : null);
  for (const [index, post] of posts.entries()) {
    const part = firstPart + index;
    await t.posts(trx).insert({
      [t.documentId]: newId(),
      [c.channelMessageId]: post.messageId,
      [c.createdAt]: now,
      [c.updatedAt]: now,
      [c.publishedAt]: now,
    }).onConflict(c.channelMessageId).ignore();
    const added = await t.posts(trx).where(c.channelMessageId, post.messageId).whereNull(c.part).update({
      [c.part]: part,
      [c.text]: post.text,
      [c.header]: part === 1 ? firstLine(post.text) : null,
      [c.deliveryId]: batch,
      ...(post.snapshot && {
        [c.snapshotVersion]: post.snapshot.version,
        [c.snapshot]: JSON.stringify(post.snapshot),
      }),
      [c.updatedAt]: now,
    });
    if (!added) continue;
    const { id } = await t.posts(trx).where(c.channelMessageId, post.messageId).first("id");
    await t.links(trx).insert({
      [t.link.post]: id,
      [t.link.order]: orderId,
      [t.link.position]: part,
    }).onConflict([t.link.post, t.link.order]).ignore();
  }

  const linked = t.links(trx).where(t.link.order, orderId).select(t.link.post);
  const rows = await t.posts(trx).whereIn("id", linked).whereIn(c.channelMessageId, messageIds).orderBy(c.part)
    .select(c.channelMessageId, c.part, c.text, c.baseText, c.snapshot, c.deliveryId);
  const registered = rows.length === posts.length && posts.every((post, index) => {
    const row = rows[index];
    const snapshot = parseJson(row[c.snapshot]);
    return Number(row[c.channelMessageId]) === post.messageId &&
      row[c.part] === firstPart + index &&
      (row[c.deliveryId] ?? null) === (batch ?? null) &&
      (deliveryId === null || batch === deliveryId) &&
      sameText(row[c.part], row[c.baseText] ?? row[c.text], post.text) &&
      (snapshot == null || !post.snapshot || isDeepStrictEqual(snapshot, post.snapshot));
  });
  if (!registered) throw new PostConflictError();
  return rows.length;
};

const announcePosts = (strapi, orderId) => {
  queueActiveRefresh(strapi);
  queueOrderPin(strapi, orderId);
};

/** Registers all the posts or none. Resolves with their number once the database has confirmed the commit. */
const registerOrderPosts = async (strapi, orderId, posts, { firstPart = 1 } = {}) => {
  if (posts.length === 0) return 0;
  if (readOrderDisplay(posts, firstPart) === null) throw new TypeError("Invalid post snapshot");
  const t = getPostTables(strapi);
  const now = new Date();
  const count = await strapi.db.connection.transaction(async (trx) => {
    await t.orders(trx).where("id", orderId).forUpdate().first("id");
    const registered = await registerInTransaction(trx, t, orderId, posts, { firstPart, now });
    await t.orders(trx).where("id", orderId).whereNull(t.order.postedAt).update({ [t.order.postedAt]: now });
    return registered;
  });
  announcePosts(strapi, orderId);
  return count;
};

module.exports = { PostConflictError, announcePosts, newId, parseJson, registerInTransaction, registerOrderPosts };
