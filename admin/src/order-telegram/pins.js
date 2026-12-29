"use strict";

const { afterCommit } = require("../database/transaction");
const { setTimeout: delay } = require("node:timers/promises");
const { ORDER_UID } = require("../api/order/utils/order-stock");
const { ACTIVE } = require("../order-tracking/store");
const { readPostedOrder } = require("./post-reads");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");

const TABLE = "order_telegram_pins";
const INSTALL_LOCK = 815_200_406;
const RETRY_MS = 60_000;
const SWEEP_TOLERANCE_MS = 5000;
const CALL_SPACING_MS = 4000;
const workers = new WeakMap();
const schedulers = new WeakMap();

const enabled = (strapi) => {
  if (strapi.config.get("order-telegram.pinOrders") !== true) return false;
  const config = readOrderTelegramConfig(strapi);
  return config.ready && /^-100[1-9]\d*$/.test(String(config.channelId));
};

const install = (strapi) => strapi.db.connection.transaction(async (trx) => {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
  }
  if (!(await trx.schema.hasTable(TABLE))) {
    const orders = strapi.db.metadata.get(ORDER_UID).tableName;
    await trx.schema.createTable(TABLE, (table) => {
      table.integer("order_id").primary().references("id").inTable(orders).onDelete("CASCADE");
      table.bigInteger("message_id").notNullable();
      table.string("state", 8).notNullable();
      table.boolean("missing").notNullable();
      table.bigInteger("retry_at").notNullable();
      table.bigInteger("pause_until").notNullable();
    });
  }
  const { until } = await trx(TABLE).max("pause_until as until").first();
  return Number(until);
});

const workerFor = (strapi) => {
  if (!workers.has(strapi)) {
    const worker = { chains: new Map(), pauseUntil: 0 };
    worker.ready = install(strapi).then((until) => {
      worker.pauseUntil = until;
      return true;
    }).catch(() => {
      workers.delete(strapi);
      strapi.log.warn("Order post pin table installation failed");
      return false;
    });
    workers.set(strapi, worker);
  }
  return workers.get(strapi);
};

const alreadyApplied = (message, pin) =>
  /chat_not_modified|message is not modified/i.test(message) ||
  (pin ? /already pinned/i : /already unpinned|message is not pinned/i).test(message);

const rightsDenied = (status, message) =>
  status === 403 || (status === 400 && /\b(?:rights|admins?|administrators?|chat_admin_required)\b/i.test(message));

const apply = async (strapi, worker, orderId, { call, now = Date.now, signal, batch }) => {
  if (!(await worker.ready) || signal?.aborted) return;
  if (batch?.nextCall > now()) await batch.pause(batch.nextCall - now(), undefined, { signal });
  if (signal?.aborted) return;
  const db = strapi.db.connection;
  const saved = await db(TABLE).where({ order_id: orderId }).first();
  const { posts, foreignChannel } = await readPostedOrder(strapi, orderId);
  if (foreignChannel) return;
  const first = posts.find((post) => post.part === 1)?.channelMessageId;
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId }, select: ["orderStatus"],
  });
  if (!order || signal?.aborted) return;
  const target = ACTIVE.includes(order.orderStatus) && Number.isSafeInteger(first) && first > 0 ? first : null;
  const pending = saved?.state === "pending";
  const recorded = pending || saved?.state === "pinned" ? Number(saved.message_id) : null;
  if (!pending && recorded === target) return;
  const messageId = recorded ?? target;
  const samePost = Number(saved?.message_id) === messageId;
  if (samePost && saved.missing) return;
  if (worker.pauseUntil > now()) {
    if (saved?.state === "pinned") {
      await db(TABLE).where({ order_id: orderId }).update({ state: "pending", message_id: messageId, missing: false });
    }
    return;
  }
  const retryCutoff = now() + (batch ? SWEEP_TOLERANCE_MS : 0);
  if (samePost && saved.retry_at > retryCutoff) return;

  const pin = messageId === target;
  const save = (state, { missing = false, retryAt = 0, pauseUntil = 0 } = {}) =>
    db(TABLE).insert({
      order_id: orderId, message_id: messageId, state, missing, retry_at: retryAt, pause_until: pauseUntil,
    }).onConflict("order_id").merge();
  if (!call) {
    const client = orderTelegramClient(strapi);
    const { channelId } = readOrderTelegramConfig(strapi);
    call = (method, payload) => client.call(method, { chat_id: channelId, ...payload });
  }
  let missing = false;
  await save("pending");
  if (signal?.aborted || worker.pauseUntil > now()) return;
  if (batch) batch.nextCall = now() + CALL_SPACING_MS;
  try {
    if (pin) await call("pinChatMessage", { message_id: messageId, disable_notification: true });
    else await call("unpinChatMessage", { message_id: messageId });
  } catch (error) {
    const { status, retryAfter, message } = error ?? {};
    const limited = Number.isSafeInteger(retryAfter) && retryAfter > 0;
    missing = status === 400 && /message(?: to (?:un)?pin)? not found|message_id_invalid/i.test(message);
    const unchanged = status === 400 && alreadyApplied(message, pin);
    if (limited || (!missing && !unchanged)) {
      strapi.log.warn("Order post pin failed" + (Number.isInteger(status) ? " HTTP " + status : ""));
      const denied = status >= 400 && status < 500 && status !== 408;
      if (!denied && !limited) return;
      if (batch && rightsDenied(status, message)) batch.denied = true;
      const retryAt = now() + (limited ? retryAfter * 1000 : RETRY_MS);
      if (limited) worker.pauseUntil = Math.max(worker.pauseUntil, retryAt);
      // A denial settles this attempt only. An earlier lost response is still unresolved.
      const previous = pin ? "unpinned" : "pinned";
      await save(denied && !pending ? previous : "pending", { retryAt, pauseUntil: limited ? retryAt : 0 });
      return;
    }
  }
  await save(pin && !missing ? "pinned" : "unpinned", { missing });
  // A different part one can replace the previous target. Release the old pin first.
  if (!pin && target) await apply(strapi, worker, orderId, { call, now, signal, batch });
};

const deferred = (strapi) => strapi.log.warn("Order post pin deferred");

const reconcileOrderPin = async (strapi, orderId, options = {}) => {
  try {
    if (!enabled(strapi) || options.signal?.aborted) return;
    const worker = workerFor(strapi);
    const key = String(orderId);
    const run = (worker.chains.get(key) ?? Promise.resolve())
      .then(() => apply(strapi, worker, orderId, options))
      .catch((error) => {
        if (!options.signal?.aborted || error?.name !== "AbortError") deferred(strapi);
      });
    worker.chains.set(key, run);
    await run;
    if (worker.chains.get(key) === run) worker.chains.delete(key);
  } catch {
    deferred(strapi);
  }
};

const sweep = async (strapi, { now = Date.now, signal, call, pause = delay }) => {
  if (!enabled(strapi)) return;
  const worker = workerFor(strapi);
  if (!(await worker.ready) || signal.aborted || worker.pauseUntil > now()) return;
  const rows = await strapi.db.connection(TABLE).whereIn("state", ["pinned", "pending"])
    .select("order_id", "message_id", "state");
  const recorded = new Map(rows.map((row) => [Number(row.order_id), row]));
  const active = await strapi.db.query(ORDER_UID).findMany({
    where: { orderStatus: { $in: ACTIVE } },
    select: ["id"],
    populate: {
      posts: {
        select: ["channelMessageId"],
        where: { part: 1, channelMessageId: { $notNull: true } },
        orderBy: { channelMessageId: "asc" },
      },
    },
    orderBy: { id: "asc" },
  });
  const pending = [];
  for (const { id, posts } of active) {
    if (!posts.length) continue;
    const row = recorded.get(id);
    if (row?.state !== "pinned" || Number(posts[0].channelMessageId) !== Number(row.message_id)) pending.push(id);
    recorded.delete(id);
  }
  const batch = { pause, nextCall: 0, denied: false };
  for (const id of [...pending, ...recorded.keys()]) {
    if (batch.denied || signal.aborted || worker.pauseUntil > now()) break;
    await reconcileOrderPin(strapi, id, { call, now, signal, batch });
  }
};

const startOrderPins = (strapi, { intervalMs = 60_000, ...options } = {}) => {
  const server = strapi.server?.httpServer;
  if (!server || !enabled(strapi)) return;
  if (schedulers.has(strapi)) return schedulers.get(strapi);
  const controller = new AbortController();
  const { signal } = controller;
  let interval, current;
  const tick = () => {
    if (signal.aborted) return;
    current ??= sweep(strapi, { ...options, signal })
      .catch(() => deferred(strapi))
      .finally(() => { current = null; });
    return current;
  };
  const listen = () => {
    interval = setInterval(tick, intervalMs);
    interval.unref();
    tick();
  };
  const scheduler = {
    tick,
    schedule: (orderId) => reconcileOrderPin(strapi, orderId, { ...options, signal }),
    async stop() {
      server.off("listening", listen);
      clearInterval(interval);
      controller.abort();
      await current;
      await Promise.all(workers.get(strapi)?.chains.values() ?? []);
      workers.delete(strapi);
      schedulers.delete(strapi);
    },
  };
  schedulers.set(strapi, scheduler);
  if (server.listening) listen();
  else server.once("listening", listen);
  return scheduler;
};

const stopOrderPins = (strapi) => schedulers.get(strapi)?.stop();

const queueOrderPin = async (strapi, orderId) => {
  const scheduler = schedulers.get(strapi);
  if (!scheduler) return;
  try {
    const run = () => scheduler.schedule(orderId);
    if (!strapi.db.inTransaction()) return await run();
    await strapi.db.transaction((context) => afterCommit(context, run));
  } catch {
    deferred(strapi);
  }
};

module.exports = { queueOrderPin, reconcileOrderPin, startOrderPins, stopOrderPins };
