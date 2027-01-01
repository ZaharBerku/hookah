"use strict";

const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { ORDER_UID, getTable, tableOf, runLockedOrder } = require("../api/order/utils/order-stock");
const { afterCommit } = require("../database/transaction");
const { ORDER_SHIPMENT_REVIEW_UID } = require("../order-telegram/content-types");
const { getPostTables, parseJson } = require("../order-telegram/post-tables");
const { readOrderTelegramConfig } = require("../order-telegram/settings");
const { SHIPPING_FIELDS } = require("../order-portal/recipient");
const { ACTIVE, SHIPMENTS, TRACKING, recipientKey, trackingConfig } = require("./store");

const LEASE_MS = 60_000;
const MAX_REPAIR_ATTEMPTS = 3;
const MAX_WARNINGS = 3;
const fields = [
  "activeKey", "orderId", "slot", "total", "ttnKey", "suffix", "origin", "evidence", "token", "scope",
  "messageId", "decision", "positions", "delivery", "owner", "leaseUntil", "readyAt", "attempts",
];
const json = new Set(["origin", "evidence", "scope", "decision", "positions"]);
const numbers = new Set(["messageId", "leaseUntil", "readyAt"]);
const table = (strapi) => getTable(strapi, ORDER_SHIPMENT_REVIEW_UID, [
  ...fields, "documentId", "createdAt", "updatedAt", "publishedAt",
]);
const unpack = (columns, row) => {
  if (!row) return null;
  const result = { id: row.id };
  for (const key of fields) {
    const value = row[columns[key]];
    result[key] = json.has(key) ? parseJson(value) : numbers.has(key) && value != null ? Number(value) : value;
  }
  return result;
};

const readReviews = async (strapi, db, orderIds) => {
  const t = table(strapi);
  const rows = await tableOf(db, t).whereIn(t.columns.orderId, orderIds)
    .whereNotNull(t.columns.activeKey).orderBy(t.columns.slot);
  const result = new Map();
  for (const row of rows) {
    const entry = unpack(t.columns, row);
    if (!result.has(entry.orderId)) result.set(entry.orderId, new Map());
    result.get(entry.orderId).set(entry.slot, entry);
  }
  return result;
};

const saveReview = async (strapi, trx, review) => {
  if (!trx?.isTransaction) throw new Error("Shipment reviews require a transaction");
  const t = table(strapi);
  const c = t.columns;
  const now = new Date();
  const values = { [c.updatedAt]: now };
  for (const key of fields) {
    const value = review[key];
    if (value !== undefined) values[c[key]] = value != null && json.has(key) ? JSON.stringify(value) : value;
  }
  const query = tableOf(trx, t);
  const write = review.id ? query.where({ id: review.id }).update(values) : query.insert({
    ...values, [c.documentId]: randomBytes(12).toString("hex"), [c.createdAt]: now, [c.publishedAt]: now,
  });
  const [row] = await write.returning("*");
  if (!row) throw new Error("The shipment review was not saved");
  return unpack(c, row);
};

const waybillKey = (ttn) => createHash("sha256").update(ttn).digest("hex");
const reserved = (review) => review?.decision?.action === "no";
const deliveredTerminal = (entry) => entry?.messageId && ["old", "deleted"].includes(entry.evidence?.phase);
const released = { owner: null, leaseUntil: 0 };
const schedule = (delivery) => ({ delivery, ...released, attempts: 0, readyAt: delivery ? 0 : null });
const binding = (orderId, { slot, ttn }, total, origin) => ({
  orderId, slot, total, activeKey: `${orderId}:${slot}`, ttnKey: waybillKey(ttn), suffix: ttn.slice(-4), origin,
});

const retireReview = async (strapi, trx, review) => {
  if (!review) return;
  const changes = { id: review.id, activeKey: null, token: null };
  if (!review.decision) {
    const edit = review.messageId && review.token ? "retired" : null;
    Object.assign(changes, schedule(edit));
    if (review.delivery === "prompt") changes.owner = review.owner;
  }
  await saveReview(strapi, trx, changes);
};

const updateEvidence = async (strapi, trx, previous, next, evidence) => {
  if (previous?.ttnKey === next.ttnKey && deliveredTerminal(previous) && previous.evidence.phase === evidence?.phase) {
    await saveReview(strapi, trx, { id: previous.id, evidence });
    return;
  }
  const question = evidence?.phase === "pending";
  const review = {
    ...next, evidence, token: question ? randomBytes(16).toString("hex") : null,
    ...schedule(question ? "prompt" : evidence ? "notice" : null),
  };
  if (previous && !previous.evidence && !previous.decision) review.id = previous.id;
  else await retireReview(strapi, trx, previous);
  await saveReview(strapi, trx, review);
};

const resetReviews = async (strapi, trx, orderId, { clearPositions, active }) => {
  const entries = (await readReviews(strapi, trx, [orderId])).get(orderId);
  if (!entries) return;
  const shipments = await trx(SHIPMENTS).where({ order_id: orderId }).whereNotNull("carrier").select("slot", "carrier");
  for (const { slot, carrier: stored } of shipments) {
    const carrier = parseJson(stored);
    const evidence = entries.get(slot)?.evidence;
    if (evidence?.phase !== "approved" && !carrier.destinationApproved) continue;
    // Preserve the disputed fields after consent ends. An omitted point is still unverified.
    if (evidence?.phase === "approved") {
      carrier.conflicts ??= {};
      for (const field of evidence.disputed) carrier.conflicts[field] = evidence.recipientKey;
    }
    if (active) delete carrier.destinationApproved;
    await trx(SHIPMENTS).where({ order_id: orderId, slot }).update({ carrier: JSON.stringify(carrier) });
  }
  for (const entry of entries.values()) {
    if (reserved(entry)) {
      if (clearPositions) await saveReview(strapi, trx, { id: entry.id, positions: null });
    } else if (entry.evidence && !deliveredTerminal(entry)) {
      const { activeKey, slot, total, ttnKey, suffix, origin } = entry;
      await updateEvidence(strapi, trx, entry, { orderId, activeKey, slot, total, ttnKey, suffix, origin }, null);
    }
  }
  if ([...entries.values()].some((entry) => entry.token && entry.messageId)) {
    await strapi.db.transaction((context) => afterCommit(context, () =>
      require("../order-telegram/shipment-reviews").wakeShipmentReviews(strapi, orderId)));
  }
};

const reviewWarning = async (strapi, db, orderId) => {
  if (trackingConfig(strapi).mode !== "live") return null;
  const entries = (await readReviews(strapi, db, [orderId])).get(orderId);
  const reasons = new Set();
  for (const entry of entries?.values() ?? []) {
    if (reserved(entry)) reasons.add("replacement");
    else if (entry.evidence?.phase === "pending") reasons.add("address");
    else if (entry.evidence) reasons.add(entry.evidence.phase);
  }
  const shipments = await db(SHIPMENTS).where({ order_id: orderId }).select("slot", "carrier");
  for (const { slot, carrier } of shipments) {
    if (!entries?.get(slot)?.evidence) reasons.add(parseJson(carrier)?.stage);
  }
  return ["identity", "deleted", "old", "mismatch", "redirected", "address", "replacement"]
    .find((reason) => reasons.has(reason)) ?? null;
};

const positiveId = (id) => Number.isSafeInteger(id) && id > 0;
const verifiedScope = async (strapi, trx, entry) => {
  const { groupId, channelId } = readOrderTelegramConfig(strapi);
  const expected = entry.scope ?? entry.origin;
  if (!groupId || !channelId || (expected?.groupId != null && expected.groupId !== groupId) ||
    (expected?.channelId != null && expected.channelId !== channelId)) return null;
  const t = getPostTables(strapi);
  const c = t.columns;
  const query = t.posts(trx).whereIn("id", t.links(trx).where(t.link.order, entry.orderId).select(t.link.post))
    .where(c.channelId, channelId).whereNotNull(c.part).whereNotNull(c.threadMessageId).whereNotNull(c.channelMessageId);
  if (expected?.threadId != null) query.where(c.threadMessageId, expected.threadId);
  else query.where(c.part, 1);
  const post = await query.orderBy("id").forUpdate().first("id", c.threadMessageId, c.channelMessageId);
  const threadId = Number(post?.[c.threadMessageId]);
  const channelMessageId = Number(post?.[c.channelMessageId]);
  if (!positiveId(threadId) || !positiveId(channelMessageId) ||
    (entry.scope && (post.id !== entry.scope.postId || channelMessageId !== entry.scope.channelMessageId))) return null;
  const duplicate = await t.posts(trx).where(c.channelId, channelId).where(c.threadMessageId, threadId)
    .whereNot("id", post.id).first("id");
  if (duplicate) return null;
  return { ...entry.scope, groupId, channelId, threadId, postId: post.id, channelMessageId };
};

const shippingOrder = ({ row, orders, orderId }) => ({
  id: orderId, ...Object.fromEntries(SHIPPING_FIELDS.map((key) => [key, row[orders.columns[key]]])),
});

const matchesBinding = async (context, entry) => {
  const { trx, row, orders } = context;
  if (!entry.activeKey || !ACTIVE.includes(row[orders.columns.orderStatus]) || reserved(entry)) return false;
  if (recipientKey(shippingOrder(context)) !== entry.evidence?.recipientKey) return false;
  const shipment = await trx(SHIPMENTS).where({ order_id: entry.orderId, slot: entry.slot }).first("ttn");
  return !!shipment && waybillKey(shipment.ttn) === entry.ttnKey;
};

const reviewForToken = async (strapi, db, token) => {
  const t = table(strapi);
  return unpack(t.columns, await tableOf(db, t).where(t.columns.token, token).whereNotNull(t.columns.activeKey).first());
};

const dueReviews = async (strapi, { now = Date.now(), orderId } = {}) => {
  if (trackingConfig(strapi).mode !== "live") return [];
  const t = table(strapi);
  const c = t.columns;
  const query = tableOf(strapi.db.connection, t).whereNotNull(c.delivery)
    .whereIn(c.orderId, tableOf(strapi.db.connection, getTable(strapi, ORDER_UID, [])).select("id"))
    .where(c.readyAt, "<=", now).where(c.leaseUntil, "<=", now);
  if (orderId != null) query.where(c.orderId, orderId);
  return query.orderBy(c.readyAt).orderBy("id").limit(20).pluck("id");
};

const retry = (entry, now, seconds) => {
  const delay = 5000 * 2 ** Math.min(Math.max(0, entry.attempts - 1), 6);
  const pause = Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 86400) * 1000 : 0;
  return { ...released, readyAt: now + Math.max(delay, pause) };
};

const reviewPosition = async ({ trx, row, orders }, entry) => {
  const active = entry.activeKey && ACTIVE.includes(row[orders.columns.orderStatus]);
  const tracking = active && await trx(TRACKING).where({ order_id: entry.orderId }).first("total");
  return { current: !!tracking && entry.slot <= tracking.total, total: tracking?.total ?? entry.total };
};

const claimReview = async (strapi, id, now = Date.now()) => {
  if (trackingConfig(strapi).mode !== "live") return null;
  const t = table(strapi);
  const ref = await tableOf(strapi.db.connection, t).where({ id }).first({ orderId: t.columns.orderId });
  if (!ref) return null;
  return runLockedOrder(strapi, ref.orderId, async (context) => {
    const { trx } = context;
    const entry = unpack(t.columns, await tableOf(trx, t).where({ id }).forUpdate().first());
    if (!entry?.delivery || entry.readyAt > now || entry.leaseUntil > now || trackingConfig(strapi).mode !== "live") return null;
    const { orderId, slot, suffix, delivery: kind, messageId, evidence } = entry;
    const active = ["prompt", "buttons", "notice"].includes(kind);
    const scope = await verifiedScope(strapi, trx, entry);
    const attempts = entry.attempts + 1;
    const warnOnRetry = attempts <= MAX_WARNINGS;
    if (!scope || (active && !await matchesBinding(context, entry))) {
      await saveReview(strapi, trx, { id, attempts, ...retry({ attempts }, now) });
      const reason = scope ? "shipment changed" : "no verified discussion";
      if (warnOnRetry) strapi.log.warn(`Order ${orderId} shipment review ${kind} deferred: ${reason}`);
      return null;
    }
    const owner = randomUUID();
    const { current, total } = await reviewPosition(context, entry);
    const leaseUntil = now + LEASE_MS;
    await saveReview(strapi, trx, { id, total, scope, attempts, owner, leaseUntil });
    const commentId = entry.origin?.threadId === scope.threadId ? entry.origin.commentId : null;
    return {
      id, owner, leaseUntil, attempts, orderId, slot, total, suffix, kind, scope, messageId, commentId, current, warnOnRetry,
      phase: evidence.phase, summary: evidence.summary, disputed: evidence.disputed,
      token: kind === "buttons" ? entry.token : null,
    };
  });
};

const releaseUnsentReview = (strapi, job) => runLockedOrder(strapi, job.orderId, async ({ trx }) => {
  const t = table(strapi);
  const entry = unpack(t.columns, await tableOf(trx, t).where({ id: job.id }).forUpdate().first());
  if (!entry || entry.orderId !== job.orderId || entry.slot !== job.slot || entry.delivery !== job.kind ||
    entry.owner !== job.owner || entry.leaseUntil !== job.leaseUntil || entry.leaseUntil <= Date.now() ||
    entry.messageId !== job.messageId || entry.attempts !== job.attempts ||
    (job.kind === "buttons" && entry.token !== job.token)) return false;
  await saveReview(strapi, trx, { id: entry.id, ...released, attempts: entry.attempts - 1 });
  return true;
});

const canRetryReply = (strapi, job) => runLockedOrder(strapi, job.orderId, async (context) => {
  const { trx } = context;
  const t = table(strapi);
  const entry = unpack(t.columns, await tableOf(trx, t).where({ id: job.id }).forUpdate().first());
  return entry?.owner === job.owner && entry.delivery === job.kind && entry.orderId === job.orderId &&
    await matchesBinding(context, entry) && !!await verifiedScope(strapi, trx, entry) && entry.leaseUntil > Date.now();
});

const delayedRepair = (scope, kind, now) => ({
  ...schedule(kind), readyAt: now + LEASE_MS, scope: { ...scope, keyboardRepair: "scheduled" },
});

const reconcileLateEdit = async (strapi, trx, entry, job, { failed, uncertain, now }) => {
  if (!entry.messageId || entry.messageId !== job.messageId ||
    !["groupId", "channelId", "threadId", "postId", "channelMessageId"].every((key) => entry.scope?.[key] === job.scope[key]) ||
    !await verifiedScope(strapi, trx, entry)) return;
  const kind = entry.decision ? reserved(entry) ? "rejected" : "approved" : "retired";
  if (uncertain && job.kind === "buttons" && !entry.scope.keyboardRepair) {
    const changes = entry.token || entry.delivery
      ? { scope: { ...entry.scope, keyboardRepair: "needed" } }
      : delayedRepair(entry.scope, kind, now);
    await saveReview(strapi, trx, { id: entry.id, ...changes });
  } else if (!failed && !entry.token && (!entry.delivery || (entry.delivery === kind && entry.owner))) {
    // A late edit can overwrite a newer one before its acknowledgment. Fence that owner too.
    await saveReview(strapi, trx, { id: entry.id, ...schedule(kind) });
  }
};

const finishReview = async (strapi, job, result = {}) => {
  const { messageId, failed, retryAfter, missing, invalidReceipt, uncertain, now = Date.now() } = result;
  if (trackingConfig(strapi).mode !== "live") return false;
  const t = table(strapi);
  return runLockedOrder(strapi, job.orderId, async (context) => {
    const { trx } = context;
    const entry = unpack(t.columns, await tableOf(trx, t).where({ id: job.id }).forUpdate().first());
    if (!entry || entry.orderId !== job.orderId || trackingConfig(strapi).mode !== "live") return false;
    if (!entry.activeKey && job.kind === "prompt" && entry.owner === job.owner && !entry.messageId && positiveId(messageId)) {
      await saveReview(strapi, trx, { id: entry.id, messageId, ...schedule("retired") });
      return false;
    }
    const position = !failed && !missing && job.kind === "rejected" && await reviewPosition(context, entry);
    const obsolete = position && (position.current !== job.current || position.total !== job.total);
    if (obsolete || entry.owner !== job.owner || entry.leaseUntil <= now || entry.delivery !== job.kind) {
      if (!missing && (job.kind === "buttons" || obsolete)) {
        await reconcileLateEdit(strapi, trx, entry, job, { failed, uncertain, now });
      }
      return false;
    }
    if (entry.messageId !== job.messageId || !await verifiedScope(strapi, trx, entry)) return false;
    const repair = entry.scope.keyboardRepair;
    let changes;
    if (failed) {
      const exhausted = repair === "scheduled" && entry.attempts >= MAX_REPAIR_ATTEMPTS;
      changes = exhausted ? schedule(null) : retry(entry, now, retryAfter);
      if (job.kind === "buttons" && uncertain) {
        changes.scope = { ...entry.scope, keyboardRepair: "needed" };
      }
    } else if (["prompt", "notice"].includes(entry.delivery)) {
      if (!await matchesBinding(context, entry) || (!invalidReceipt && !positiveId(messageId))) return false;
      // Send without a keyboard. Only the message committed here may receive buttons.
      changes = invalidReceipt ? schedule(null) : { messageId, ...schedule(entry.delivery === "prompt" ? "buttons" : null) };
    } else if (missing && job.kind === "buttons") {
      if (!entry.token || entry.token !== job.token || entry.decision || entry.evidence?.phase !== "pending" ||
        !await matchesBinding(context, entry)) return false;
      const scope = { ...entry.scope, missingMessageId: entry.messageId, keyboardRepair: null };
      changes = { scope, messageId: null, ...schedule(entry.scope.missingMessageId ? null : "prompt") };
    } else if (!missing && !entry.token && repair === "needed") {
      changes = delayedRepair(entry.scope, job.kind, now);
    } else changes = schedule(null);
    if (missing && !entry.token) changes.messageId = null;
    if (repair && !entry.token && changes.delivery === null) changes.scope = { ...entry.scope, keyboardRepair: null };
    await saveReview(strapi, trx, { id: entry.id, ...changes });
    return true;
  });
};

module.exports = {
  binding, canRetryReply, claimReview, dueReviews, finishReview, matchesBinding, readReviews, releaseUnsentReview, reserved, resetReviews,
  retireReview, reviewForToken, reviewWarning, saveReview, schedule, shippingOrder, updateEvidence, verifiedScope, waybillKey,
};
