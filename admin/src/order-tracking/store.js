"use strict";

const { RECIPIENT_FIELDS, deliveryRecipient } = require("../order-portal/recipient");
const { createHash } = require("node:crypto");
const { ORDER_UID, ACTIVE, STATUS, advancesTracking } = require("../api/order/utils/order-domain");

const TRACKING = "order_tracking";
const SHIPMENTS = "order_tracking_shipments";
const PUSH = "order_tracking_push";
const COMMANDS = "order_tracking_commands";
const INSTALL_LOCK = 815_200_404;
const POLL_MS = 15 * 60_000;
const SWEEP_MS = 24 * 60 * 60_000;

const trackingConfig = (strapi) => {
  const { mode, apiKey, verified } = strapi.config.get("order-tracking", {});
  if (typeof apiKey !== "string" || !apiKey.trim() ||
    !(mode === "dry-run" || (mode === "live" && verified === true))) return { mode: "off" };
  return { mode, apiKey: apiKey.trim() };
};

const ensureOrderTracking = (strapi) => strapi.db.connection.transaction(async (trx) => {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
  }
  const orders = strapi.db.metadata.get(ORDER_UID).tableName;
  const orderId = (table) => table.integer("order_id").notNullable().references("id").inTable(orders).onDelete("CASCADE");
  if (!(await trx.schema.hasTable(TRACKING))) {
    await trx.schema.createTable(TRACKING, (table) => {
      orderId(table);
      table.primary("order_id");
      table.integer("total").notNullable();
      table.integer("version").notNullable();
    });
  }
  if (!(await trx.schema.hasColumn(TRACKING, "poll_at"))) {
    await trx.schema.alterTable(TRACKING, (table) => {
      table.bigInteger("poll_at");
      table.text("status_stamp");
      table.text("pending_header");
    });
  }
  if (!(await trx.schema.hasColumn(TRACKING, "sweep_at"))) {
    await trx.schema.alterTable(TRACKING, (table) => {
      table.bigInteger("sweep_at");
    });
  }
  if (!(await trx.schema.hasColumn(TRACKING, "settled_at"))) {
    await trx.schema.alterTable(TRACKING, (table) => {
      table.bigInteger("settled_at");
    });
  }
  if (!(await trx.schema.hasColumn(TRACKING, "failed_for"))) {
    await trx.schema.alterTable(TRACKING, (table) => {
      table.string("failed_for", 64);
    });
  }
  if (!(await trx.schema.hasTable(SHIPMENTS))) {
    await trx.schema.createTable(SHIPMENTS, (table) => {
      orderId(table);
      table.integer("slot").notNullable();
      table.primary(["order_id", "slot"]);
      table.string("ttn", 14).notNullable().unique();
      table.text("carrier");
      table.string("confirmed_for", 64);
    });
  }
  if (!(await trx.schema.hasColumn(SHIPMENTS, "positions"))) {
    await trx.schema.alterTable(SHIPMENTS, (table) => {
      table.text("positions");
    });
  }
  if (!(await trx.schema.hasColumn(SHIPMENTS, "collected_for"))) {
    await trx.schema.alterTable(SHIPMENTS, (table) => {
      table.string("collected_for", 64);
    });
  }
  if (!(await trx.schema.hasTable(PUSH))) {
    await trx.schema.createTable(PUSH, (table) => {
      table.string("ttn", 14).primary();
      table.text("subscription_id").notNullable();
      table.boolean("removing").notNullable().defaultTo(false);
    });
  }
  for (const [column, add] of [
    ["code", (table) => table.string("code", 4)],
    ["code_at", (table) => table.bigInteger("code_at")],
  ]) {
    if (!(await trx.schema.hasColumn(PUSH, column))) await trx.schema.alterTable(PUSH, add);
  }
  if (!(await trx.schema.hasTable(COMMANDS))) {
    await trx.schema.createTable(COMMANDS, (table) => {
      orderId(table);
      table.bigInteger("message_id").primary();
      table.string("token", 12).unique();
      table.text("proposal");
      table.index("order_id");
    });
  }
});

const recipientKey = (order) => {
  const recipient = deliveryRecipient(order);
  return createHash("sha256").update(JSON.stringify(RECIPIENT_FIELDS.map((field) => recipient[field]))).digest("hex");
};

const statusStamp = ({ orderStatus, statusChangedAt }) =>
  JSON.stringify([orderStatus, statusChangedAt == null ? null : new Date(statusChangedAt)]);

const clearProposals = (trx, orderId) => trx(COMMANDS).where({ order_id: orderId })
  .whereNotNull("proposal").update({ token: null, proposal: null });

const invalidatePoll = async (trx, orderId) => {
  await trx(TRACKING).where({ order_id: orderId }).update({
    version: trx.raw("version + 1"), poll_at: null, sweep_at: null, settled_at: null, failed_for: null,
  });
  await clearProposals(trx, orderId);
};

const trackStatusChange = async (trx, orderId, previous, next, matchesPost) => {
  const tracking = trx(TRACKING).where({ order_id: orderId }).where("total", ">", 0);
  const row = await tracking.clone().first("status_stamp");
  if (!row) return;
  let keepPositions = true;
  if (previous.orderStatus === STATUS.cancelled && next.orderStatus !== STATUS.cancelled) {
    keepPositions = previous.originalItems == null && await matchesPost().catch(() => false);
    if (!keepPositions) await trx(SHIPMENTS).where({ order_id: orderId }).update({ positions: null });
  }
  const forward = advancesTracking(previous.orderStatus, next.orderStatus);
  const follow = forward && row.status_stamp === statusStamp(previous);
  await tracking.update({ status_stamp: follow ? statusStamp(next) : null, failed_for: null });
  await clearProposals(trx, orderId);
  return { keepPositions };
};

const freshEvidence = (carrier, key, now, interval = POLL_MS) =>
  carrier?.recipientKey === key && Number.isFinite(carrier.checkedAt) &&
  carrier.checkedAt <= now && now - carrier.checkedAt <= 2 * interval;

const expireProposals = async (db, now) => {
  let last = 0;
  for (;;) {
    const rows = await db(COMMANDS).whereNotNull("proposal").where("message_id", ">", last)
      .orderBy("message_id").limit(200).select("message_id", "proposal");
    if (!rows.length) return;
    const expired = rows.filter(({ proposal }) => JSON.parse(proposal).expires <= now);
    if (expired.length) {
      await db(COMMANDS).whereIn("message_id", expired.map((row) => row.message_id))
        .update({ token: null, proposal: null });
    }
    last = rows.at(-1).message_id;
  }
};

const trackingEvent = (strapi, messageId) =>
  strapi.db.connection(COMMANDS).where({ message_id: messageId }).first("message_id");

const trackingRows = (db) => db(TRACKING)
  .leftJoin(SHIPMENTS, TRACKING + ".order_id", SHIPMENTS + ".order_id")
  .select(TRACKING + ".order_id", "total", "version", "slot", "ttn", "carrier", "confirmed_for", "collected_for", "positions");

const readTracking = async (db, orderId, { includeState = false } = {}) => {
  const query = trackingRows(db).where(TRACKING + ".order_id", orderId).orderBy("slot");
  if (includeState) query.select("settled_at", "failed_for", "status_stamp");
  const rows = await query;
  return {
    ...(includeState && {
      settled: rows[0]?.settled_at != null, failedFor: rows[0]?.failed_for, stamp: rows[0]?.status_stamp,
    }),
    version: rows[0]?.version ?? 0,
    total: rows[0]?.total ?? 0,
    shipments: rows.filter((row) => row.slot != null).map((row) => ({
      slot: row.slot,
      ttn: row.ttn,
      carrier: JSON.parse(row.carrier),
      confirmedFor: row.confirmed_for,
      collectedFor: row.collected_for,
      positions: JSON.parse(row.positions),
    })),
  };
};

module.exports = {
  TRACKING, SHIPMENTS, PUSH, COMMANDS, RECIPIENT_FIELDS, ACTIVE, POLL_MS, SWEEP_MS, trackingConfig, ensureOrderTracking,
  recipientKey, statusStamp, trackStatusChange, invalidatePoll, freshEvidence, expireProposals, trackingEvent, trackingRows, readTracking,
};
