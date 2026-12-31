"use strict";

const { randomBytes, randomUUID } = require("node:crypto");
const { senderOf } = require("../telegram/sender");
const { ORDER_CHANGE_UID, ORDER_COMMENT_UID } = require("./content-types");
const { formatTime } = require("./status");
const { parseComment, wasItemCancellation } = require("./commands");

const MEDIA_KINDS = [
  "photo",
  "document",
  "video",
  "voice",
  "audio",
  "sticker",
  "animation",
  "video_note",
  "contact",
  "location",
  "poll",
];
const SUMMARY_TEXT_LENGTH = 80;

const dateOf = (seconds) => (seconds ? new Date(seconds * 1000) : null);

const linkOf = (message, groupId) => {
  const chat = String(groupId).replace(/^-100/, "");
  const thread = message.message_thread_id ? `?thread=${message.message_thread_id}` : "";
  return `https://t.me/c/${chat}/${message.message_id}${thread}`;
};

const describeMessage = (message, groupId, channelId = null) => {
  const { id: authorId, name: authorName, anonymous } = senderOf(message, [groupId, channelId]);
  return {
    messageId: message.message_id,
    authorId,
    authorName,
    anonymous,
    text: message.text ?? message.caption ?? "",
    media: MEDIA_KINDS.find((kind) => message[kind] != null) ?? null,
    link: linkOf(message, groupId),
    sentAt: dateOf(message.date),
    editedAt: dateOf(message.edit_date),
  };
};

const summaryOf = ({ sentAt, authorName, text, media }) => {
  const snippet = [...(text || (media ? `[${media}]` : ""))].slice(0, SUMMARY_TEXT_LENGTH).join("");
  return `${formatTime(sentAt)} ${authorName ?? ""}: ${snippet.replace(/\s+/g, " ")}`.trim();
};

const getCommentTables = (strapi) => {
  const meta = strapi.db.metadata.get(ORDER_COMMENT_UID);
  const link = meta.attributes.order.joinTable;
  const schema = strapi.db.getSchemaName?.();
  const open = (db, name) => (schema ? db(name).withSchema(schema) : db(name));
  return {
    columns: Object.fromEntries(
      [
        "messageId",
        "authorId",
        "authorName",
        "anonymous",
        "text",
        "media",
        "link",
        "sentAt",
        "editedAt",
        "statusSet",
        "commandState",
        "summary",
        "createdAt",
        "updatedAt",
        "publishedAt",
      ].map((attribute) => [attribute, meta.attributes[attribute].columnName])
    ),
    documentId: meta.attributes.documentId.columnName,
    link: {
      comment: link.joinColumn.name,
      order: link.inverseJoinColumn.name,
      position: link.inverseOrderColumnName,
    },
    comments: (db) => open(db, meta.tableName),
    links: (db) => open(db, link.name),
  };
};

const saveComment = async (strapi, orderId, described, { updateId, expected, unchangedStatus, syntax, check } = {}) => {
  const t = getCommentTables(strapi);
  const c = t.columns;
  const now = new Date();
  const state = { revision: randomUUID(), updateId, expected, unchangedStatus, syntax };
  const changes = {
    [c.text]: described.text,
    [c.commandState]: JSON.stringify(state),
    [c.media]: described.media,
    [c.editedAt]: described.editedAt,
    [c.summary]: summaryOf(described),
    [c.updatedAt]: now,
  };
  return strapi.db.connection.transaction(async (trx) => {
    await check?.(trx);
    const lockRow = () => t.comments(trx).where(c.messageId, described.messageId).forUpdate()
      .first("id", c.link, c.text, c.sentAt, c.editedAt, c.statusSet, c.commandState);
    let row = await lockRow();
    if (!row) {
      const [inserted] = await t
        .comments(trx)
        .insert({
          ...changes,
          [t.documentId]: randomBytes(12).toString("hex"),
          [c.messageId]: described.messageId,
          [c.authorId]: described.authorId,
          [c.authorName]: described.authorName,
          [c.anonymous]: described.anonymous,
          [c.link]: described.link,
          [c.sentAt]: described.sentAt,
          [c.createdAt]: now,
          [c.publishedAt]: now,
        })
        .onConflict(c.messageId)
        .ignore()
        .returning("id");
      if (inserted) {
        const [{ last }] = await t.links(trx).where(t.link.order, orderId).max({ last: t.link.position });
        await t.links(trx).insert({
          [t.link.comment]: inserted.id,
          [t.link.order]: orderId,
          [t.link.position]: (Number(last) || 0) + 1,
        });
        return { id: inserted.id, created: true, previousText: null, text: described.text, state };
      }
      row = await lockRow();
    }
    if (row[c.link] && row[c.link] !== described.link) return { ignored: true };
    const linked = await t.links(trx).where({ [t.link.comment]: row.id, [t.link.order]: orderId }).first(t.link.order);
    if (!linked) return { ignored: true };
    const previousText = row[c.text] ?? null;
    const raw = row[c.commandState];
    const saved = typeof raw === "string" ? JSON.parse(raw) : raw;
    const storedAt = row[c.editedAt] == null ? 0 : new Date(row[c.editedAt]).getTime();
    const incomingAt = described.editedAt?.getTime() ?? 0;
    // Older receipts rely on the original text and timestamp, even for a metadata-only edit.
    const committedDecision = () => {
      if (!row[c.statusSet]) return saved?.decision;
      const decision = saved?.decision ?? { at: storedAt || new Date(row[c.sentAt]).getTime(), updateId: saved?.updateId };
      if (!storedAt && decision.emptied == null && wasItemCancellation(row[c.statusSet], previousText)) {
        decision.emptied = true;
      }
      return decision;
    };
    const outdated = (incomingAt > 0 && saved?.outcome === "tracking") ||
      incomingAt < storedAt || (incomingAt === storedAt && storedAt > 0 &&
      updateId != null && saved?.updateId != null && updateId < saved.updateId);
    const pendingEdits = storedAt && incomingAt && !hasDecision({ state: saved, statusSet: row[c.statusSet] });
    const interrupted = pendingEdits && (saved?.statusInterrupted ||
      parseComment(previousText)?.type !== "status" || parseComment(described.text)?.type !== "status");
    const unchangedDecision = incomingAt && saved?.settled && saved.outcome && previousText === described.text;
    if (outdated || unchangedDecision || (incomingAt === storedAt && (previousText === described.text || !incomingAt))) {
      const redelivered = !incomingAt || updateId == null || updateId === saved?.updateId;
      if (outdated && interrupted && saved && !saved.statusInterrupted) {
        // A late edit can break the chain of status corrections without replacing the latest text.
        saved.statusInterrupted = true;
        await t.comments(trx).where("id", row.id).update({ [c.commandState]: JSON.stringify(saved) });
      } else if (!outdated && incomingAt && saved && (incomingAt > storedAt || (updateId != null && updateId !== saved.updateId))) {
        saved.decision = committedDecision();
        saved.updateId = updateId;
        if (!saved.settled) saved.unchangedStatus = unchangedStatus;
        await t.comments(trx).where("id", row.id).update({
          [c.commandState]: JSON.stringify(saved), [c.editedAt]: described.editedAt,
        });
      }
      return {
        id: row.id, created: false, previousText, text: previousText ?? "", outdated, redelivered,
        state: saved, statusSet: row[c.statusSet], editedAt: outdated ? storedAt : incomingAt,
      };
    }
    // A metadata edit or redelivery cannot upgrade the original admission.
    state.syntax = saved?.syntax;
    if (interrupted) state.statusInterrupted = true;
    if (saved?.settled) state.settled = true;
    if (!row[c.statusSet] && saved?.settled && ["rejected", "denied"].includes(saved.outcome)) {
      state.outcome = saved.outcome;
    }
    state.decision = committedDecision();
    changes[c.commandState] = JSON.stringify(state);
    await t.comments(trx).where("id", row.id).update(changes);
    return { id: row.id, created: false, previousText, text: described.text, state };
  });
};

const hasDecision = ({ state, statusSet }) =>
  Boolean(statusSet || state?.settled || state?.outcome || state?.receipt || state?.decision);

const itemChangeExists = async (strapi, orderId, messageId) => Boolean(await strapi.db.query(ORDER_CHANGE_UID).findOne({
  where: { order: { id: orderId }, commentMessageId: messageId }, select: ["id"],
}));

const refuseEditedCommand = async (strapi, trx, comment, admin) => {
  const t = getCommentTables(strapi);
  const c = t.columns;
  const row = await t.comments(trx).where({ id: comment.id }).forUpdate().first(c.commandState, c.statusSet);
  if (!row) throw new Error("Missing order comment");
  const raw = row[c.commandState];
  const state = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (hasDecision({ state, statusSet: row[c.statusSet] })) return false;
  if (state?.revision !== comment.state?.revision) throw new Error("The order comment was edited again");
  const outcome = admin ? "rejected" : "denied";
  const marked = await strapi.db.query(ORDER_COMMENT_UID).update({
    where: { id: comment.id },
    data: { commandState: { ...state, settled: true, outcome } },
  });
  if (!marked?.commandState?.settled || marked.commandState.outcome !== outcome) {
    throw new Error("The command refusal was not saved");
  }
  return true;
};

module.exports = { describeMessage, saveComment, hasDecision, itemChangeExists, refuseEditedCommand };
