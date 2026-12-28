"use strict";

const {
  createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID,
} = require("node:crypto");
const { ORDER_UID, getTable, parseOrderItems, tableOf } = require("../api/order/utils/order-stock");
const { statusVersion } = require("../api/order/utils/order-commands");
const { ORDER_INCOMING_UID, ORDER_POST_UID } = require("./content-types");
const { parseComment } = require("./commands");
const { readOrderTelegramConfig } = require("./settings");

const RETENTION_MS = 24 * 60 * 60_000;
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;
const BATCH = 20;
const CLAIM_LOCK = 815_200_407;
const PAYMENT_KINDS = ["payment", "partial-refund"];

const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const scopeOf = ({ botToken, channelId, groupId }) =>
  hash([/^(\d+):/.exec(botToken)?.[1] ?? botToken, channelId, groupId]);

const codec = (strapi) => {
  const secret = strapi.config.get("admin.secrets.encryptionKey") || strapi.config.get("server.app.keys")?.[0];
  const key = hkdfSync("sha256", secret, "", "order-telegram-incoming-v1", 32);
  return {
    seal(event, data) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(event));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
    },
    open({ event_key: event, payload }) {
      const bytes = Buffer.from(payload, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(event));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    },
  };
};

const incoming = (strapi) => {
  const table = getTable(strapi, ORDER_INCOMING_UID, []);
  return (db = strapi.db.connection) => tableOf(db, table);
};

const retired = () => ({ owner: null, payload: null, expected: null, positions: null, expires_at: Date.now() + RETENTION_MS });
const exhausted = (strapi, count) => {
  if (count) strapi.log.error(`Incoming order comments expired or exhausted retries: ${count}`);
};

const pruneIncoming = async (strapi) => {
  const jobs = incoming(strapi);
  const expired = () => jobs().where("expires_at", "<=", Date.now()).orderBy("id").limit(100).select("id");
  await jobs().whereIn("id", expired().whereNull("payload")).delete();
  exhausted(strapi, await jobs().whereIn("id", expired().whereNotNull("payload"))
    .whereNotNull("payload").update(retired()));
};

class LostClaim extends Error {}
class UnlinkedPost extends LostClaim {}

const ingressError = () => new Error("Could not store or recover an incoming order comment");

const kindOf = (command) => {
  if (command?.type === "items" && command.kind === "add" && command.lines.length) return "addition";
  if (command?.type === "payment" && command.action === "refund" && command.amount !== null) return "partial-refund";
  return command?.type ?? "note";
};

const selectNext = (rows, target, now, { positionCount, parcelPositions }) => {
  const active = rows.filter((row) => row.owner && row.ready_at > now);
  const direct = rows.find((row) => row.id === target);
  const originals = new Set(rows.filter((row) => !row.is_edit).map((row) => row.message_id));
  if (active.length) {
    // Live statuses may supersede each other during authorization, but an original and its edit must serialize.
    if (!direct || direct.deferred || active.some((row) => row.deferred)) return;
    if (active.includes(direct)) return direct;
    if (direct.kind !== "status" || (direct.is_edit && originals.has(direct.message_id))) return;
    if (active.some((row) => row.kind !== "status" || (!direct.is_edit && row.message_id === direct.message_id))) return;
    return direct;
  }
  const pendingPositions = new Set();
  let pendingPayment = false;
  let pendingAddition = false;
  for (const row of rows) {
    const ready = row.ready_at <= now || row === direct;
    if (row.is_edit) {
      if (ready && !originals.has(row.message_id)) return row;
      continue;
    }
    const referenced = row.positions ?? parcelPositions?.get(row.id);
    const positions = typeof referenced === "string" ? JSON.parse(referenced) : referenced ?? [];
    const blocked = (pendingPayment && row.kind === "partial-refund") ||
      (pendingAddition && row.kind === "addition") ||
      positions.some((position) => pendingPositions.has(position) || (pendingAddition && position > positionCount));
    if (ready && !blocked) return row;
    if (PAYMENT_KINDS.includes(row.kind)) pendingPayment = true;
    if (row.kind === "addition") pendingAddition = true;
    if (row.kind === "items") {
      for (const position of positions) pendingPositions.add(position);
    }
  }
};

const createIncoming = (strapi, config, processComment) => {
  const db = strapi.db.connection;
  const jobs = incoming(strapi);
  const orders = getTable(strapi, ORDER_UID, ["orderStatus", "statusChangedAt", "statusCommentId", "cancelReason"]);
  const items = getTable(strapi, ORDER_UID, ["order", "originalItems"]);
  const posts = getTable(strapi, ORDER_POST_UID, ["channelMessageId", "threadMessageId"]);
  const link = strapi.db.metadata.get(ORDER_POST_UID).attributes.order.joinTable;
  const postKey = link.joinColumn.name;
  const orderKey = link.inverseJoinColumn.name;
  const links = (trx) => tableOf(trx, { name: link.name, schema: posts.schema });
  const scope = scopeOf(config);
  const { open, seal } = codec(strapi);

  const version = async (trx, id, receivedAt) => {
    const order = await tableOf(trx, orders).where({ id }).first(orders.columns);
    if (!order) throw ingressError();
    const expected = statusVersion(order);
    // A manual decision after receipt cannot be the version seen by the early command.
    if (receivedAt && !order.statusCommentId && expected.at > new Date(receivedAt).getTime()) expected.at = null;
    return JSON.stringify(expected);
  };

  const admit = (event) => db.transaction(async (trx) => {
    const { described, thread, isEdit, updateId } = event;
    const { messageId, editedAt, sentAt, text } = described;
    const now = new Date();
    const found = await tableOf(trx, posts).where(posts.columns.threadMessageId, thread)
      .forUpdate().select("id", posts.columns.channelMessageId).limit(2);
    if (found.length !== 1) return;
    const [post] = found;
    const channel = Number(post[posts.columns.channelMessageId]);
    if (!channel) return;
    const orderId = (await links(trx).where(postKey, post.id).first(orderKey))?.[orderKey] ?? null;
    const revision = isEdit ? [editedAt?.getTime(), updateId ?? hash(text)] : null;
    const keyFor = (edit) => hash([scope, post.id, channel, thread, messageId, edit]);
    const eventKey = keyFor(revision);
    if (isEdit) {
      // Serialize admission with the retry's final check for edits.
      await jobs(trx).where({ event_key: keyFor(null) }).whereIn("kind", PAYMENT_KINDS).forUpdate().first("id");
    }
    const command = parseComment(text);
    const data = { ...event, channel };
    if (command?.type === "tracking") {
      data.described = { ...described, text: "[tracking]" };
      data.tracking = command;
    }
    const positions = !isEdit && command?.type === "items" && command.kind !== "add"
      ? command.lines.map(({ position }) => position) : [];
    const [inserted] = await jobs(trx).insert({
      document_id: randomBytes(12).toString("hex"), event_key: eventKey, scope, post_id: post.id,
      order_id: orderId, message_id: messageId, update_id: updateId ?? null, is_edit: isEdit,
      event_at: (editedAt ?? sentAt)?.getTime() ?? 0, kind: kindOf(command),
      positions: positions.length ? JSON.stringify(positions) : null,
      expected: orderId ? await version(trx, orderId, now) : null,
      payload: seal(eventKey, data), deferred: !orderId, notified: false, denied: false,
      attempts: 0, ready_at: 0, expires_at: now.getTime() + RETENTION_MS,
      created_at: now, updated_at: now, published_at: now,
    }).onConflict("event_key").ignore().returning("id");
    const row = inserted ?? await jobs(trx).where({ event_key: eventKey }).whereNotNull("payload").first("id");
    return { orderId, id: row?.id };
  });

  const positionDependencies = async (trx, orderId, rows) => {
    const firstAdd = rows.findIndex((row) => !row.is_edit && row.kind === "addition");
    if (firstAdd < 0) return {};
    const later = rows.slice(firstAdd + 1).filter((row) => !row.is_edit);
    const parcelIds = later.filter((row) => row.kind === "tracking").map((row) => row.id);
    const parcelPositions = new Map();
    if (parcelIds.length) {
      const events = await jobs(trx).whereIn("id", parcelIds).select("id", "event_key", "payload");
      for (const event of events) {
        try {
          const positions = open(event).tracking?.positions;
          if (positions) parcelPositions.set(event.id, positions);
        } catch {
          // The normal attempt handles unreadable payloads without blocking other work.
        }
      }
    }
    if (!parcelPositions.size && !later.some((row) => row.positions)) return {};
    const order = await tableOf(trx, items).where({ id: orderId }).first(items.columns);
    // Removed lines keep their numbers. Additions append to the original list.
    const positionCount = parseOrderItems(order?.originalItems ?? order?.order)?.length ?? 0;
    return { positionCount, parcelPositions };
  };

  const claim = (orderId, target, followUp) => db.transaction(async (trx) => {
    if (strapi.db.dialect.client === "postgres") {
      await trx.raw("select pg_advisory_xact_lock(?, ?)", [CLAIM_LOCK, orderId]);
    }
    const now = Date.now();
    const pending = () => jobs(trx).where({ scope }).whereNotNull("payload")
      .whereIn("post_id", links(trx).where(orderKey, orderId).select(postKey))
      .where((q) => q.whereNull("order_id").orWhere("order_id", orderId));
    const rows = await pending().where("expires_at", ">", now).forUpdate()
      .orderBy(["event_at", "update_id", "message_id", "id"])
      .select("id", "kind", "positions", "owner", "message_id", "is_edit", "deferred", "ready_at");
    const dependencies = await positionDependencies(trx, orderId, rows);
    const next = selectNext(rows, target, now, dependencies);
    if (target && next?.id !== target) {
      await pending().where({ id: target }).whereNull("owner").update({ deferred: true });
    }
    if (!next || (followUp && !next.deferred)) return;
    const row = await jobs(trx).where({ id: next.id }).first();
    if (!row) return;
    if (row.attempts >= MAX_ATTEMPTS) {
      await jobs(trx).where({ id: row.id }).update(retired());
      return { exhausted: true };
    }
    const changes = {
      owner: randomUUID(), ready_at: now + LEASE_MS, order_id: orderId,
      attempts: row.attempts + 1, deferred: row.deferred || row.id !== target || row.attempts > 0,
    };
    if (!row.order_id) changes.expected = await version(trx, orderId, row.created_at);
    await jobs(trx).where({ id: row.id }).update(changes);
    return { ...row, ...changes };
  });

  const attempt = async (row) => {
    const { id, owner, order_id: orderId } = row;
    const owned = (trx) => jobs(trx).where({ id, owner });
    const event = open(row);
    event.expected = typeof row.expected === "string" ? JSON.parse(row.expected) : row.expected;
    const check = async (trx) => {
      const current = readOrderTelegramConfig(strapi);
      if (config.ready && (!current.ready || scopeOf(current) !== scope)) throw new LostClaim();
      const live = await owned(trx).forUpdate().first("ready_at", "expires_at");
      if (!live || live.ready_at <= Date.now() || live.expires_at <= Date.now()) throw new LostClaim();
      const post = await tableOf(trx, posts).where({
        id: row.post_id, [posts.columns.threadMessageId]: event.thread, [posts.columns.channelMessageId]: event.channel,
      }).whereIn("id", links(trx).where(orderKey, orderId).select(postKey)).first("id");
      if (!post) throw new UnlinkedPost();
    };
    let committed = false;
    const commit = async (work) => {
      let transaction;
      const result = await strapi.db.transaction(async ({ trx }) => {
        transaction = trx;
        await check(trx);
        const result = await work(trx);
        await owned(trx).delete();
        return result;
      });
      await transaction.executionPromise;
      committed = true;
      return result;
    };
    const context = {
      check, commit, refresh: row.deferred, denied: row.denied,
      editedOnRetry: async (trx) => row.attempts > 1 && Boolean(await jobs(trx)
        .where({ scope, post_id: row.post_id, message_id: row.message_id, is_edit: true }).first("id")),
      async deny() {
        if (!(await owned().where("ready_at", ">", Date.now()).update({ denied: true }))) throw new LostClaim();
      },
      notify: () => owned().where({ notified: false }).where("ready_at", ">", Date.now()).update({ notified: true }),
    };
    const { described } = event;
    for (const key of ["sentAt", "editedAt"]) if (described[key]) described[key] = new Date(described[key]);
    const outcome = await processComment(orderId, event, context);
    if (!committed) await owned().delete();
    return outcome;
  };

  const retry = async (row) => {
    const last = row.attempts >= MAX_ATTEMPTS || row.expires_at <= Date.now();
    const backoff = 5000 * 2 ** (row.attempts - 1);
    const count = await jobs().where({ id: row.id, owner: row.owner })
      .update(last ? retired() : { owner: null, deferred: true, ready_at: Date.now() + backoff });
    if (last) exhausted(strapi, count);
  };

  const drain = async (orderId, target, signal) => {
    let outcome;
    for (let n = 0; n < BATCH && !signal?.aborted; n++) {
      const row = await claim(orderId, outcome ? null : target, Boolean(outcome)).catch(() => { throw ingressError(); });
      if (!row) break;
      if (row.exhausted) {
        exhausted(strapi, 1);
        continue;
      }
      try {
        const result = await attempt(row);
        if (row.id === target) outcome = result;
      } catch (error) {
        if (error instanceof UnlinkedPost) {
          const count = await jobs().where({ id: row.id, owner: row.owner }).update(retired());
          if (count) strapi.log.error("Incoming order comment no longer matches its discussion");
          if (row.id === target) outcome = "ignored";
          continue;
        }
        if (error instanceof LostClaim) return outcome ?? "duplicate";
        await retry(row).catch(() => { throw ingressError(); });
        if (row.id === target) throw error;
        strapi.log.error("Incoming order comment recovery deferred");
      }
    }
    return outcome ?? "duplicate";
  };

  return {
    async submit(event) {
      const receipt = await admit(event).catch(() => { throw ingressError(); });
      if (!receipt?.orderId) return "ignored";
      if (!receipt.id) return "duplicate";
      return drain(receipt.orderId, receipt.id);
    },
    async recover(orderId, signal) {
      if (orderId) return drain(orderId, null, signal);
      const due = jobs().where({ scope }).whereNotNull("payload")
        .where("ready_at", "<=", Date.now()).where("expires_at", ">", Date.now()).select("post_id");
      const linked = await links(db).whereIn(postKey, due).distinct(orderKey).orderBy(orderKey).limit(BATCH);
      for (const row of linked) {
        if (signal?.aborted) break;
        await drain(row[orderKey], null, signal);
      }
    },
  };
};

module.exports = { createIncoming, LostClaim, pruneIncoming };
