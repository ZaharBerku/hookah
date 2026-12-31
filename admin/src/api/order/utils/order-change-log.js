"use strict";

const { randomBytes } = require("node:crypto");
const { getTable, tableOf, toInteger } = require("./order-stock");
const { ORDER_CHANGE_UID, REASON } = require("./order-domain");
const { formatTime } = require("./order-uk");

const STRING_LIMIT = 255;
const EMOJI = {
  [REASON.clientRefused]: "➖",
  [REASON.supplierOut]: "🚫",
  restored: "➕",
  added: "➕",
};

const clip = (value) =>
  typeof value === "string"
    ? Array.from(value).slice(0, STRING_LIMIT).join("")
    : null;

const getChangeTables = (strapi) => {
  const meta = strapi.db.metadata.get(ORDER_CHANGE_UID);
  const join = meta.attributes.order.joinTable;
  const table = getTable(strapi, ORDER_CHANGE_UID, [
    "documentId",
    "position",
    "action",
    "reason",
    "quantity",
    "compositeId",
    "odId",
    "name",
    "price",
    "discount",
    "stockEffect",
    "stockBefore",
    "authorName",
    "authorId",
    "commentMessageId",
    "changedAt",
    "summary",
    "createdAt",
    "updatedAt",
    "publishedAt",
  ]);
  return {
    ...table,
    link: {
      name: join.name,
      schema: table.schema,
      change: join.joinColumn.name,
      order: join.inverseJoinColumn.name,
      position: join.inverseOrderColumnName,
    },
  };
};

const readChanges = async (db, changes, orderId, { timeline = false } = {}) => {
  const c = changes.columns;
  const ids = tableOf(db, changes.link)
    .where(changes.link.order, orderId)
    .select(changes.link.change);
  const rows = await tableOf(db, changes)
    .whereIn("id", ids)
    .orderBy("id")
    .select(
      ...(timeline ? ["id", c.changedAt] : []),
      c.position,
      c.action,
      c.reason,
      c.quantity,
      c.stockEffect,
      c.compositeId,
      c.odId,
      c.name,
      c.price,
      c.discount,
      c.commentMessageId
    );
  return rows.map((row) => ({
    ...(timeline && { id: row.id, changedAt: row[c.changedAt] }),
    position: toInteger(row[c.position]),
    action: row[c.action],
    reason: row[c.reason],
    quantity: Math.max(toInteger(row[c.quantity]) ?? 0, 0),
    stockEffect: row[c.stockEffect],
    compositeId: row[c.compositeId] ?? null,
    odId: toInteger(row[c.odId]),
    name: row[c.name] ?? null,
    price: row[c.price],
    discount: row[c.discount],
    commentMessageId: row[c.commentMessageId],
  }));
};

// Restores always undo the latest removals first, so replaying the log in order
// rebuilds which removed units are still outstanding.
const outstandingRemovals = (changes) => {
  const stacks = new Map();
  for (const change of changes) {
    if (change.action !== "removed" && change.action !== "restored") continue;
    if (!stacks.has(change.position)) stacks.set(change.position, []);
    const stack = stacks.get(change.position);
    if (change.action === "removed") {
      stack.push({
        reason: change.reason,
        stockEffect: change.stockEffect,
        quantity: change.quantity,
        compositeId: change.compositeId,
        odId: change.odId,
        name: change.name,
      });
      continue;
    }
    let left = change.quantity;
    while (left > 0 && stack.length) {
      const top = stack[stack.length - 1];
      const taken = Math.min(top.quantity, left);
      top.quantity -= taken;
      left -= taken;
      if (top.quantity === 0) stack.pop();
    }
  }
  return stacks;
};

const removedTotal = (stack = []) =>
  stack.reduce((sum, entry) => sum + entry.quantity, 0);

const takeLatest = (stack = [], quantity) => {
  const taken = [];
  let left = quantity;
  for (let index = stack.length - 1; index >= 0 && left > 0; index -= 1) {
    const amount = Math.min(stack[index].quantity, left);
    taken.push({ ...stack[index], quantity: amount });
    left -= amount;
  }
  return taken;
};

const summaryOf = (record, author) => {
  const emoji = EMOJI[record.action] ?? EMOJI[record.reason];
  return clip(
    `${formatTime(author.at)} ${author.authorName ?? ""}: ${emoji} ${record.position}. ${record.line.name ?? ""} × ${record.quantity}`
  );
};

const insertRecords = async (trx, changes, orderId, records, author) => {
  const c = changes.columns;
  const now = new Date();
  const [{ last }] = await tableOf(trx, changes.link)
    .where(changes.link.order, orderId)
    .max({ last: changes.link.position });
  let linkPosition = Number(last) || 0;
  for (const record of records) {
    const { line } = record;
    const price = Number(line.price);
    const [inserted] = await tableOf(trx, changes)
      .insert({
        [c.documentId]: randomBytes(12).toString("hex"),
        [c.position]: record.position,
        [c.action]: record.action,
        [c.reason]: record.reason ?? null,
        [c.quantity]: record.quantity,
        [c.compositeId]: clip(line.compositeId),
        [c.odId]: toInteger(line.odId),
        [c.name]: clip(line.name),
        [c.price]: Number.isFinite(price) ? price : null,
        [c.discount]: toInteger(Number(line.discount)),
        [c.stockEffect]: record.stockEffect,
        [c.stockBefore]: record.stockBefore ?? null,
        [c.authorName]: clip(author.authorName),
        [c.authorId]: author.authorId ?? null,
        [c.commentMessageId]: author.commentMessageId ?? null,
        [c.changedAt]: author.at,
        [c.summary]: summaryOf(record, author),
        [c.createdAt]: now,
        [c.updatedAt]: now,
        [c.publishedAt]: now,
      })
      .returning("id");
    linkPosition += 1;
    await tableOf(trx, changes.link).insert({
      [changes.link.change]: inserted.id ?? inserted,
      [changes.link.order]: orderId,
      [changes.link.position]: linkPosition,
    });
  }
};

module.exports = {
  getChangeTables,
  readChanges,
  outstandingRemovals,
  removedTotal,
  takeLatest,
  insertRecords,
};
