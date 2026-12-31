"use strict";

const {
  createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID,
} = require("node:crypto");
const { ORDER_UID, getTable, tableOf } = require("../api/order/utils/order-stock");
const { decisionQueries, messageKey, newerMessage, newerPaymentWhere, statusVersion } = require("../api/order/utils/order-decisions");
const { COMMANDS, SHIPMENTS, TRACKING, statusStamp, trackingConfig } = require("../order-tracking/store");
const { ORDER_CHANGE_UID, ORDER_COMMENT_UID, ORDER_INCOMING_UID, ORDER_POST_UID } = require("./content-types");
const { inPostChannel } = require("./post-tables");
const { COMMAND_SYNTAX, requiredSyntax, classifyComment } = require("./commands");
const { PAYMENT_KINDS, kindOf, commandFacts, orderPositions, selectNext, editedBeforeClaim } = require("./incoming-policy");
const { exhaustedAttempts, nextAttempt, retryAt } = require("./incoming-retries");
const { readOrderTelegramConfig } = require("./settings");

const RETENTION_MS = 24 * 60 * 60_000;
const LEASE_MS = 60_000;
const BATCH = 20;
const CLAIM_LOCK = 815_200_407;
const ADMISSION_LOCK = 815_200_408;
const EVENT_ORDER = ["event_at", "update_id", "message_id", "id"];

const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const scopeOf = ({ botToken, channelId, groupId }) =>
  hash([/^(\d+):/.exec(botToken)?.[1] ?? botToken, channelId, groupId]);

const commandKey = (message, { anonymous, authorId, media, sentAt }, command) => {
  const sender = anonymous ? message.sender_chat?.id : authorId;
  if (!Number.isSafeInteger(sender) || !sentAt) return;
  const content = media && message[media];
  const attachment = Array.isArray(content) ? content.at(-1) : content;
  const file = attachment?.file_unique_id ?? attachment?.file_id;
  if (media && !file) return;
  return hash([message.from?.id, message.sender_chat?.id, anonymous, sentAt, media, file,
    message.text, message.caption, command]);
};

function maskCommand(event, command) {
  event.minimum = requiredSyntax(event);
  event.described = { ...event.described, text: "[tracking]" };
  if (command?.type === "tracking") event.tracking = command;
  else if (command?.refundKind) event.refundChoice = command;
  else if (command) event.rejection = command;
}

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
const exhausted = (strapi, orderId, reason) => {
  strapi.log.error(`Order ${orderId ?? "unbound"} incoming comment ${reason}`);
};

const pruneIncoming = async (strapi) => {
  const jobs = incoming(strapi);
  const expired = () => jobs().where("expires_at", "<=", Date.now()).orderBy("id").limit(100).select("id");
  await jobs().whereIn("id", expired().whereNull("payload")).delete();
  const rows = await jobs().whereIn("id", expired().whereNotNull("payload"))
    .whereNotNull("payload").update(retired()).returning("order_id");
  if (rows.length) {
    const ids = new Set(rows.map((row) => row.order_id ?? "unbound"));
    strapi.log.error(`Incoming order comments expired: ${rows.length} (orders: ${[...ids].join(", ")})`);
  }
};

class LostClaim extends Error {}
class UnlinkedPost extends LostClaim {}

const ingressError = () => new Error("Could not store or recover an incoming order comment");

const firstMessageId = (rows) => rows.map((row) => row.message_id).reduce((a, b) => newerMessage(a, b) ? b : a);
const expectedVersion = (row) => typeof row.expected === "string" ? JSON.parse(row.expected) : row.expected;

const loadConfirmationPositions = async (trx, orderId, commands) => {
  const confirmations = [...commands.values()].filter(({ kind }) => kind === "confirm");
  if (!confirmations.length) return;
  const proposals = await trx(COMMANDS).where({ order_id: orderId })
    .whereIn("token", confirmations.map(({ token }) => token)).select("token", "proposal");
  const positions = new Map(proposals.map(({ token, proposal }) => [token, JSON.parse(proposal)?.command?.positions]));
  for (const command of confirmations) command.positions = positions.get(command.token);
};

const createIncoming = (strapi, config, processComment, notifyExhausted) => {
  const db = strapi.db.connection;
  const jobs = incoming(strapi);
  const orders = getTable(strapi, ORDER_UID, ["orderStatus", "statusChangedAt", "statusCommentId", "cancelReason"]);
  const dependencyFields = getTable(strapi, ORDER_UID, [
    ...Object.keys(orders.columns), "updatedAt", "paid", "refund", "order", "originalItems",
  ]);
  const posts = getTable(strapi, ORDER_POST_UID, ["channelId", "channelMessageId", "threadMessageId"]);
  const scopedPosts = (trx) => inPostChannel(tableOf(trx, posts), posts.columns.channelId, config.channelId);
  const comments = (trx) => strapi.db.queryBuilder(ORDER_COMMENT_UID).transacting(trx);
  const link = strapi.db.metadata.get(ORDER_POST_UID).attributes.order.joinTable;
  const postKey = link.joinColumn.name;
  const orderKey = link.inverseJoinColumn.name;
  const links = (trx) => tableOf(trx, { name: link.name, schema: posts.schema });
  const scope = scopeOf(config);
  const { open, seal } = codec(strapi);
  const keyFor = (postId, { channel, thread, described }, edit) =>
    hash([scope, postId, channel, thread, described.messageId, edit]);

  // An older edit can interrupt a pending status even if its payload has already expired.
  const latestEdit = (trx, postId, messageId) => jobs(trx)
    .where({ scope, post_id: postId, message_id: messageId, is_edit: true })
    .orderBy("event_at", "desc").orderBy("update_id", "desc").orderBy("id", "desc")
    .first("id", "event_at", "update_id", "event_key", "expires_at", trx.raw("payload is not null as live"),
      trx.raw("max(case when kind = 'status' then 0 else 1 end) over () as interrupted"));

  const revisionOf = (edit) => edit && ({
    id: edit.id, at: Number(edit.event_at), updateId: edit.update_id == null ? null : Number(edit.update_id),
    key: edit.update_id == null ? edit.event_key : undefined,
  });

  const requiredRevision = (original, latest) => {
    if (!original || latest?.at > original.at) return latest;
    if (!latest || latest.at < original.at) return original;
    if (latest.updateId != null && original.updateId != null) return latest.updateId > original.updateId ? latest : original;
    return latest.id > original.id ? latest : original;
  };

  const hasRequiredEdit = (postId, event, { editedAt, state, text }, edit) => {
    if (!edit) return true;
    if (editedAt !== edit.at) return editedAt > edit.at;
    if (edit.updateId == null) return keyFor(postId, event, [editedAt, hash(text)]) === edit.key;
    return state?.updateId != null && state.updateId >= Number(edit.updateId);
  };

  const version = async (trx, id, receivedAt) => {
    const order = await tableOf(trx, orders).where({ id }).first(orders.columns);
    if (!order) throw ingressError();
    return JSON.stringify(statusVersion(order, receivedAt));
  };

  const matchesOriginal = async (trx, postId, orderId, event, key) => {
    if (!key) return false;
    const row = await jobs(trx).where({ event_key: keyFor(postId, event, null), is_edit: false })
      .whereNotNull("payload").where("expires_at", ">", Date.now()).first("order_id", "event_key", "payload");
    if (!row || (row.order_id && row.order_id !== orderId)) return false;
    try {
      const original = open(row);
      return !original.priorEdit && !original.requiredEdit && original.commandKey === key;
    } catch {
      return false;
    }
  };

  const admit = (event, message) => db.transaction(async (trx) => {
    const { described, thread, isEdit, updateId } = event;
    const { messageId, editedAt, sentAt, text } = described;
    const now = new Date();
    // Serialize even the first insert. A command may hold the inbox while an order decision needs the post.
    if (strapi.db.dialect.client === "postgres") {
      await trx.raw("select pg_advisory_xact_lock(?, hashtext(?))", [ADMISSION_LOCK, `${scope}:${messageId}`]);
    }
    await jobs(trx).where({ scope, message_id: messageId }).whereNotNull("payload")
      .orderBy(EVENT_ORDER).forUpdate().select("id");
    const found = await scopedPosts(trx).where(posts.columns.threadMessageId, thread)
      .forUpdate().select("id", posts.columns.channelMessageId).limit(2);
    if (found.length > 1) return { ambiguous: true };
    if (!found.length) return;
    const [post] = found;
    const channel = Number(post[posts.columns.channelMessageId]);
    if (!channel) return;
    const orderId = (await links(trx).where(postKey, post.id).first(orderKey))?.[orderKey] ?? null;
    const revision = isEdit ? [editedAt?.getTime(), updateId ?? hash(text)] : null;
    const data = { ...event, channel, syntax: COMMAND_SYNTAX, minimum: requiredSyntax(event) };
    const eventKey = keyFor(post.id, data, revision);
    const { command, masked } = classifyComment(text);
    if (command) {
      const key = commandKey(message, described, command);
      const edit = await latestEdit(trx, post.id, messageId);
      if (isEdit) {
        if (await matchesOriginal(trx, post.id, orderId, data, key)) {
          // Keep the edit order for correctable statuses without advancing the business decision.
          if (command.type === "status") data.unchangedStatus = true;
          else if (!edit) return { orderId };
        }
      } else {
        // The original can outlive both the correction and its retired row.
        data.commandKey = key;
        if (command.type === "status" && !edit?.interrupted) data.requiredEdit = revisionOf(edit);
        else if (edit) data.priorEdit = true;
      }
    }
    if (masked) maskCommand(data, command);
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
    return { orderId, id: row?.id, inserted: Boolean(inserted) };
  });

  const dependenciesOf = async (trx, orderId, rows, now) => {
    if (rows.length < 2) return {};
    const first = rows[0];
    if (!first.is_edit && first.ready_at <= now && !(first.kind === "status" && editedBeforeClaim(first, rows))) return {};
    const commands = new Map();
    const itemCommand = (row) => row.kind === "items" || row.kind === "addition";
    const items = rows.filter((row) => !row.is_edit && itemCommand(row));
    const needsItems = items.length > 1 ||
      (items.length === 1 && rows.some((row) => row.kind === "tracking" || row.kind === "partial-refund"));
    const needed = rows.filter((row) => row.kind === "status" || (!row.is_edit && (
      row.kind === "tracking" || PAYMENT_KINDS.includes(row.kind) || (needsItems && itemCommand(row))
    )));
    if (needed.length) {
      const ids = needed.map((row) => row.id);
      const events = await jobs(trx).whereIn("id", ids).select("id", "event_key", "payload", "expected", "order_id", "created_at");
      for (const event of events) {
        try {
          const input = open(event);
          const command = commandFacts(input);
          command.minimum = requiredSyntax(input);
          if (command.removals) {
            if (event.order_id) command.expected = expectedVersion(event);
            else command.receivedAt = event.created_at;
          }
          commands.set(event.id, command);
        } catch {
          // The normal attempt handles unreadable payloads without blocking other work.
        }
      }
    }
    const dependencies = { commands };
    if (needsItems) await loadConfirmationPositions(trx, orderId, commands);
    const changes = items.filter((row) => commands.get(row.id)?.changesItems);
    const removals = changes.filter((row) => commands.get(row.id).removals);
    if (removals.length && removals.length < changes.length) {
      const queries = decisionQueries(orderId, firstMessageId(removals), true);
      dependencies.cancellationHistory = {
        cancelling: true,
        comments: await comments(trx).init(queries.comments).execute(),
        change: await strapi.db.queryBuilder(ORDER_CHANGE_UID).transacting(trx).init(queries.change).first().execute(),
      };
    }
    const slots = new Set();
    for (const { slot } of commands.values()) {
      if (slot) slots.add(slot);
    }
    if (slots.size) {
      const shipments = await trx(SHIPMENTS).where({ order_id: orderId }).whereIn("slot", [...slots])
        .select("slot", trx.raw("positions is not null as positioned, carrier is not null as observed"));
      dependencies.shipments = new Map(shipments.map((row) => [row.slot, row]));
      dependencies.liveTracking = trackingConfig(strapi).mode === "live";
    }
    const payments = rows.filter((row) => !row.is_edit && PAYMENT_KINDS.includes(row.kind));
    if (payments.length > 1 && payments.some((row) => ["refund", "unrefund"].includes(commands.get(row.id)?.action))) {
      const latest = await comments(trx).where(newerPaymentWhere(orderId, firstMessageId(payments)))
        .select("messageId").orderBy({ messageId: "desc" }).first().execute();
      if (latest) dependencies.latestPaymentId = latest.messageId;
    }
    const hasStatus = rows.some((row) => row.kind === "status");
    const waiting = rows.filter((row) => !row.is_edit && row.ready_at > now &&
      (row.kind === "status" || commands.get(row.id)?.changesItems || commands.get(row.id)?.minimum > 1))
      .map((row) => row.message_id);
    if (!waiting.length && !needsItems && !hasStatus && !rows.some((row) => row.kind === "addition")) return dependencies;
    const query = tableOf(trx, dependencyFields).where({ id: orderId });
    if (hasStatus && rows.some((row) => commands.get(row.id)?.kind === "resume")) {
      query.leftJoin(TRACKING, `${TRACKING}.order_id`, `${dependencyFields.name}.id`).select({
        trackingTotal: "total", trackingStamp: "status_stamp",
      });
    }
    const order = await query.first(dependencyFields.columns);
    dependencies.trackingPaused = order?.trackingTotal > 0 && order.trackingStamp !== statusStamp(order);
    if (waiting.length) {
      if (order?.statusCommentId) waiting.push(order.statusCommentId);
      const saved = await comments(trx).where({ order: { id: orderId }, messageId: { $in: waiting } })
        .select(["messageId", "sentAt", "editedAt", "text", "statusSet", "commandState"]).execute();
      dependencies.comments = new Map(saved.map((comment) => [messageKey(comment.messageId), comment]));
    }
    return { ...dependencies, order, ...orderPositions(order) };
  };

  const dueOrders = () => {
    const now = Date.now();
    const due = jobs().where({ scope }).whereNotNull("payload")
      .where("ready_at", "<=", now).where("expires_at", ">", now)
      .select("post_id", "updated_at", { bound_order: "order_id" }).as("due");
    return links(db).join(due, postKey, "due.post_id")
      .where((q) => q.whereNull("due.bound_order").orWhereColumn("due.bound_order", orderKey))
      .groupBy(orderKey).select(orderKey).min({ last_visit: "due.updated_at" })
      .orderBy(["last_visit", orderKey]).limit(BATCH);
  };

  const claim = (orderId, { target, followUp, visit }) => db.transaction(async (trx) => {
    if (strapi.db.dialect.client === "postgres") {
      await trx.raw("select pg_advisory_xact_lock(?, ?)", [CLAIM_LOCK, orderId]);
    }
    const now = Date.now();
    const pending = () => jobs(trx).where({ scope }).whereNotNull("payload")
      .whereIn("post_id", links(trx).where(orderKey, orderId).select(postKey))
      .where((q) => q.whereNull("order_id").orWhere("order_id", orderId));
    const rows = await pending().where("expires_at", ">", now).forUpdate()
      .orderBy(EVENT_ORDER)
      .select("id", "kind", "positions", "owner", "message_id", "is_edit", "deferred", "ready_at", "denied");
    if (visit && rows.length) {
      // Move visited orders behind unvisited work even when every due row is blocked.
      await pending().where("ready_at", "<=", now).where("expires_at", ">", now).update({ updated_at: new Date(now) });
    }
    const dependencies = await dependenciesOf(trx, orderId, rows, now);
    const next = selectNext(rows, target, now, dependencies);
    if (target && next?.id !== target) {
      await pending().where({ id: target }).whereNull("owner").update({ deferred: true });
    }
    if (!next || (followUp && !next.deferred)) return;
    const row = await jobs(trx).where({ id: next.id }).first();
    if (!row) return;
    if (exhaustedAttempts(row)) {
      await jobs(trx).where({ id: row.id }).update(retired());
      return { ...row, exhausted: true };
    }
    const budget = nextAttempt(row, now, { open, seal });
    if (!budget) return;
    const scheduledAt = !row.owner && row.ready_at > now ? row.ready_at : null;
    const changes = {
      ...budget,
      owner: randomUUID(), ready_at: now + LEASE_MS, order_id: orderId,
      deferred: row.deferred || row.id !== target || row.attempts > 0,
    };
    if (!row.order_id) changes.expected = await version(trx, orderId, row.created_at);
    await jobs(trx).where({ id: row.id }).update(changes);
    const edit = !row.is_edit && row.kind !== "note" && await latestEdit(trx, row.post_id, row.message_id);
    return { ...row, ...changes, scheduledAt, edit };
  });

  const currentScope = () => {
    const current = readOrderTelegramConfig(strapi);
    return !config.ready || (current.ready && scopeOf(current) === scope);
  };

  const boundPost = (trx, row, event) => scopedPosts(trx).where({
    id: row.post_id, [posts.columns.threadMessageId]: event.thread, [posts.columns.channelMessageId]: event.channel,
  }).whereIn("id", links(trx).where(orderKey, row.order_id).select(postKey)).first("id");

  const reportExhaustion = async (row) => {
    exhausted(strapi, row.order_id, "exhausted retries");
    if (!row.notified) return;
    try {
      const event = open(row);
      if (await boundPost(db, row, event) && currentScope()) await notifyExhausted(event.described.messageId);
    } catch {
      strapi.log.warn(`Order ${row.order_id} could not report exhausted retries`);
    }
  };

  const attempt = async (row) => {
    const { id, owner, order_id: orderId } = row;
    const owned = (trx) => jobs(trx).where({ id, owner });
    const event = open(row);
    if (event.syntax !== COMMAND_SYNTAX && !event.tracking && !event.rejection) {
      const { command, masked } = classifyComment(event.described.text);
      if (masked) maskCommand(event, command);
    }
    event.expected = expectedVersion(row);
    const check = async (trx) => {
      if (!currentScope()) throw new LostClaim();
      const live = await owned(trx).forUpdate().first("ready_at", "expires_at");
      if (!live || live.ready_at <= Date.now() || live.expires_at <= Date.now()) throw new LostClaim();
      if (!await boundPost(trx, row, event)) throw new UnlinkedPost();
    };
    const finish = (trx, outcome) => {
      // Without update ids, a replay of a superseded same-second status looks like a fresh edit.
      if (row.is_edit && row.kind === "status" && row.update_id == null && outcome === "note") {
        return owned(trx).update(retired());
      }
      return owned(trx).delete();
    };
    let committed = false;
    const commit = async (work) => {
      let transaction;
      const result = await strapi.db.transaction(async ({ trx }) => {
        transaction = trx;
        await check(trx);
        const edit = await latestEdit(trx, row.post_id, row.message_id);
        const pendingCorrection = edit && row.kind === "status" &&
          (edit.interrupted !== row.edit?.interrupted || (edit.live && edit.expires_at > Date.now()));
        if (!row.is_edit && edit && (edit.id !== row.edit?.id || pendingCorrection)) {
          // A revision arrived during authorization. Yield to it without spending a retry.
          await owned(trx).update({
            owner: null, deferred: true, ready_at: 0, attempts: row.attempts - (row.scheduledAt ? 0 : 1),
          });
          return;
        }
        const result = row.is_edit && edit?.id !== id ? { outcome: "note" } : await work(trx);
        await finish(trx, result?.outcome);
        return result;
      });
      await transaction.executionPromise;
      committed = true;
      return result;
    };
    const context = {
      check, commit, refresh: row.deferred, denied: row.denied,
      editedBeforeClaim: Boolean(row.edit) || event.priorEdit === true,
      hasRequiredEdit: (comment) => !event.priorEdit && !row.edit?.interrupted && !comment.state?.statusInterrupted &&
        hasRequiredEdit(row.post_id, event, comment, requiredRevision(event.requiredEdit, revisionOf(row.edit))),
      async deny() {
        if (!(await owned().where("ready_at", ">", Date.now()).update({ denied: true }))) throw new LostClaim();
      },
      async notify() {
        const now = Date.now();
        const first = await owned().where({ notified: false }).where("ready_at", ">", now)
          .where("expires_at", ">", now).update({ notified: true });
        return first && !exhaustedAttempts(row) && await boundPost(db, row, event) && currentScope();
      },
    };
    const { described } = event;
    for (const key of ["sentAt", "editedAt"]) if (described[key]) described[key] = new Date(described[key]);
    const outcome = await processComment(orderId, event, context);
    if (!committed) await finish(db, outcome);
    return outcome;
  };

  const retry = async (row) => {
    const now = Date.now();
    const last = exhaustedAttempts(row) || row.expires_at <= now;
    const owned = jobs().where({ id: row.id, owner: row.owner });
    if (!last) return owned.update({ owner: null, deferred: true, ready_at: retryAt(row, now) });
    const [saved] = await owned.update(retired()).returning("notified");
    if (!saved) return;
    if (exhaustedAttempts(row)) await reportExhaustion({ ...row, notified: saved.notified });
    else exhausted(strapi, row.order_id, "expired");
  };

  const drain = async (orderId, receipt, signal) => {
    const target = receipt?.id;
    let outcome;
    for (let n = 0; n < BATCH && !signal?.aborted; n++) {
      const row = await claim(orderId, {
        target: outcome ? null : target, followUp: Boolean(outcome), visit: !target && n === 0,
      }).catch(() => { throw ingressError(); });
      if (!row) break;
      if (row.exhausted) {
        await reportExhaustion(row);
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
    return outcome ?? (receipt?.inserted ? "queued" : "duplicate");
  };

  return {
    async submit(event, message) {
      const receipt = await admit(event, message).catch(() => { throw ingressError(); });
      if (receipt?.ambiguous) strapi.log.warn(`Order discussion ${event.thread} matches multiple posts`);
      if (!receipt || receipt.ambiguous) return "ignored";
      if (!receipt.orderId) return receipt.inserted ? "queued" : "duplicate";
      if (!receipt.id) return "duplicate";
      return drain(receipt.orderId, receipt);
    },
    async recover(orderId, signal) {
      if (orderId) return drain(orderId, null, signal);
      const linked = await dueOrders();
      for (const row of linked) {
        if (signal?.aborted) break;
        await drain(row[orderKey], null, signal);
      }
    },
  };
};

module.exports = { createIncoming, LostClaim, pruneIncoming };
