"use strict";

const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { queueActiveRefresh } = require("./active-scheduler");
const { queueOrderPin } = require("./pins");
const { readOrderDisplay } = require("./post-reads");
const { getPostTables, parseJson } = require("./post-tables");

/** The posts cannot be stored without changing a post that is already registered. */
class PostConflictError extends Error {
  constructor(message = "The posts conflict with the registered ones") {
    super(message);
    this.name = "PostConflictError";
  }
}

const newId = () => randomBytes(12).toString("hex");
const firstLine = (text) => text.split("\n", 1)[0];

// A status change replaces the first line of part 1, an item change keeps the sent text in `baseText`.
const sameText = (part, stored, sent) => {
  const body = (text) => (part === 1 ? text.slice(firstLine(text).length) : text);
  return typeof stored === "string" && body(stored) === body(sent);
};

/**
 * Takes a channel message for a delivery in the caller's transaction, with the post itself in `data` once it is
 * complete. Until then the row has no order and no part, so the discussion of the message accepts no commands.
 */
const takeMessage = async (trx, t, messageId, deliveryId, { data = {}, now = new Date() } = {}) => {
  const c = t.columns;
  await t.posts(trx).insert({
    [t.documentId]: newId(),
    [c.channelMessageId]: messageId,
    [c.createdAt]: now,
    [c.updatedAt]: now,
    [c.publishedAt]: now,
  }).onConflict(c.channelMessageId).ignore();
  const taken = await t.posts(trx).where(c.channelMessageId, messageId).whereNull(c.part)
    .where((free) => free.whereNull(c.deliveryId).orWhere(c.deliveryId, deliveryId))
    .update({ ...data, [c.deliveryId]: deliveryId, [c.updatedAt]: now });
  if (!taken) throw new PostConflictError(`Message ${messageId} belongs to another delivery`);
};

/** The rows a registered copy consists of. Copies of older senders are told apart only while there is one of them. */
const storedCopy = async (trx, t, orderId, posts, { batch, firstPart, added }) => {
  const c = t.columns;
  const messageIds = posts.map(({ messageId }) => messageId);
  const linked = t.links(trx).where(t.link.order, orderId).select(t.link.post);
  const rows = await t.posts(trx).whereIn("id", linked).where(c.deliveryId, batch).whereNotNull(c.part)
    .orderBy([c.part, c.channelMessageId])
    .select(c.channelMessageId, c.part, c.text, c.baseText, c.snapshot, c.snapshotVersion);
  if (batch) {
    const [{ count }] = await t.posts(trx).where(c.deliveryId, batch).count({ count: "id" });
    return Number(count) === rows.length ? rows : [];
  }
  const originals = rows.filter((row) => row[c.baseText] !== "" && row[c.part] >= firstPart);
  const single = new Set(originals.map((row) => row[c.part])).size === originals.length;
  return single && !added ? originals : rows.filter((row) => messageIds.includes(Number(row[c.channelMessageId])));
};

/**
 * Stores the sent parts of one order in the caller's transaction and reads them back. The messages have to be all new
 * or exactly the copy that is already registered, which is compared with them and never rewritten.
 */
const registerInTransaction = async (trx, t, orderId, posts, { firstPart = 1, deliveryId = null, now = new Date() } = {}) => {
  const c = t.columns;
  const known = await t.posts(trx).whereIn(c.channelMessageId, posts.map(({ messageId }) => messageId))
    .whereNotNull(c.part).select(c.deliveryId);
  if (known.length > 0 && known.length !== posts.length) throw new PostConflictError();
  const added = known.length === 0;
  const structured = posts.some((post) => post.snapshot);
  const batch = added ? deliveryId ?? (structured ? newId() : null) : known[0][c.deliveryId];
  for (const [index, post] of (added ? posts : []).entries()) {
    const part = firstPart + index;
    await takeMessage(trx, t, post.messageId, batch, {
      now,
      data: {
        [c.part]: part,
        [c.text]: post.text,
        [c.header]: part === 1 ? firstLine(post.text) : null,
        ...(post.snapshot && {
          [c.snapshotVersion]: post.snapshot.version,
          [c.snapshot]: JSON.stringify(post.snapshot),
        }),
      },
    });
    const { id } = await t.posts(trx).where(c.channelMessageId, post.messageId).first("id");
    await t.links(trx).insert({
      [t.link.post]: id,
      [t.link.order]: orderId,
      [t.link.position]: part,
    }).onConflict([t.link.post, t.link.order]).ignore();
  }

  const rows = await storedCopy(trx, t, orderId, posts, { batch, firstPart, added });
  const registered = rows.length === posts.length && (deliveryId === null || batch === deliveryId) &&
    posts.every((post, index) => {
      const row = rows[index];
      return Number(row[c.channelMessageId]) === post.messageId &&
        row[c.part] === firstPart + index &&
        sameText(row[c.part], row[c.baseText] ?? row[c.text], post.text) &&
        row[c.snapshotVersion] === (post.snapshot?.version ?? null) &&
        isDeepStrictEqual(parseJson(row[c.snapshot]), post.snapshot ?? null);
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

module.exports = {
  PostConflictError,
  announcePosts,
  newId,
  registerInTransaction,
  registerOrderPosts,
  takeMessage,
};
