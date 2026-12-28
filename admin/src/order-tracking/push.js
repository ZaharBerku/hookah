"use strict";

const { afterCommit } = require("../database/transaction");

const { ORDER_UID, runLockedOrder } = require("../api/order/utils/order-stock");
const { ACTIVE, PUSH, SHIPMENTS, TRACKING, trackingConfig } = require("./store");

const BASE = "https://api.novapost.com/v.1.0";
const SUBSCRIBERS = "/tracking-push/subscribers";
const MAX_BYTES = 2 * 1024 * 1024;
const TOKEN_MS = 45 * 60_000;
const states = new WeakMap();

const pushState = (strapi) => {
  let state = states.get(strapi);
  if (!state) states.set(strapi, (state = { queued: new Set() }));
  return state;
};

const startPush = (strapi) => {
  if (states.get(strapi)?.stopped) states.delete(strapi);
};

const stopPush = (strapi) => {
  const state = pushState(strapi);
  state.stopped = true;
  state.pending = null;
  return Promise.all([state.current, ...state.queued]);
};

const pushConfig = (strapi) => {
  const { mode, apiKey } = trackingConfig(strapi);
  const secret = String(strapi.config.get("order-tracking", {}).webhookSecret ?? "").trim();
  const publicUrl = String(strapi.config.get("order-telegram.publicUrl", "") ?? "").trim();
  if (mode !== "live" || !/^[A-Za-z0-9]{32,600}$/.test(secret) ||
    !/^https:\/\/[^/?#\s]+[^?#\s]*$/i.test(publicUrl) || !URL.canParse(publicUrl)) return { enabled: false };
  const url = publicUrl.replace(/\/+$/, "") + "/api/order-tracking/webhook";
  return { enabled: true, apiKey, secret, url };
};

const UNCLEAR = "?";

const notifiedCodes = async (strapi, db, numbers) => {
  if (!numbers.length || !pushConfig(strapi).enabled) return new Map();
  const rows = await db(PUSH).whereIn("ttn", numbers).where({ removing: false }).whereNotNull("code").select("ttn", "code");
  return new Map(rows.map(({ ttn, code }) => [ttn, code]));
};

// Clearing poll_at under the order lock discards a carrier answer requested before this notification.
const recordNotification = async (strapi, ttn, { code, at }) => {
  const shipment = await strapi.db.connection(SHIPMENTS).where({ ttn }).first("order_id");
  if (!shipment) return;
  await runLockedOrder(strapi, shipment.order_id, async ({ trx }) => {
    const row = await trx(PUSH).where({ ttn }).first("code", "code_at");
    const known = row?.code_at == null ? -Infinity : Number(row.code_at);
    const dated = Number.isFinite(at);
    if (row && dated && (at < known || (at === known && code === row.code))) return;
    const clear = dated && at > known && /^\d{1,4}$/.test(code);
    await trx(PUSH).where({ ttn }).update({ code: clear ? code : UNCLEAR, code_at: dated ? at : row?.code_at ?? null });
    await trx(TRACKING).where({ order_id: shipment.order_id }).update({ settled_at: null, poll_at: null });
  });
};

const request = async (state, { fetchImpl = fetch, signal }, path, method, jwt, body) => {
  // Shutdown blocks the next request but lets an in-flight confirmation reach the database.
  if (state.stopped) throw new Error("Push stopped");
  const timeout = AbortSignal.timeout(10_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  combined.throwIfAborted();
  const headers = {};
  if (jwt) headers.Authorization = jwt;
  if (body) headers["content-type"] = "application/json";
  const response = await fetchImpl(BASE + path, {
    method, headers, body: JSON.stringify(body), signal: combined, redirect: "error", cache: "no-store",
  });
  const { status } = response;
  const missedAdd = status === 400 && method === "POST" && path.endsWith("/numbers");
  if (method === "PUT" || (!response.ok && !missedAdd)) {
    await response.body?.cancel();
    return { status };
  }
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("Push response too large");
  }
  const parts = [];
  let size = 0;
  if (response.body) {
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > MAX_BYTES) throw new Error("Push response too large");
      parts.push(part);
    }
  }
  combined.throwIfAborted();
  return { status, data: size ? JSON.parse(Buffer.concat(parts).toString("utf8")) : null };
};

const client = (state, { apiKey }, options) => async (path, method = "GET", body) => {
  const { now = Date.now } = options;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!state.jwt || now() >= state.expires) {
      const auth = await request(state, options, "/clients/authorization?apiKey=" + encodeURIComponent(apiKey), "GET");
      if (auth.status !== 200 || typeof auth.data?.jwt !== "string" || !auth.data.jwt.trim()) {
        throw new Error("Push authorization failed");
      }
      state.jwt = auth.data.jwt;
      state.expires = now() + TOKEN_MS;
    }
    const response = await request(state, options, path, method, state.jwt, body);
    if (response.status !== 401) return response;
    state.jwt = null;
  }
  throw new Error("Push authorization rejected");
};

const subscription = (id) => {
  if (!(Number.isSafeInteger(id) || (typeof id === "string" && id.trim() && !/^\.{1,2}$/.test(id)))) {
    throw new Error("Invalid push subscriber");
  }
  return { id: String(id), path: SUBSCRIBERS + "/" + encodeURIComponent(id) };
};

const ensureSubscription = async (call, { url, secret }, db) => {
  const body = {
    type: "numbers", url, isActive: true, contentType: "application/json",
    secretToken: secret, secretTokenHeaderName: "X-NP-Key",
  };
  for (let page = 1; page <= 20; page++) {
    const { status, data } = await call(SUBSCRIBERS + "?page=" + page);
    if (status !== 200 || !Array.isArray(data?.items)) throw new Error("Push lookup failed");
    if (data.items.some((item) => typeof item?.type !== "string" ||
      (item.type === "numbers" && typeof item.url !== "string"))) {
      throw new Error("Invalid push subscription list");
    }
    const match = data.items.find((item) => item.type === "numbers" && item.url.replace(/\/+$/, "") === url);
    if (match) {
      const found = subscription(match.id);
      const update = await call(found.path, "PUT", body);
      if (update.status === 404) await db(PUSH).update({ code: null, code_at: null });
      if (update.status < 200 || update.status >= 300) throw new Error("Push update failed");
      return found;
    }
    if (!Number.isInteger(data.last_page) || data.last_page < 0) throw new Error("Invalid push page");
    if (page >= data.last_page) {
      // Creation can succeed even if its response is lost.
      await db(PUSH).delete();
      const created = await call(SUBSCRIBERS, "POST", body);
      if (created.status !== 201) throw new Error("Push creation failed");
      return subscription(created.data?.id);
    }
  }
  throw new Error("Push lookup incomplete");
};

const desiredNumbers = async (strapi) => {
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_UID);
  return strapi.db.connection(SHIPMENTS)
    .join(TRACKING, TRACKING + ".order_id", SHIPMENTS + ".order_id")
    .join(tableName, tableName + ".id", TRACKING + ".order_id")
    .whereIn(tableName + "." + attributes.orderStatus.columnName, ACTIVE)
    .where(TRACKING + ".total", ">", 0).orderBy(SHIPMENTS + ".ttn").pluck(SHIPMENTS + ".ttn");
};

const saveAdded = async (db, numbers, { status, data }, counters, subscriptionId) => {
  if (![200, 400].includes(status) || !Array.isArray(data?.addedNumbers) || !Array.isArray(data.missedNumbers)) {
    throw new Error("Push addition failed");
  }
  const confirmed = new Set(data.addedNumbers.map((value) => typeof value === "number" ? String(value) : value));
  const added = numbers.filter((ttn) => confirmed.has(ttn));
  if (added.length) {
    const confirmation = { subscription_id: subscriptionId, removing: false, code: null, code_at: null };
    await db(PUSH).insert(added.map((ttn) => ({ ttn, ...confirmation }))).onConflict("ttn").merge(confirmation);
  }
  counters.added += added.length;
  counters.missed += numbers.length - added.length;
};

const saveRemoved = async (db, numbers, { status, data }, counters, subscriptionId) => {
  if (status !== 200 || !["success", "partial_success"].includes(data?.status)) {
    throw new Error("Push removal failed");
  }
  await db(PUSH).where({ subscription_id: subscriptionId }).whereIn("ttn", numbers).delete();
  counters.removed += numbers.length;
};

const synchronize = async (strapi, state, options, counters) => {
  const config = pushConfig(strapi);
  if (state.stopped || !config.enabled || options.signal?.aborted) return;
  const call = client(state, config, options);
  const db = strapi.db.connection;
  if (!state.subscription) {
    const found = await ensureSubscription(call, config, db);
    await db(PUSH).whereNot("subscription_id", found.id).delete();
    state.subscription = found;
  }
  const { id, path } = state.subscription;
  const desired = new Set(await desiredNumbers(strapi));
  const recorded = await db(PUSH).where({ subscription_id: id }).orderBy("ttn").select("ttn", "removing");
  const confirmed = new Set(recorded.filter((row) => !row.removing).map((row) => row.ttn));
  const add = [...desired].filter((ttn) => !confirmed.has(ttn));
  const remove = recorded.map((row) => row.ttn).filter((ttn) => !desired.has(ttn));
  for (const [method, changes, save] of [["POST", add, saveAdded], ["DELETE", remove, saveRemoved]]) {
    for (let i = 0; i < changes.length; i += 100) {
      if (state.stopped || options.signal?.aborted) return;
      const numbers = changes.slice(i, i + 100);
      if (method === "DELETE") {
        await db(PUSH).where({ subscription_id: id }).whereIn("ttn", numbers).update({ removing: true });
      }
      const response = await call(path + "/numbers", method, { numbers });
      if (response.status === 404) {
        await db(PUSH).where({ subscription_id: id }).update({ code: null, code_at: null });
        state.subscription = null;
        counters.failed++;
        return;
      }
      try {
        await save(db, numbers, response, counters, id);
      } catch {
        counters.failed++;
      }
    }
  }
};

const syncPush = (strapi, options = {}) => {
  const state = pushState(strapi);
  if (state.current) {
    if (!state.stopped) state.pending = options;
    return state.current;
  }
  state.current = (async () => {
    const counters = { added: 0, missed: 0, removed: 0, failed: 0 };
    do {
      state.pending = null;
      try {
        await synchronize(strapi, state, options, counters);
      } catch {
        counters.failed++;
      }
      options = state.pending;
    } while (options);
    state.current = null;
    return counters;
  })();
  return state.current;
};

const logPush = (strapi, { added, missed, removed, failed } = {}) => {
  if (added || missed || removed || failed) {
    strapi.log.info("Order tracking push " + JSON.stringify({ added, missed, removed, failed }));
  }
};

const queuePushSync = (strapi) => {
  const failed = () => strapi.log.warn("Order tracking push deferred");
  try {
    const runner = strapi.orderTrackingPushRunner;
    if ((!runner && process.env.NODE_ENV === "test") || !pushConfig(strapi).enabled) return;
    const state = pushState(strapi);
    if (state.stopped) return;
    const run = () => {
      if (state.stopped) return;
      const job = Promise.resolve()
        .then(() => state.stopped ? undefined : (runner ?? syncPush)(strapi))
        .then((counters) => logPush(strapi, counters))
        .catch(failed)
        .finally(() => state.queued.delete(job));
      state.queued.add(job);
    };
    if (!strapi.db.inTransaction()) return run();
    strapi.db.transaction((context) => afterCommit(context, run)).catch(failed);
  } catch {
    failed();
  }
};

module.exports = {
  startPush, stopPush, pushConfig, syncPush, queuePushSync, logPush, notifiedCodes, recordNotification,
};
