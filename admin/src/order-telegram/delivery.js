"use strict";

const { queueHeaderRefresh } = require("./header");
const { PostConflictError, announcePosts, newId, parseJson, registerInTransaction } = require("./post-registration");
const { getPostTables } = require("./post-tables");
const { STATUS } = require("./texts");

const DELIVERY_VERSION = 1;
const NOTIFY_CLAIM_TTL_MS = 2 * 60 * 1000;
const ORDER_LINE = /^\s*№ (\d+)(?: \((\d+)\/(\d+)\))?\s*$/mu;

/**
 * An order on its way to the channel. `notifyDelivery` of the order holds the parts exactly as they were rendered
 * until all of them are registered as posts:
 *
 *   { version, id, owner, leaseUntil, parts: [{ text, snapshot, state, owner, messageId }] }
 *
 * A part is `waiting`, `sending` from the moment its text is handed to a sender, and `sent` once its message ID is
 * known. A part that stays `sending` may or may not be in the channel, so it is never handed out again until the
 * sender, the automatic forward to the discussion group or an operator says which.
 */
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

const isComplete = (delivery) => delivery.parts.every((part) => part.state === "sent");

const instructionOf = (delivery, index) => ({
  state: "next",
  id: delivery.id,
  part: index + 1,
  total: delivery.parts.length,
  text: delivery.parts[index].text,
});

/** Hands the first part that is not in the channel to `owner`. A repeated question gets the same part again. */
const handOut = (delivery, owner, now) => {
  const index = delivery.parts.findIndex((part) => part.state !== "sent");
  Object.assign(delivery.parts[index], { state: "sending", owner });
  Object.assign(delivery, { owner, leaseUntil: new Date(now.getTime() + NOTIFY_CLAIM_TTL_MS).toISOString() });
  return instructionOf(delivery, index);
};

const receive = async ({ trx, t }, delivery, index, messageId) => {
  const ordered = delivery.parts.every(
    (part, other) => part.messageId === undefined || (other < index ? part.messageId < messageId : part.messageId > messageId)
  );
  const registered = await t.posts(trx).where(t.columns.channelMessageId, messageId).whereNotNull(t.columns.part).first("id");
  if (!ordered || registered) throw new DeliveryConflictError(`Message ${messageId} cannot be part ${index + 1}`);
  Object.assign(delivery.parts[index], { state: "sent", messageId });
};

const registeredParts = (trx, t, orderId, deliveryId) =>
  t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .where(t.columns.deliveryId, deliveryId)
    .orderBy(t.columns.part)
    .select(t.columns.part, t.columns.channelMessageId);

const doneWith = (posts) => ({ state: "done", posts });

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
  if (result.registered) {
    announcePosts(strapi, orderId);
    queueHeaderRefresh(strapi, orderId);
  }
  return doneWith(result.posts);
};

const decide = async (context, delivery, { part, messageId }) => {
  const target = delivery?.parts[part - 1];
  if (target?.state !== "sending") throw new DeliveryConflictError(`Part ${part} is not waiting for a decision`);
  if (messageId === null) target.state = "waiting";
  else await receive(context, delivery, part - 1, messageId);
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

    if (isLeased(order, now)) {
      const asked = delivery?.parts.findIndex((part) => part.state === "sending" && part.owner === owner) ?? -1;
      return answer(asked >= 0 ? instructionOf(delivery, asked) : { state: "busy" });
    }
    if (resolve) await decide(context, delivery, resolve);
    const wanted = repost ? !posted : !notified;
    const reserved = repost ? order.reserved !== false : order.reserved === true;
    const started = isStarted(delivery);
    if (!wanted || (!started && !(parts && reserved))) {
      // A stamp moves an order that cannot be sent to the end of the sweep, no stamp takes a closed one out of it.
      const awaited = !notified && order.reserved === true && order.status === STATUS.processing;
      await save({
        notifyDelivery: started ? delivery : null,
        notifyClaimedAt: awaited ? now : notified ? order.claimedAt : null,
      });
      return answer({ state: "none" });
    }
    if (!started) {
      delivery = {
        version: DELIVERY_VERSION,
        id: newId(),
        parts: parts.map(({ text, snapshot }) => ({ text, ...(snapshot && { snapshot }), state: "waiting" })),
      };
    }

    const unknown = delivery.parts.findIndex((part) => part.state === "sending");
    let step;
    if (unknown >= 0) step = { state: "uncertain", part: unknown + 1 };
    else if (isComplete(delivery)) step = { state: "complete", id: delivery.id };
    else step = handOut(delivery, owner, now);
    await save({ notifyDelivery: delivery, notifyClaimedAt: now });
    return answer(step);
  });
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
      const target = delivery?.parts.find((candidate) => candidate.state === "sending" && candidate.owner === owner);
      if (target) {
        target.state = "waiting";
        if (delivery.owner === owner) delivery.leaseUntil = null;
        await save({ notifyDelivery: delivery });
      }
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
    } else if (delivery.owner !== owner) next = { state: "busy" };
    else if (target.state === "sent" && more) next = handOut(delivery, owner, now);
    else {
      const asked = delivery.parts[part];
      if (target.state === "sent" && asked?.state === "sending") asked.state = "waiting";
      delivery.leaseUntil = null;
      next = target.state === "sent" ? { state: "paused" } : { state: "uncertain", part };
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
      if (target?.state !== "sending" || delivery.parts.length !== total || plainText(target.text) !== compact(text)) return null;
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
  claimDelivery,
  confirmForward,
  isLeased,
  isStarted,
  recordPart,
  withOrder,
};
