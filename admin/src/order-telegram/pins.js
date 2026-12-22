"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { STATUS } = require("./texts");

const TABLE = "order_telegram_pins";
const INSTALL_LOCK = 815_200_406;
const ACTIVE = [STATUS.processing, STATUS.confirmed, STATUS.shipped];
const RETRY_MS = 60_000;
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
    }).catch((error) => {
      workers.delete(strapi);
      throw error;
    });
    workers.set(strapi, worker);
  }
  return workers.get(strapi);
};

const alreadyApplied = (message, pin) =>
  /chat_not_modified|message is not modified/i.test(message) ||
  (pin ? /already pinned/i : /already unpinned|message is not pinned/i).test(message);

const apply = async (strapi, worker, orderId, { call, now = Date.now, signal }) => {
  await worker.ready;
  if (signal?.aborted || worker.pauseUntil > now()) return;
  const db = strapi.db.connection;
  const saved = await db(TABLE).where({ order_id: orderId }).first();
  const posts = await require("./posts").postsOf(strapi, orderId);
  const first = posts.find((post) => post.part === 1)?.channelMessageId;
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { id: orderId }, select: ["orderStatus"],
  });
  if (!order || signal?.aborted || worker.pauseUntil > now()) return;
  const target = ACTIVE.includes(order.orderStatus) && Number.isSafeInteger(first) && first > 0 ? first : null;
  const pinned = saved?.state === "pinned" ? Number(saved.message_id) : null;
  if (pinned === target) return;
  const messageId = pinned ?? target;
  if (Number(saved?.message_id) === messageId && (saved.missing || saved.retry_at > now())) return;

  const pin = pinned === null;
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
  try {
    if (pin) await call("pinChatMessage", { message_id: messageId, disable_notification: true });
    else await call("unpinChatMessage", { message_id: messageId });
  } catch (error) {
    const { status, retryAfter, message } = error ?? {};
    const limited = Number.isSafeInteger(retryAfter) && retryAfter > 0;
    missing = status === 400 && /message(?: to (?:un)?pin)? not found|message_id_invalid/i.test(message);
    const unchanged = status === 400 && alreadyApplied(message, pin);
    if (limited || (!missing && !unchanged)) {
      const retryAt = now() + (limited ? retryAfter * 1000 : RETRY_MS);
      if (limited) worker.pauseUntil = Math.max(worker.pauseUntil, retryAt);
      strapi.log.warn("Order post pin failed" + (Number.isInteger(status) ? " HTTP " + status : ""));
      await save(pin ? "unpinned" : "pinned", { retryAt, pauseUntil: limited ? retryAt : 0 });
      return;
    }
  }
  await save(pin && !missing ? "pinned" : "unpinned", { missing });
  // A different part one can replace the previous target. Release the old pin first.
  if (!pin && target) await apply(strapi, worker, orderId, { call, now, signal });
};

const deferred = (strapi) => strapi.log.warn("Order post pin deferred");

const reconcileOrderPin = async (strapi, orderId, options = {}) => {
  try {
    if (!enabled(strapi) || options.signal?.aborted) return;
    const worker = workerFor(strapi);
    const key = String(orderId);
    const run = (worker.chains.get(key) ?? Promise.resolve())
      .then(() => apply(strapi, worker, orderId, options))
      .catch(() => deferred(strapi));
    worker.chains.set(key, run);
    await run;
    if (worker.chains.get(key) === run) worker.chains.delete(key);
  } catch {
    deferred(strapi);
  }
};

const sweep = async (strapi, { now = Date.now, signal, call }) => {
  if (!enabled(strapi)) return;
  const worker = workerFor(strapi);
  await worker.ready;
  if (signal.aborted || worker.pauseUntil > now()) return;
  const rows = await strapi.db.connection(TABLE).where({ state: "pinned" }).select("order_id", "message_id");
  const pinned = new Map(rows.map((row) => [Number(row.order_id), Number(row.message_id)]));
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
    if (Number(posts[0].channelMessageId) !== pinned.get(id)) pending.push(id);
    pinned.delete(id);
  }
  for (const id of [...pending, ...pinned.keys()]) {
    if (signal.aborted || worker.pauseUntil > now()) break;
    await reconcileOrderPin(strapi, id, { call, now, signal });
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
    await strapi.db.transaction(({ onCommit }) => onCommit(run));
  } catch {
    deferred(strapi);
  }
};

module.exports = { queueOrderPin, reconcileOrderPin, startOrderPins, stopOrderPins };
