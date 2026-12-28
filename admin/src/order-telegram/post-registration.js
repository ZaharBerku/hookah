"use strict";

const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { withTransaction } = require("../database/transaction");
const { ORDER_REFRESH_UID } = require("./content-types");
const { readOrderDisplay, readOriginals, splitCopies } = require("./post-reads");
const { getPostTables, inPostChannel, registeredChannel } = require("./post-tables");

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
    [c.channelId]: t.channelId,
    [c.channelMessageId]: messageId,
    [c.createdAt]: now,
    [c.updatedAt]: now,
    [c.publishedAt]: now,
  }).onConflict(c.channelMessageId).ignore();
  const taken = await inPostChannel(t.posts(trx), c.channelId, t.channelId)
    .where(c.channelMessageId, messageId).whereNull(c.part)
    .where((free) => free.whereNull(c.deliveryId).orWhere(c.deliveryId, deliveryId))
    .update({ ...data, [c.channelId]: t.channelId, [c.deliveryId]: deliveryId, [c.updatedAt]: now });
  if (!taken) throw new PostConflictError(`Message ${messageId} belongs to another delivery`);
};

/** The registered copy with the message, or nothing when its posts cannot be told from those of another copy. */
const storedCopy = async (trx, t, orderId, batch, messageId) => {
  const originals = await readOriginals(trx, t, orderId);
  if (!batch) {
    const copy = splitCopies(originals.filter((post) => !post.deliveryId), orderId)
      .find(({ posts }) => posts.some((post) => post.channelMessageId === messageId));
    return copy?.certain ? copy.posts : [];
  }
  const posts = originals.filter((post) => post.deliveryId === batch);
  const [{ count }] = await t.posts(trx).where(t.columns.deliveryId, batch).count({ count: "id" });
  return Number(count) === posts.length ? posts : [];
};

/**
 * Stores the sent parts of one order in the caller's transaction and reads them back. The messages have to be all new
 * or exactly the copy that is already registered, which is compared with them and never rewritten.
 */
const registerInTransaction = async (context, orderId, posts, { firstPart = 1, deliveryId = null, now = new Date() } = {}) => {
  const { strapi, trx, t } = context;
  const c = t.columns;
  const bound = await registeredChannel(trx, t, orderId);
  if (bound !== null && bound !== t.channelId) throw new PostConflictError();
  const known = await t.posts(trx).whereIn(c.channelMessageId, posts.map(({ messageId }) => messageId))
    .whereNotNull(c.part).select(c.deliveryId);
  if (known.length > 0 && known.length !== posts.length) throw new PostConflictError();
  const added = known.length === 0;
  const batch = added ? deliveryId ?? newId() : known[0][c.deliveryId];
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

  const copy = await storedCopy(trx, t, orderId, batch, posts[0].messageId);
  const registered = copy.length === posts.length && (deliveryId === null || batch === deliveryId) &&
    posts.every((post, index) => {
      const stored = copy[index];
      return stored.channelMessageId === post.messageId &&
        stored.part === firstPart + index &&
        sameText(stored.part, stored.baseText ?? stored.text, post.text) &&
        stored.snapshotVersion === (post.snapshot?.version ?? null) &&
        isDeepStrictEqual(stored.snapshot, post.snapshot ?? null);
    });
  if (!registered) throw new PostConflictError();
  await strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { registered: true });
  return copy.length;
};

/** Registers all the posts or none. Resolves with their number once the database has confirmed the commit. */
const registerOrderPosts = async (strapi, orderId, posts, { firstPart = 1 } = {}) => {
  if (posts.length === 0) return 0;
  if (readOrderDisplay(posts, firstPart) === null) throw new TypeError("Invalid post snapshot");
  const t = getPostTables(strapi);
  const now = new Date();
  return withTransaction(strapi, async (trx, onCommit) => {
    await t.orders(trx).where("id", orderId).forUpdate().first("id");
    const registered = await registerInTransaction({ strapi, trx, onCommit, t }, orderId, posts, { firstPart, now });
    await t.orders(trx).where("id", orderId).whereNull(t.order.postedAt).update({ [t.order.postedAt]: now });
    return registered;
  });
};

module.exports = {
  PostConflictError,
  newId,
  registerInTransaction,
  registerOrderPosts,
  takeMessage,
};
