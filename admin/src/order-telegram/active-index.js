"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { buildActivePages, loadActiveOrders } = require("./active-pages");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { ACTIVE_LIST, TEXT_MAX } = require("./texts");

const TABLE = "order_telegram_active_index";
const INSTALL_LOCK = 815_200_405;
const REPAIR_MS = 15 * 60_000;
const CALL_SPACING_MS = 1100;

const ensureActiveIndex = (strapi) => strapi.db.connection.transaction(async (trx) => {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
  }
  if (await trx.schema.hasTable(TABLE)) return;
  await trx.schema.createTable(TABLE, (table) => {
    table.bigInteger("channel_id").primary();
    table.text("pages").notNullable().defaultTo("[]");
    table.string("owner", 36);
    table.bigInteger("available_at").notNullable().defaultTo(0);
  });
});

const enabled = (strapi) => {
  const config = readOrderTelegramConfig(strapi);
  return strapi.config.get("order-telegram.activeIndex") === true &&
    config.ready && /^-100[1-9]\d*$/.test(String(config.channelId));
};

// Only the lease holder may publish or save IDs. Never hold a transaction across a Bot API request.
const claim = async (strapi, channelId, timeoutMs, now) => {
  const db = strapi.db.connection;
  const channel = { channel_id: channelId };
  const owner = randomUUID();
  const lease = () => now() + timeoutMs + 60_000;
  await db(TABLE).insert(channel).onConflict("channel_id").ignore();
  const [row] = await db(TABLE).where(channel).where("available_at", "<=", now())
    .update({ owner, available_at: lease() }).returning("pages");
  if (!row) return null;
  const pages = JSON.parse(row.pages);
  const write = async (data) => {
    const updated = await db(TABLE).where({ ...channel, owner }).update(data);
    if (updated !== 1) throw new Error("Active list lease expired");
  };
  return {
    pages,
    renew: () => write({ available_at: lease() }),
    save: () => write({ pages: JSON.stringify(pages), available_at: lease() }),
    release: (retryAt) => write({ owner: null, available_at: retryAt }),
  };
};

const missing = (error) => error.status === 400 && /message(?: to edit| to pin)? not found|message_id_invalid/i.test(error.message);
const unchanged = (error) => error.status === 400 && /message is not modified/i.test(error.message);

const publish = async (lease, renderers, call, now) => {
  const { pages } = lease;
  const allocate = async (index) => {
    // An ambiguous send timeout can leave a spare heading, never a second list of orders.
    const sent = await call("sendMessage", { text: ACTIVE_LIST.placeholder, disable_notification: true });
    if (!Number.isSafeInteger(sent?.message_id) || sent.message_id <= 0) throw new Error("Invalid message ID");
    pages[index] = { id: sent.message_id };
    await lease.save();
  };
  const edit = async (index, text) => {
    const page = pages[index];
    const digest = createHash("sha256").update(text).digest("hex");
    const retired = index >= renderers.length;
    if (page.digest === digest && (retired || now() - page.checkedAt < REPAIR_MS)) return;
    if (text.length > TEXT_MAX) throw new Error("Active list page too long");
    try {
      await call("editMessageText", {
        message_id: page.id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (missing(error)) {
        pages[index] = null;
        await lease.save();
        return;
      }
      if (!unchanged(error)) throw error;
    }
    page.digest = digest;
    page.checkedAt = now();
    await lease.save();
  };

  for (let i = renderers.length; i < pages.length; i++) {
    if (pages[i]) await edit(i, ACTIVE_LIST.retired);
  }
  // A replacement ID can invalidate navigation on pages already processed.
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < renderers.length; i++) {
      if (!pages[i]) await allocate(i);
    }
    const ids = pages.map((page) => page?.id);
    for (let i = renderers.length - 1; i >= 0; i--) await edit(i, renderers[i](ids));
    if (pages.slice(0, renderers.length).includes(null)) continue;
    const first = pages[0];
    if (first.pinnedAt != null && now() - first.pinnedAt < REPAIR_MS) return;
    try {
      await call("pinChatMessage", { message_id: first.id, disable_notification: true });
    } catch (error) {
      if (missing(error)) {
        pages[0] = null;
        await lease.save();
        continue;
      }
      if (!unchanged(error) && !(error.status === 400 && /already pinned/i.test(error.message))) throw error;
    }
    first.pinnedAt = now();
    await lease.save();
    return;
  }
  throw new Error("Active list changed during repair");
};

const refreshActiveIndex = async (strapi, { now = Date.now, pause = delay, signal } = {}) => {
  if (!enabled(strapi) || signal?.aborted) return "off";
  const { channelId, timeoutMs } = readOrderTelegramConfig(strapi);
  const client = orderTelegramClient(strapi);
  const lease = await claim(strapi, channelId, timeoutMs, now);
  if (!lease) return "busy";
  let retryAt = 0;
  let nextCall = 0;
  const call = async (method, params) => {
    if (nextCall > now()) await pause(nextCall - now(), undefined, { signal });
    signal?.throwIfAborted();
    await lease.renew();
    signal?.throwIfAborted();
    nextCall = now() + CALL_SPACING_MS;
    return client.call(method, { chat_id: channelId, ...params });
  };
  try {
    const orders = await loadActiveOrders(strapi, now());
    await publish(lease, buildActivePages(channelId, orders), call, now);
    return "ok";
  } catch (error) {
    if (signal?.aborted && error.name === "AbortError") return "off";
    const seconds = Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0 ? error.retryAfter : 60;
    retryAt = now() + seconds * 1000;
    const status = Number.isInteger(error.status) ? " HTTP " + error.status : "";
    strapi.log.warn(`Active order list update failed${status}. Retrying after ${seconds}s.`);
    return "failed";
  } finally {
    await lease.release(retryAt);
  }
};

module.exports = { enabled, ensureActiveIndex, refreshActiveIndex };
