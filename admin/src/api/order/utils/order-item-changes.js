"use strict";

const { randomBytes } = require("node:crypto");
const {
  ORDER_UID,
  CANCELLED_STATUS,
  StockRowsChanged,
  getTable,
  tableOf,
  parseOrderItems,
  isStockReserved,
  lockAllStockRows,
  matchProductByOdId,
  releaseInTransaction,
  reserveInTransaction,
  runLockedOrder,
  publishStockMove,
} = require("./order-stock");
const { ORDER_CHANGE_UID } = require("../../../order-telegram/content-types");
const { formatTime } = require("../../../order-telegram/status");
const { REASON } = require("../../../order-telegram/texts");

const PRODUCT_UID = "api::product.product";
const HOLD_MS = 7 * 24 * 60 * 60 * 1000;
const STRING_LIMIT = 255;
const PUBLICATION_REASON = "an order item change";
const SHORTAGE_MESSAGE = "Cannot restore the order items, not enough stock";
const EMOJI = {
  [REASON.clientRefused]: "➖",
  [REASON.supplierOut]: "🚫",
  restored: "➕",
};

const toInteger = (value) => {
  const number = typeof value === "string" ? Number(value) : value;
  return Number.isInteger(number) ? number : null;
};

const quantityOf = (line) => Math.max(toInteger(line?.quantity) ?? 0, 0);

const listOf = (value) => {
  const parsed = parseOrderItems(value);
  return Array.isArray(parsed) ? parsed : null;
};

const clip = (value) =>
  typeof value === "string"
    ? Array.from(value).slice(0, STRING_LIMIT).join("")
    : null;

const orderAmounts = (items) => {
  let amount = 0;
  let amountWithDiscount = 0;
  for (const item of items ?? []) {
    const price = Number(item?.price) || 0;
    const discount = Number(item?.discount) || 0;
    const quantity = Number(item?.quantity) || 0;
    amount += Math.floor(price * quantity);
    amountWithDiscount += Math.floor(
      (discount ? Math.floor(price - price * (discount / 100)) : price) *
        quantity
    );
  }
  return { amount, amountWithDiscount };
};

const stockItemOf = (line, quantity) => {
  const odId = toInteger(line?.odId);
  const hasCompositeId =
    typeof line?.compositeId === "string" && line.compositeId.length > 0;
  return {
    ...(hasCompositeId && { compositeId: line.compositeId }),
    ...(odId !== null && { odId }),
    name: line?.name ?? null,
    quantity,
  };
};

const stockKey = (item) => {
  if (item.compositeId !== undefined) return `c:${item.compositeId}`;
  return item.odId !== undefined ? `o:${item.odId}` : "";
};

const byStockKey = (a, b) =>
  stockKey(a.item) < stockKey(b.item)
    ? -1
    : stockKey(a.item) > stockKey(b.item)
      ? 1
      : 0;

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

const readChanges = async (db, changes, orderId) => {
  const c = changes.columns;
  const ids = tableOf(db, changes.link)
    .where(changes.link.order, orderId)
    .select(changes.link.change);
  const rows = await tableOf(db, changes)
    .whereIn("id", ids)
    .orderBy("id")
    .select(
      c.position,
      c.action,
      c.reason,
      c.quantity,
      c.stockEffect,
      c.commentMessageId
    );
  return rows.map((row) => ({
    position: toInteger(row[c.position]),
    action: row[c.action],
    reason: row[c.reason],
    quantity: quantityOf({ quantity: row[c.quantity] }),
    stockEffect: row[c.stockEffect],
    commentMessageId: row[c.commentMessageId],
  }));
};

// Restores always undo the latest removals first, so replaying the log in order
// rebuilds which removed units are still outstanding.
const outstandingRemovals = (changes) => {
  const stacks = new Map();
  for (const change of changes) {
    if (!stacks.has(change.position)) stacks.set(change.position, []);
    const stack = stacks.get(change.position);
    if (change.action === "removed") {
      stack.push({
        reason: change.reason,
        stockEffect: change.stockEffect,
        quantity: change.quantity,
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

const takeLatest = (stack, quantity) => {
  const taken = [];
  let left = quantity;
  for (let index = stack.length - 1; index >= 0 && left > 0; index -= 1) {
    const amount = Math.min(stack[index].quantity, left);
    taken.push({ ...stack[index], quantity: amount });
    left -= amount;
  }
  return taken;
};

const readPositions = (row, orders) => {
  const current = listOf(row[orders.columns.order]);
  const original = listOf(row[orders.columns.originalItems]);
  if (!original) {
    const base = current ?? [];
    return {
      original: null,
      base,
      lines: base.map((line, index) => ({ ...line, position: index + 1 })),
    };
  }
  if (!current) return { edited: true };
  const seen = new Set();
  const edited = current.some((line) => {
    const position = toInteger(line?.position);
    const source = position > 0 ? original[position - 1] : undefined;
    if (!source || seen.has(position)) return true;
    seen.add(position);
    return quantityOf(line) > quantityOf(source);
  });
  return { edited, original, base: original, lines: current };
};

const lineAt = (lines, position) =>
  lines.find((line) => toInteger(line?.position) === position);

const checkLines = (state, stacks, kind, lines) => {
  const problems = [];
  const steps = [];
  const seen = new Set();
  for (const { position, quantity } of lines) {
    if (quantity !== null && !(Number.isInteger(quantity) && quantity > 0)) {
      throw new TypeError(`Invalid quantity for position ${position}`);
    }
    const fail = (code) => problems.push({ position, code });
    if (seen.has(position)) {
      fail("duplicate");
      continue;
    }
    seen.add(position);
    const source = Number.isInteger(position)
      ? state.base[position - 1]
      : undefined;
    if (position < 1 || !source) {
      fail("unknown");
      continue;
    }
    const left = quantityOf(lineAt(state.lines, position));
    if (kind === "remove") {
      if (left === 0) fail("gone");
      else if ((quantity ?? left) > left) fail("too-many");
      else steps.push({ position, source, quantity: quantity ?? left });
      continue;
    }
    const removed = removedTotal(stacks.get(position));
    const wanted = quantity ?? removed;
    if (removed === 0) fail("nothing-removed");
    else if (wanted > removed || left + wanted > quantityOf(source)) {
      fail("too-many");
    } else steps.push({ position, source, quantity: wanted });
  }
  return { problems, steps };
};

const nextLinesOf = (lines, kind, steps) => {
  let next = lines.map((line) => ({ ...line }));
  for (const { position, source, quantity } of steps) {
    const line = lineAt(next, position);
    if (kind === "remove") {
      line.quantity = quantityOf(line) - quantity;
      if (line.quantity === 0) next = next.filter((item) => item !== line);
    } else if (line) {
      line.quantity = quantityOf(line) + quantity;
    } else {
      next.push({ ...source, quantity, position });
    }
  }
  return next.sort((a, b) => toInteger(a.position) - toInteger(b.position));
};

const holdColumnOf = (strapi) =>
  strapi.db.metadata.get(PRODUCT_UID).attributes.restockHeldUntil.columnName;

const zeroProduct = async (trx, products, hold, item, limitLockWait) => {
  await limitLockWait();
  let column = products.columns.compositeId;
  let value = item.compositeId;
  let rows =
    value === undefined
      ? []
      : await lockAllStockRows(trx, products, column, value, limitLockWait);
  if (rows.length === 0 && item.odId !== undefined) {
    await limitLockWait();
    if ((await matchProductByOdId(trx, products, item)) === "matched") {
      column = products.columns.odId;
      value = item.odId;
      rows = await lockAllStockRows(
        trx,
        products,
        column,
        value,
        limitLockWait
      );
    }
  }
  if (rows.length === 0) return null;
  const updated = await tableOf(trx, products)
    .where(column, value)
    .whereIn(
      "id",
      rows.map((row) => row.id)
    )
    .update({
      [products.columns.numberOf]: 0,
      [products.columns.stockBase]: 0,
      [hold.column]: hold.until,
    });
  const [{ count }] = await tableOf(trx, products)
    .where(column, value)
    .count({ count: "*" });
  if (updated !== rows.length || Number(count) !== rows.length) {
    throw new StockRowsChanged();
  }
  return rows.map((row) => ({
    compositeId: row[products.columns.compositeId] ?? undefined,
    odId: row[products.columns.odId] ?? undefined,
  }));
};

const removalRecords = (steps, reason, reserved) =>
  steps.map(({ position, source, quantity }) => ({
    position,
    source,
    quantity,
    action: "removed",
    reason,
    stockEffect: reason === REASON.supplierOut || reserved ? null : "none",
    move: reason === REASON.supplierOut ? "zero" : reserved ? "release" : null,
  }));

const restoreRecords = (steps, stacks, reserved) =>
  steps.flatMap(({ position, source, quantity }) => {
    const groups = [];
    for (const entry of takeLatest(stacks.get(position), quantity)) {
      const reserves = reserved && entry.stockEffect === "returned";
      const stockEffect = reserves ? "reserved" : "none";
      const group = groups.find(
        (known) =>
          known.stockEffect === stockEffect && known.reason === entry.reason
      );
      if (group) group.quantity += entry.quantity;
      else {
        groups.push({
          position,
          source,
          quantity: entry.quantity,
          action: "restored",
          reason: entry.reason,
          stockEffect,
          move: reserves ? "reserve" : null,
        });
      }
    }
    return groups;
  });

const moveRecordStock = async (records, context, hold) => {
  const { trx, products, limitLockWait } = context;
  const moved = [];
  const shortages = [];
  const moves = records
    .filter((record) => record.move)
    .map((record) => ({
      record,
      item: stockItemOf(record.source, record.quantity),
    }))
    .sort(byStockKey);
  for (const { record, item } of moves) {
    if (record.move === "release") {
      const released = await releaseInTransaction(
        trx,
        products,
        [item],
        limitLockWait
      );
      record.stockEffect = released.unreleased.length
        ? "unmatched"
        : "returned";
      moved.push(...released.moved);
    } else if (record.move === "zero") {
      const zeroed = await zeroProduct(
        trx,
        products,
        hold,
        item,
        limitLockWait
      );
      record.stockEffect = zeroed ? "consumed" : "unmatched";
      moved.push(...(zeroed ?? []));
    } else {
      const reservedNow = await reserveInTransaction(
        trx,
        products,
        [item],
        limitLockWait
      );
      shortages.push(...reservedNow.shortages);
      moved.push(...reservedNow.moved);
    }
  }
  return { moved, shortages };
};

const summaryOf = (record, author) => {
  const emoji =
    record.action === "restored" ? EMOJI.restored : EMOJI[record.reason];
  return clip(
    `${formatTime(author.at)} ${author.authorName ?? ""}: ${emoji} ${record.position}. ${record.source.name ?? ""} × ${record.quantity}`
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
    const price = Number(record.source.price);
    const [inserted] = await tableOf(trx, changes)
      .insert({
        [c.documentId]: randomBytes(12).toString("hex"),
        [c.position]: record.position,
        [c.action]: record.action,
        [c.reason]: record.reason ?? null,
        [c.quantity]: record.quantity,
        [c.compositeId]: clip(record.source.compositeId),
        [c.odId]: toInteger(record.source.odId),
        [c.name]: clip(record.source.name),
        [c.price]: Number.isFinite(price) ? price : null,
        [c.discount]: toInteger(Number(record.source.discount)),
        [c.stockEffect]: record.stockEffect,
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

const sameMessage = (stored, wanted) =>
  stored !== null && stored !== undefined && String(stored) === String(wanted);

const changeOrderItems = async (
  strapi,
  orderId,
  { kind, reason, lines },
  { authorName = null, authorId = null, commentMessageId = null, at } = {}
) => {
  const author = {
    authorName,
    authorId,
    commentMessageId,
    at: at ?? new Date(),
  };
  const changes = getChangeTables(strapi);
  const hold = {
    column: holdColumnOf(strapi),
    until: new Date(author.at.getTime() + HOLD_MS),
  };
  const result = await runLockedOrder(
    strapi,
    orderId,
    async (context) => {
      const { trx, row, orders, products, limitLockWait, onCommit } = context;
      const done = (response) => ({ shortages: [], response });
      const log = await readChanges(trx, changes, orderId);
      if (
        commentMessageId !== null &&
        log.some((entry) =>
          sameMessage(entry.commentMessageId, commentMessageId)
        )
      ) {
        return done({ outcome: "done-before" });
      }
      if (row[orders.columns.orderStatus] === CANCELLED_STATUS) {
        return done({ outcome: "cancelled" });
      }
      const state = readPositions(row, orders);
      if (state.edited) return done({ outcome: "edited" });
      const stacks = outstandingRemovals(log);
      const { problems, steps } = checkLines(state, stacks, kind, lines ?? []);
      if (problems.length || steps.length === 0) {
        return done({ outcome: "rejected", problems });
      }
      const nextLines = nextLinesOf(state.lines, kind, steps);
      if (!nextLines.some((line) => quantityOf(line) > 0)) {
        return done({ outcome: "empties" });
      }
      const reserved = isStockReserved(row, orders);
      const records =
        kind === "remove"
          ? removalRecords(steps, reason, reserved)
          : restoreRecords(steps, stacks, reserved);
      const { moved, shortages } = await moveRecordStock(
        records,
        context,
        hold
      );
      if (shortages.length) return { shortages };
      await tableOf(trx, orders)
        .where("id", orderId)
        .update({
          [orders.columns.order]: JSON.stringify(nextLines),
          ...(state.original === null && {
            [orders.columns.originalItems]: JSON.stringify(state.base),
          }),
        });
      await insertRecords(trx, changes, orderId, records, author);
      await publishStockMove(strapi, {
        onCommit,
        reason: PUBLICATION_REASON,
        products: moved,
        limitLockWait,
        orderId,
      });
      return done({
        outcome: "changed",
        applied: records.map((record) => ({
          position: record.position,
          name: record.source.name ?? null,
          quantity: record.quantity,
          left: quantityOf(lineAt(nextLines, record.position)),
          stockEffect: record.stockEffect,
        })),
        totals: orderAmounts(nextLines),
      });
    },
    SHORTAGE_MESSAGE
  );
  if (result === null) throw new Error(`Order ${orderId} was not found`);
  return result.response;
};

const consumeOrderStock = async (strapi, orderId, { at } = {}) => {
  const hold = {
    column: holdColumnOf(strapi),
    until: new Date((at ?? new Date()).getTime() + HOLD_MS),
  };
  const result = await runLockedOrder(strapi, orderId, async (context) => {
    const { trx, row, orders, products, limitLockWait, onCommit } = context;
    if (row[orders.columns.orderStatus] === CANCELLED_STATUS) {
      return { unmatched: [] };
    }
    const lines = listOf(row[orders.columns.order]) ?? [];
    const outcomes = new Map();
    const items = lines
      .map((line) => ({ item: stockItemOf(line, quantityOf(line)) }))
      .sort(byStockKey);
    const moved = [];
    for (const { item } of items) {
      const key = stockKey(item);
      if (key === "" || outcomes.has(key)) continue;
      const zeroed = await zeroProduct(
        trx,
        products,
        hold,
        item,
        limitLockWait
      );
      outcomes.set(key, Boolean(zeroed));
      moved.push(...(zeroed ?? []));
    }
    await tableOf(trx, orders)
      .where("id", orderId)
      .update({ [orders.columns.stockReserved]: false });
    await publishStockMove(strapi, {
      onCommit,
      reason: PUBLICATION_REASON,
      products: moved,
      limitLockWait,
      orderId,
    });
    const unmatched = lines.flatMap((line) => {
      const item = stockItemOf(line, 0);
      if (outcomes.get(stockKey(item))) return [];
      return [item.name ?? item.compositeId ?? `#${item.odId ?? "?"}`];
    });
    return { unmatched };
  });
  if (result === null) throw new Error(`Order ${orderId} was not found`);
  return { unmatched: result.unmatched };
};

const loadOrderView = async (strapi, orderId) => {
  const db = strapi.db.connection;
  const orders = getTable(strapi, ORDER_UID, ["order", "originalItems"]);
  const row = await tableOf(db, orders)
    .where("id", orderId)
    .first(orders.columns.order, orders.columns.originalItems);
  if (!row) return null;
  const current = listOf(row[orders.columns.order]) ?? [];
  const original = listOf(row[orders.columns.originalItems]);
  const base = original ?? current;
  const stacks = outstandingRemovals(
    await readChanges(db, getChangeTables(strapi), orderId)
  );
  const positions = base.map((line, index) => {
    const position = index + 1;
    const now = original ? lineAt(current, position) : line;
    const removed = { [REASON.clientRefused]: 0, [REASON.supplierOut]: 0 };
    for (const entry of stacks.get(position) ?? []) {
      if (entry.reason in removed) removed[entry.reason] += entry.quantity;
    }
    return {
      position,
      name: line?.name ?? null,
      price: Number(line?.price) || 0,
      discount: Number(line?.discount) || 0,
      originalQuantity: quantityOf(line),
      quantity: quantityOf(now),
      removed,
    };
  });
  return {
    changed: original !== null,
    positions,
    totals: orderAmounts(current),
    originalTotals: orderAmounts(base),
  };
};

module.exports = {
  orderAmounts,
  changeOrderItems,
  consumeOrderStock,
  loadOrderView,
};
