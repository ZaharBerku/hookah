"use strict";

const { randomBytes, randomUUID } = require("node:crypto");
const { getTable, tableOf } = require("../api/order/utils/order-stock");
const { ORDER_POST_UID, ORDER_REFRESH_UID } = require("./content-types");
const { readOrderTelegramConfig } = require("./settings");
const { getPostTables, registeredChannel } = require("./post-tables");

const workers = new WeakMap();
const RETENTION_MS = 24 * 60 * 60_000;
const LEASE_MS = 60_000;
const MAX_BACKOFF_EXPONENT = 6;
const BATCH = 20;

const jobs = (strapi, db = strapi.db.connection) => tableOf(db, getTable(strapi, ORDER_REFRESH_UID, []));
const released = { owner: null, lease_until: 0 };
const revisions = async (strapi, trx, orderId, requestedChannel) => {
  const bound = await registeredChannel(trx, getPostTables(strapi), orderId);
  const now = new Date();
  const next = {
    revision: randomUUID(), updated_at: now, ready_at: now.getTime(),
    expires_at: now.getTime() + RETENTION_MS, attempts: 0,
  };
  const insert = jobs(strapi, trx).insert({
    ...next, ...released, order_id: orderId, channel_id: bound ?? requestedChannel, document_id: randomBytes(12).toString("hex"),
    created_at: now, published_at: now,
  }).onConflict("order_id");
  if (bound !== null) {
    const table = strapi.db.metadata.get(ORDER_REFRESH_UID).tableName;
    next.channel_id = trx.raw("coalesce(??, ?)", [`${table}.channel_id`, bound]);
  }
  return { insert, next };
};

const recordOrderRefresh = async (strapi, trx, orderId) => {
  if (!trx?.isTransaction) throw new Error("A post refresh must be recorded in the originating transaction");
  const { channelId } = readOrderTelegramConfig(strapi);
  const { insert, next } = await revisions(strapi, trx, orderId, channelId);
  // A newer revision wakes the current editor without revoking its in-flight request.
  await insert.merge(next);
};

const jsonOf = (value) => typeof value === "string" ? JSON.parse(value) : value;
const pendingOf = (row) => new Set(jsonOf(row.pending_edits));
const recheckOf = (row) => jsonOf(row.recheck) ?? {};
const available = (query, now) => query.where("lease_until", "<=", now).where("expires_at", ">", now);
const inChannel = (query, channelId) => query.where((q) => q.whereNull("channel_id").orWhere("channel_id", channelId));
const claimRefresh = (strapi, orderId, channelId, direct) => strapi.db.connection.transaction(async (trx) => {
  if (direct) {
    const { insert } = await revisions(strapi, trx, orderId, channelId);
    await insert.ignore();
  }
  const now = Date.now();
  const query = available(inChannel(jobs(strapi, trx), channelId), now).where({ order_id: orderId });
  if (!direct) query.where("ready_at", "<=", now);
  const owner = randomUUID();
  const [row] = await query.update({
    channel_id: channelId, owner, lease_until: now + LEASE_MS, attempts: trx.raw("attempts + 1"),
  }).returning("*");
  if (!row) return null;
  return {
    orderId, channelId, owner, revision: row.revision, pending: pendingOf(row), recheck: recheckOf(row),
    editing: null, attempts: row.attempts,
  };
});

class Superseded extends Error {}

const owned = (strapi, job, db) => jobs(strapi, db)
  .where({ order_id: job.orderId, owner: job.owner, revision: job.revision })
  .where("lease_until", ">", Date.now());

const prepareRequest = async (strapi, job, postId) => {
  if (readOrderTelegramConfig(strapi).channelId !== job.channelId) throw new Superseded();
  if (postId) {
    job.pending.add(postId);
    if (job.recheck[postId] <= Date.now()) delete job.recheck[postId];
  }
  const updated = await owned(strapi, job).update({
    lease_until: Date.now() + LEASE_MS, pending_edits: JSON.stringify([...job.pending]),
  });
  if (!updated) throw new Superseded();
  job.editing = postId;
};

const saveEdit = async (strapi, job, post, data) => {
  const posts = getTable(strapi, ORDER_POST_UID, ["text", "header", "baseText", "channelMessageId", "updatedAt"]);
  const c = posts.columns;
  const changes = Object.fromEntries(Object.entries(data).map(([key, value]) => [c[key], value]));
  await strapi.db.connection.transaction(async (trx) => {
    const target = tableOf(trx, posts).where({ id: post.id, [c.channelMessageId]: post.channelMessageId });
    if (!await target.clone().forUpdate().first("id")) throw new Error("The order post is no longer registered");
    job.pending.delete(post.id);
    const saved = await owned(strapi, job, trx).update({
      pending_edits: JSON.stringify([...job.pending]), recheck: JSON.stringify(job.recheck),
    });
    if (!saved) throw new Superseded();
    await target.update({ ...changes, [c.updatedAt]: new Date() });
  });
  job.editing = null;
};

// A timed-out request can still reach Telegram after a newer edit has succeeded.
const recheckAfterTimeout = (row, job) => JSON.stringify({
  ...recheckOf(row), [job.editing]: Date.now() + LEASE_MS,
});

// A former owner can finish after the replacement has already updated the cache and removed its job.
const repairLateEdit = async (strapi, trx, job) => {
  const { insert, next } = await revisions(strapi, trx, job.orderId, job.channelId);
  const [row] = await insert.merge(next).returning("*");
  const pending = pendingOf(row);
  pending.add(job.editing);
  await jobs(strapi, trx).where("id", row.id).update({
    pending_edits: JSON.stringify([...pending]),
    ...(job.uncertain && { recheck: recheckAfterTimeout(row, job) }),
  });
};

const finishRefresh = (strapi, job, result, retry) => strapi.db.connection.transaction(async (trx) => {
  const current = jobs(strapi, trx).where({ order_id: job.orderId, owner: job.owner });
  const row = await current.clone().forUpdate().first();
  if (!row) {
    if (job.editing) await repairLateEdit(strapi, trx, job);
    else if (job.continued) await recordOrderRefresh(strapi, trx, job.orderId);
    return Boolean(job.editing || job.continued);
  }
  if (job.uncertain) await current.clone().update({ recheck: recheckAfterTimeout(row, job) });
  const now = Date.now();
  const expiry = Number(row.expires_at);
  const delay = retry?.retryAfter;
  // Direct refreshes and new revisions can bypass ready_at, but cannot bypass Telegram's pause.
  const pauseUntil = Number.isSafeInteger(delay) && delay > 0
    ? Math.min(expiry, now + Math.min(delay, RETENTION_MS / 1000) * 1000) : 0;
  if (row.revision !== job.revision || retry instanceof Superseded) {
    await current.update({ owner: null, lease_until: pauseUntil });
    return true;
  }
  if (result === "no-post") {
    await current.update({ ...released, attempts: 0, ready_at: now + 300_000 });
  } else if (retry) {
    const backoff = 5000 * 2 ** Math.min(job.attempts - 1, MAX_BACKOFF_EXPONENT);
    const ready = Math.min(expiry, Math.max(now + backoff, pauseUntil));
    await current.update({ owner: null, lease_until: pauseUntil, ready_at: ready });
  } else if (Object.keys(job.recheck).length) {
    await current.update({
      ...released, attempts: 0, ready_at: Math.min(...Object.values(job.recheck)), recheck: JSON.stringify(job.recheck),
    });
  } else {
    await current.delete();
  }
  return false;
});

const adoptTrackingRefresh = async (strapi, trx, orderId, channelId) => {
  const { insert, next } = await revisions(strapi, trx, orderId, channelId);
  await insert.merge({ ready_at: next.ready_at, expires_at: next.expires_at });
};

const dueRefreshes = async (strapi, channelId) => {
  const now = Date.now();
  const expired = await strapi.db.connection.transaction(async (trx) => {
    const rows = await jobs(strapi, trx).where("expires_at", "<=", now).where("lease_until", "<=", now)
      .orderBy("id").limit(100).forUpdate().select("id", "order_id");
    if (rows.length) await jobs(strapi, trx).whereIn("id", rows.map(({ id }) => id)).delete();
    return rows;
  });
  for (const row of expired) strapi.log.warn(`Order ${row.order_id} post refresh expired`);
  if (channelId === null) return [];
  return available(inChannel(jobs(strapi), channelId), now).where("ready_at", "<=", now)
    .orderBy("ready_at").orderBy("id").limit(BATCH).pluck("order_id");
};

module.exports = {
  adoptTrackingRefresh, claimRefresh, dueRefreshes, finishRefresh, prepareRequest,
  recordOrderRefresh, saveEdit, Superseded, workers,
};
