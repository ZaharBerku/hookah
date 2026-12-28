"use strict";

const { queueHeaderRefresh } = require("./header");
const { countPostedParts } = require("./post-reads");
const { PostConflictError, announcePosts, newId, registerInTransaction, takeMessage } = require("./post-registration");
const { getPostTables, parseJson } = require("./post-tables");
const { STATUS } = require("./texts");

const DELIVERY_VERSION = 1;
const NOTIFY_CLAIM_TTL_MS = 2 * 60 * 1000;
const MAX_REMEMBERED = 10;
const TIMED_OWNER = /^(\d{13})-/;
const ORDER_LINE = /^\s*№ (\d+)(?: \((\d+)\/(\d+)\))?\s*$/mu;

// A part that stays `sending` may be in the channel. Only its sender, its forward or an operator can say so.
class DeliveryConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = "DeliveryConflictError";
  }
}

const timeOf = (value) => (value == null ? null : new Date(value).getTime());

/** Runs `work` under the lock of the order row and rejects when the database refuses the commit. */
const withOrder = (strapi, orderId, work) => {
  const t = getPostTables(strapi);
  const { orderStatus, stockReserved, notifiedAt, notifyClaimedAt, postedAt, notifyDelivery } = t.order;
  return strapi.db.connection.transaction(async (trx) => {
    const row = await t.orders(trx).where("id", orderId).forUpdate().first(Object.values(t.order));
    if (!row) return null;
    const order = {
      status: row[orderStatus],
      reserved: row[stockReserved] == null ? null : Boolean(row[stockReserved]),
      notifiedAt: row[notifiedAt],
      claimedAt: row[notifyClaimedAt],
      postedAt: row[postedAt],
      delivery: parseJson(row[notifyDelivery]) ?? null,
    };
    const save = (data) => t.orders(trx).where("id", orderId).update(
      Object.fromEntries(Object.entries(data).map(([attribute, value]) => [
        t.order[attribute],
        attribute === "notifyDelivery" && value !== null ? JSON.stringify(value) : value,
      ]))
    );
    return work({ trx, t, order, save });
  });
};

const isStarted = (delivery) => Boolean(delivery?.parts.some((part) => part.state !== "waiting"));

const isLeased = ({ delivery, claimedAt, notifiedAt }, now) => {
  if (delivery) return timeOf(delivery.leaseUntil) > now.getTime();
  return !notifiedAt && claimedAt != null && timeOf(claimedAt) >= now.getTime() - NOTIFY_CLAIM_TTL_MS;
};

const leaseFrom = (now) => new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS).toISOString();

const remember = (list, value) => [...(list ?? []).filter((known) => known !== value), value].slice(-MAX_REMEMBERED);

/**
 * A delivery that has not started is rendered anew, so its parts go. A dismissed attempt can still turn up in the
 * channel, and a call of a released sender can still arrive, so these stay until the order is posted.
 */
const keepDelivery = (delivery) => {
  if (isStarted(delivery) || delivery?.parts.some((part) => part.dismissed)) return delivery;
  return delivery?.released ? { ...delivery, parts: [] } : null;
};

const takeBack = (part) => Object.assign(part, { state: "waiting", owner: null });

/** When a sender started, by the time in its ID. Null when the ID does not say. */
const startOf = (owner) => {
  const startedAt = TIMED_OWNER.exec(owner)?.[1];
  return startedAt === undefined ? null : Number(startedAt);
};

/**
 * Takes a released sender off the list without letting it back. A time in the past ends the turn of all that started no
 * later. A time that is still ahead widens a range of its own, so a fast clock does not hold back the present.
 */
const forget = (delivery, owner, now) => {
  const startedAt = startOf(owner);
  const endPast = (time) => (delivery.releasedThrough = Math.max(time, delivery.releasedThrough ?? 0));
  const [from, to] = delivery.releasedAhead ?? [];
  if (startedAt === null) delivery.releasedUntimed = true;
  else if (startedAt <= now.getTime()) endPast(startedAt);
  else if (to > now.getTime()) delivery.releasedAhead = [Math.min(from, startedAt), Math.max(to, startedAt)];
  else {
    if (to !== undefined) endPast(to);
    delivery.releasedAhead = [startedAt, startedAt];
  }
};

/** Ends the turn of `owner` for good. A call of it that the network has delayed gets no part any more. */
const release = (delivery, owner, now) => {
  const latestFirst = [...new Set([...(delivery.released ?? []), owner])]
    .sort((a, b) => (startOf(b) ?? 0) - (startOf(a) ?? 0));
  delivery.released = latestFirst.slice(0, MAX_REMEMBERED);
  for (const forgotten of latestFirst.slice(MAX_REMEMBERED)) forget(delivery, forgotten, now);
  if (delivery.owner === owner) Object.assign(delivery, { owner: null, leaseUntil: null });
};

const isReleased = (delivery, owner) => {
  if (!delivery || delivery.owner === owner) return false;
  if (delivery.released?.includes(owner)) return true;
  const startedAt = startOf(owner);
  if (startedAt === null) return delivery.releasedUntimed === true;
  const [from, to] = delivery.releasedAhead ?? [];
  return startedAt <= delivery.releasedThrough || (startedAt >= from && startedAt <= to);
};

const isComplete = (delivery) => delivery.parts.every((part) => part.state === "sent");

const instructionOf = (delivery, index) => ({
  state: "next",
  id: delivery.id,
  part: index + 1,
  total: delivery.parts.length,
  attempt: delivery.parts[index].attempt,
  text: delivery.parts[index].text,
});

const uncertainStep = (delivery, index) => ({ state: "uncertain", part: index + 1, attempt: delivery.parts[index].attempt });

/** Hands the first part that is not in the channel to `owner`. A repeated question gets the same attempt again. */
const handOut = (delivery, owner, now) => {
  const index = delivery.parts.findIndex((part) => part.state !== "sent");
  const part = delivery.parts[index];
  if (part.state !== "sending") part.attempt = newId();
  Object.assign(part, { state: "sending", owner });
  Object.assign(delivery, { owner, leaseUntil: leaseFrom(now) });
  return instructionOf(delivery, index);
};

const receive = async ({ trx, t }, delivery, index, messageId) => {
  const ordered = delivery.parts.every(
    (part, other) => part.messageId === undefined || (other < index ? part.messageId < messageId : part.messageId > messageId)
  );
  if (!ordered) throw new DeliveryConflictError(`Message ${messageId} cannot be part ${index + 1}`);
  await takeMessage(trx, t, messageId, delivery.id);
  Object.assign(delivery.parts[index], { state: "sent", messageId });
};

const registeredParts = (trx, t, orderId, deliveryId) =>
  t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .where(t.columns.deliveryId, deliveryId)
    .orderBy(t.columns.part)
    .select(t.columns.part, t.columns.channelMessageId);

const doneWith = (posts) => ({ state: "done", posts });

const announceDelivered = (strapi, orderId) => {
  announcePosts(strapi, orderId);
  queueHeaderRefresh(strapi, orderId);
};

/**
 * Takes the original posts of an order for its delivery, so no copy is made from its current items. Resolves with the
 * number of posts in a copy, 0 when the order has no posts, and null when the posts do not prove what was sent.
 */
const recoverPosted = async ({ trx, t, order, save }, orderId, now) => {
  const posts = await countPostedParts(trx, t, orderId);
  if (posts) await save({ notifyDelivery: null, notifiedAt: order.notifiedAt ?? now, postedAt: order.postedAt ?? now });
  return posts;
};

/** Registers a delivery whose parts are all in the channel. Repeating it after a lost answer changes nothing. */
const finishDelivery = async (strapi, orderId, deliveryId) => {
  const result = await withOrder(strapi, orderId, async ({ trx, t, order, save }) => {
    const { delivery } = order;
    if (delivery?.id !== deliveryId) return { posts: (await registeredParts(trx, t, orderId, deliveryId)).length };
    const now = new Date();
    const posts = await registerInTransaction(trx, t, orderId, delivery.parts, { deliveryId, now });
    await save({ notifyDelivery: null, notifiedAt: order.notifiedAt ?? now, postedAt: order.postedAt ?? now });
    return { posts, registered: true };
  });
  if (!result?.posts) throw new DeliveryConflictError("The delivery is not in progress");
  if (result.registered) announceDelivered(strapi, orderId);
  return doneWith(result.posts);
};

/** Applies an operator's decision to the attempt it names. Repeating a decision never touches a later attempt. */
const decide = async (context, delivery, { part, attempt, messageId }, now) => {
  const target = delivery?.parts[part - 1];
  const applied = messageId === null
    ? target?.dismissed?.includes(attempt)
    : target?.state === "sent" && target.attempt === attempt && target.messageId === messageId;
  if (applied) return;
  if (target?.state !== "sending" || target.attempt !== attempt) {
    throw new DeliveryConflictError(`This attempt to send part ${part} is not waiting for a decision`);
  }
  if (messageId === null) {
    release(delivery, target.owner, now);
    takeBack(target).dismissed = remember(target.dismissed, attempt);
  } else await receive(context, delivery, part - 1, messageId);
};

/** The size of the registered copy that has the message an operator names, 0 when there is none. */
const registeredWith = async ({ trx, t }, orderId, { part, messageId }) => {
  const post = messageId !== null && await t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .where({ [t.columns.channelMessageId]: messageId, [t.columns.part]: part })
    .whereNotNull(t.columns.deliveryId)
    .first(t.columns.deliveryId);
  return post ? (await registeredParts(trx, t, orderId, post[t.columns.deliveryId])).length : 0;
};

/**
 * Claims the order for one sender. `parts` start a delivery only while nothing of an earlier one is in the channel,
 * so without them the call can only continue what was started. `repost` allows an order that was marked as
 * notified without being posted. `resolve` is an operator's decision about a part whose outcome is unknown.
 */
const claimDelivery = async (strapi, orderId, { owner, parts = null, repost = false, resolve = null }, now = new Date()) => {
  const claim = await withOrder(strapi, orderId, async (context) => {
    const { order, save } = context;
    const notified = order.notifiedAt != null;
    const posted = order.postedAt != null;
    const answer = (delivery) => ({ notified, posted, delivery });
    let { delivery } = order;

    if (isReleased(delivery, owner)) return answer({ state: "paused" });
    if (isLeased(order, now)) {
      const asked = delivery?.parts.findIndex((part) => part.state === "sending" && part.owner === owner) ?? -1;
      return answer(asked >= 0 ? instructionOf(delivery, asked) : { state: "busy" });
    }
    if (resolve) {
      const posts = delivery ? 0 : await registeredWith(context, orderId, resolve);
      if (posts) return answer(doneWith(posts));
      await decide(context, delivery, resolve, now);
    }
    const wanted = repost ? !posted : !notified;
    const open = order.status === STATUS.processing;
    const reserved = repost ? order.reserved !== false : order.reserved === true;
    const started = isStarted(delivery);
    const recovered = wanted && !started ? await recoverPosted(context, orderId, now) : 0;
    if (recovered) return answer({ state: "recovered", posts: recovered });
    if (!wanted || recovered === null || (!started && !(parts && reserved && open))) {
      // A stamp moves an order that cannot be sent to the end of the sweep, no stamp takes a closed one out of it.
      const awaited = !notified && order.reserved === true && open;
      await save({
        notifyDelivery: keepDelivery(delivery),
        notifyClaimedAt: awaited ? now : notified ? order.claimedAt : null,
      });
      return answer({ state: recovered === null ? "damaged" : "none" });
    }
    if (!started) {
      delivery = {
        ...delivery,
        version: DELIVERY_VERSION,
        id: newId(),
        parts: parts.map(({ text, snapshot }, index) => {
          const dismissed = delivery?.parts[index]?.dismissed;
          return { text, ...(snapshot && { snapshot }), state: "waiting", ...(dismissed && { dismissed }) };
        }),
      };
    }

    const unknown = delivery.parts.findIndex((part) => part.state === "sending");
    let step;
    if (unknown >= 0) step = uncertainStep(delivery, unknown);
    else if (isComplete(delivery)) step = { state: "complete", id: delivery.id };
    else step = handOut(delivery, owner, now);
    await save({ notifyDelivery: delivery, notifyClaimedAt: now });
    return answer(step);
  });
  if (claim?.delivery.state === "damaged") throw new DeliveryConflictError("The posts of the order are damaged or contradict each other");
  if (claim?.delivery.state === "recovered") {
    announceDelivered(strapi, orderId);
    return { notified: true, posted: true, delivery: doneWith(claim.delivery.posts) };
  }
  if (claim?.delivery.state === "complete") {
    return { notified: true, posted: true, delivery: await finishDelivery(strapi, orderId, claim.delivery.id) };
  }
  return claim;
};

/**
 * Records what became of the part `owner` was told to send and hands out the following one when `more` is set.
 * The outcome is `sent` with the message ID, `unknown`, or `not-sent` when the part is certainly not in the channel.
 * A late answer counts only while the part still waits for that very owner.
 */
const recordPart = async (strapi, orderId, { id, owner, part, outcome, messageId, more = false }, now = new Date()) => {
  const step = await withOrder(strapi, orderId, async (context) => {
    const { trx, t, order, save } = context;
    const { delivery } = order;

    if (outcome === "not-sent") {
      if (order.postedAt != null) return { state: "paused" };
      // The claim can still be on its way, so its owner is remembered before there is a delivery.
      const leaseUntil = order.claimedAt == null ? null : leaseFrom(new Date(order.claimedAt));
      const cancelled = delivery ?? { version: DELIVERY_VERSION, id: newId(), leaseUntil, parts: [] };
      const target = cancelled.parts.find((candidate) => candidate.state === "sending" && candidate.owner === owner);
      if (target) takeBack(target);
      release(cancelled, owner, now);
      await save({ notifyDelivery: keepDelivery(cancelled) });
      return { state: "paused" };
    }

    if (delivery?.id !== id) {
      const posts = await registeredParts(trx, t, orderId, id);
      const row = posts.find((post) => post[t.columns.part] === part);
      if (row && (outcome === "unknown" || Number(row[t.columns.channelMessageId]) === messageId)) return doneWith(posts.length);
      throw new DeliveryConflictError("The delivery is not in progress");
    }
    const target = delivery.parts[part - 1];
    if (!target) throw new DeliveryConflictError(`The delivery has no part ${part}`);
    if (target.state !== "sent") {
      if (target.owner !== owner) throw new DeliveryConflictError(`Part ${part} belongs to another sender`);
      if (outcome === "sent") await receive(context, delivery, part - 1, messageId);
    } else if (outcome === "sent" && target.messageId !== messageId) {
      throw new DeliveryConflictError(`Part ${part} is already recorded as another message`);
    }

    let next;
    if (isComplete(delivery)) {
      // Nothing is left to send, so any sender may finish the registration at once.
      delivery.leaseUntil = null;
      next = { state: "complete" };
    } else if (target.state === "sent" && more && delivery.owner === owner) next = handOut(delivery, owner, now);
    else {
      // The sender wants no more, so a next part it was given earlier has not been sent.
      const given = delivery.parts[part];
      if (target.state === "sent" && given?.state === "sending" && given.owner === owner) takeBack(given);
      release(delivery, owner, now);
      if (target.state === "sending") next = uncertainStep(delivery, part - 1);
      else next = { state: delivery.owner === null ? "paused" : "busy" };
    }
    await save({ notifyDelivery: delivery });
    return next;
  });
  return step?.state === "complete" ? finishDelivery(strapi, orderId, id) : step;
};

const ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&" };
const compact = (text) => text.replace(/\s+/g, " ").trim();
const plainText = (html) => compact(html.replace(/<[^>]*>/g, "").replace(/&(?:lt|gt|quot|amp);/g, (entity) => ENTITIES[entity]));

/** The copy Telegram puts into the discussion group proves that a part is in the channel, whatever its sender heard. */
const confirmForward = async (strapi, { channelMessageId, text }) => {
  const line = ORDER_LINE.exec(text);
  const orderId = Number(line?.[1]);
  if (!Number.isSafeInteger(orderId)) return;
  const [part, total] = [Number(line[2] ?? 1), Number(line[3] ?? 1)];
  try {
    const complete = await withOrder(strapi, orderId, async (context) => {
      const { delivery } = context.order;
      const target = delivery?.parts[part - 1];
      if (!target || target.messageId === channelMessageId || delivery.parts.length !== total ||
          plainText(target.text) !== compact(text)) return null;
      // The dismissed attempt had the same text, so the message can be either of the two.
      if (target.dismissed) throw new DeliveryConflictError("another attempt to send the part was dismissed");
      if (target.state !== "sending") return null;
      await receive(context, delivery, part - 1, channelMessageId);
      await context.save({ notifyDelivery: delivery });
      return isComplete(delivery) ? delivery.id : null;
    });
    if (complete) await finishDelivery(strapi, orderId, complete);
  } catch (error) {
    if (!(error instanceof DeliveryConflictError) && !(error instanceof PostConflictError)) throw error;
    strapi.log.error(`Order ${orderId}: channel message ${channelMessageId} was not taken as part ${part}: ${error.message}`);
  }
};

module.exports = {
  DELIVERY_VERSION,
  DeliveryConflictError,
  NOTIFY_CLAIM_TTL_MS,
  announceDelivered,
  claimDelivery,
  confirmForward,
  isLeased,
  isStarted,
  keepDelivery,
  leaseFrom,
  recordPart,
  recoverPosted,
  withOrder,
};
