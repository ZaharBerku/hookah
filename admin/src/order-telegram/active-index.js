"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { withOrderAccess } = require("../order-portal/types");
const { buildActivePages, loadActiveOrders, navigationTargets } = require("./active-pages");
const { orderTelegramClient, readOrderTelegramConfig } = require("./settings");
const { ACTIVE_LIST, TEXT_MAX } = require("./texts");

const TABLE = "order_telegram_active_index";
const INSTALL_LOCK = 815_200_405;
const REPAIR_MS = 15 * 60_000;
const CALL_SPACING_MS = 4000;
const PIN_RETRY_MS = 60_000;
const BATCH_CALLS = 12;

const ensureActiveIndex = (strapi) => strapi.db.connection.transaction(async (trx) => {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
  }
  if (!(await trx.schema.hasTable(TABLE))) {
    await trx.schema.createTable(TABLE, (table) => {
      table.bigInteger("channel_id").primary();
      table.text("pages").notNullable().defaultTo("[]");
      table.string("owner", 36);
      table.bigInteger("available_at").notNullable().defaultTo(0);
    });
  }
  if (!(await trx.schema.hasColumn(TABLE, "next_call_at"))) {
    await trx.schema.alterTable(TABLE, (table) => {
      table.bigInteger("next_call_at").notNullable().defaultTo(0);
      table.integer("next_page").notNullable().defaultTo(1);
    });
  }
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
    .update({ owner, available_at: lease() }).returning(["pages", "next_call_at", "next_page"]);
  if (!row) return null;
  const pages = JSON.parse(row.pages);
  const write = async (data) => {
    const updated = await db(TABLE).where({ ...channel, owner }).update(data);
    if (updated !== 1) throw new Error("Active list lease expired");
  };
  return {
    pages,
    nextCall: Number(row.next_call_at),
    nextPage: row.next_page,
    renew: () => write({ available_at: lease() }),
    save: () => write({ pages: JSON.stringify(pages), available_at: lease() }),
    release(retryAt) {
      return write({ owner: null, available_at: retryAt, next_call_at: this.nextCall, next_page: this.nextPage });
    },
  };
};

const missing = (error) => error.status === 400 && /message(?: to edit| to pin)? not found|message_id_invalid/i.test(error.message);
const unchanged = (error) => error.status === 400 && /message is not modified/i.test(error.message);
const digestOf = (text) => createHash("sha256").update(text).digest("hex");

const publish = async (lease, renderers, { call, now, full, log, signal }) => {
  const { pages } = lease;
  const ids = pages.map((page) => page?.id);
  const allocate = async (index) => {
    // An ambiguous send timeout can leave a spare heading, never a second list of orders.
    const sent = await call("sendMessage", { text: ACTIVE_LIST.placeholder, disable_notification: true });
    if (!Number.isSafeInteger(sent?.message_id) || sent.message_id <= 0) throw new Error("Invalid message ID");
    pages[index] = { id: sent.message_id };
    ids[index] = sent.message_id;
    await lease.save();
  };
  const edit = async (index, text) => {
    const page = pages[index];
    const digest = digestOf(text);
    const retired = index >= renderers.length;
    if (page.digest === digest && (retired || now() - page.checkedAt < REPAIR_MS)) return;
    if (text.length > TEXT_MAX) throw new Error("Active list page too long");
    try {
      await call("editMessageText", {
        message_id: page.id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (!unchanged(error)) throw error;
    }
    page.digest = digest;
    page.checkedAt = now();
    await lease.save();
  };

  const pin = async () => {
    const first = pages[0];
    if (first.pinnedAt != null || first.pinRetryAt > now()) return;
    try {
      await call("pinChatMessage", { message_id: first.id, disable_notification: true });
    } catch (error) {
      if (error.retryAfter || missing(error) || ![400, 403].includes(error.status)) throw error;
      if (error.status !== 400 || !/chat_not_modified|message is not modified|already pinned/i.test(error.message)) {
        signal?.throwIfAborted();
        first.pinRetryAt = now() + PIN_RETRY_MS;
        await lease.save();
        log.warn(`Active order list pin failed HTTP ${error.status}. Retrying after ${PIN_RETRY_MS / 1000}s.`);
        return;
      }
    }
    first.pinnedAt = now();
    delete first.pinRetryAt;
    await lease.save();
  };

  const replaced = new Set();
  const update = async (index, text) => {
    try {
      await edit(index, text);
      if (index === 0) await pin();
    } catch (error) {
      if (!missing(error)) throw error;
      pages[index] = null;
      await lease.save();
      if (replaced.has(index)) throw error;
      replaced.add(index);
    }
  };

  // Always publish the summary first, then resume the sweep even if earlier checks are due again.
  const resume = Math.min(lease.nextPage, renderers.length);
  let index = 0;
  while (index < renderers.length) {
    if (full()) return "pending";
    for (const target of navigationTargets(index, renderers.length)) {
      if (!pages[target]) await allocate(target);
    }
    await update(index, renderers[index](ids));
    if (!pages[index]) {
      // The previous page and the summary can link to the replaced ID.
      lease.nextPage = Math.max(1, index - 1);
      index = 0;
      continue;
    }
    if (index > 0) lease.nextPage = index + 1;
    index = lease.nextPage;
  }
  // A newer snapshot can change pages already covered by an earlier batch.
  for (let i = 1; i < resume; i++) {
    if (pages[i]?.digest !== digestOf(renderers[i](ids))) {
      lease.nextPage = i;
      return "pending";
    }
  }
  for (let i = renderers.length; i < pages.length; i++) {
    if (full()) return "pending";
    if (pages[i]) await update(i, ACTIVE_LIST.retired);
  }
  lease.nextPage = 1;
  return "ok";
};

const refreshActiveIndex = async (strapi, { now = Date.now, pause = delay, signal } = {}) => {
  if (!enabled(strapi) || signal?.aborted) return "off";
  const { channelId, timeoutMs } = readOrderTelegramConfig(strapi);
  const client = orderTelegramClient(strapi);
  const lease = await claim(strapi, channelId, timeoutMs, now);
  if (!lease) return "busy";
  let retryAt = 0;
  let calls = 0;
  const call = async (method, params) => {
    if (lease.nextCall > now()) await pause(lease.nextCall - now(), undefined, { signal });
    signal?.throwIfAborted();
    await lease.renew();
    signal?.throwIfAborted();
    calls++;
    lease.nextCall = now() + CALL_SPACING_MS;
    return client.call(method, { chat_id: channelId, ...params });
  };
  try {
    const orders = await withOrderAccess(() => loadActiveOrders(strapi, now()));
    return await publish(lease, buildActivePages(channelId, orders), {
      call, now, full: () => calls >= BATCH_CALLS, log: strapi.log, signal,
    });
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
