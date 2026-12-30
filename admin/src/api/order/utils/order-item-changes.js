"use strict";

const { basketRefusal, currentSale } = require("../../../order-portal/fulfillment");
const { availableItems } = require("./order-pricing");
const { proposeChange, commitPricing, sameOffer, missingStock, saveMissingStock, applyShortages } = require("../../../order-portal/changes");
const { revisedPricing, variants } = require("../../../order-portal/pricing");
const { recordChange } = require("../../../order-portal/events");
const { isDeepStrictEqual } = require("node:util");
const { lineAmountsKop, orderAmounts } = require("./order-amounts");
const {
  ORDER_UID,
  CANCELLED_STATUS,
  MAX_ORDER_ITEMS,
  MAX_ITEM_QUANTITY,
  MAX_COMPOSITE_ID_LENGTH,
  StockRowsChanged,
  getTable,
  getProductTable,
  tableOf,
  toInteger,
  parseOrderItems,
  isStockReserved,
  lockAllStockRows,
  matchProductByOdId,
  resolveStockProduct,
  releaseLockedStock,
  releaseInTransaction,
  reserveInTransaction,
  runLockedOrder,
  publishStockMove,
  priceAddedItems,
} = require("./order-stock");
const { ORDER_REFRESH_UID, REASON } = require("./order-domain");
const {
  getChangeTables,
  readChanges,
  outstandingRemovals,
  removedTotal,
  takeLatest,
  insertRecords,
} = require("./order-change-log");

const PRODUCT_UID = "api::product.product";
const HOLD_MS = 7 * 24 * 60 * 60 * 1000;
const PUBLICATION_REASON = "an order item change";
const KINDS = new Set(["remove", "restore", "add"]);
const REASONS = new Set(Object.values(REASON));

const quantityOf = (line) => Math.max(toInteger(line?.quantity) ?? 0, 0);

const listOf = (value) => {
  const parsed = parseOrderItems(value);
  return Array.isArray(parsed) ? parsed : null;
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

const samePricing = (line, source) =>
  (Number(line.price) || 0) === (Number(source.price) || 0) &&
  (Number(line.discount) || 0) === (Number(source.discount) || 0);

const sameProduct = (line, source) =>
  (line.compositeId || null) === (source.compositeId || null) &&
  toInteger(line.odId) === toInteger(source.odId);

const sameIdentity = (line, source) =>
  sameProduct(line, source) && toInteger(line.id) === toInteger(source.id);

const matchesStockProduct = async (line, source, { trx, products, limitLockWait }, allowMissing = false) => {
  const previous = await resolveStockProduct(trx, products, stockItemOf(source, 0), limitLockWait);
  if (!previous) return allowMissing && !source.compositeId;
  const current = await resolveStockProduct(trx, products, stockItemOf(line, 0), limitLockWait);
  return current !== null && stockKey(current) === stockKey(previous);
};

const isProductIdRepair = (strapi, db, line, source) =>
  source.added !== true && !sameIdentity(line, source) &&
  matchesStockProduct(line, source, {
    trx: db, products: getProductTable(strapi), limitLockWait: async () => {},
  });

const readPositions = async (context, stacks, log, sale) => {
  const { row, orders } = context;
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
  const added = new Map(log.filter(({ action }) => action === "added").map((entry) => [entry.position, entry]));
  const byPosition = new Map();
  for (const line of current) {
    const position = toInteger(line?.position);
    if (!original[position - 1] || byPosition.has(position)) return { edited: true };
    byPosition.set(position, line);
  }
  for (const [index, source] of original.entries()) {
    const position = index + 1;
    const line = byPosition.get(position);
    const addition = added.get(position);
    if (!source || Boolean(addition) !== (source.added === true) ||
      (addition && (!samePricing(source, addition) || !sameProduct(source, addition) ||
        quantityOf(source) !== addition.quantity))) return { edited: true };
    const expected = quantityOf(source) - removedTotal(stacks.get(position));
    if (quantityOf(line) !== expected) return { edited: true };
    if (!line) continue;
    if (sale) {
      const agreed = sale.quote.lines.find((item) => item.lineId === position);
      if (!agreed || line.lineId !== position || lineAmountsKop(line).totalKop !== agreed.lineKop) return { edited: true };
    } else if (!samePricing(line, source) || !isDeepStrictEqual(line.promoPricing, source.promoPricing)) return { edited: true };
    if (!sameIdentity(line, source) && (addition || !(await matchesStockProduct(line, source, context, true)))) {
      return { edited: true };
    }
  }
  return { original, base: original, lines: current };
};

const lineAt = (lines, position) =>
  lines.find((line) => toInteger(line?.position) === position);

// A line rebuilt after a full removal keeps the product ids and name it had when
// removed, which may differ from the snapshot after an admin fixed them.
const rebuildLine = (source, removal) => {
  const { compositeId, odId, added, ...rest } = source;
  return {
    ...rest,
    ...(removal.compositeId && { compositeId: removal.compositeId }),
    ...(removal.odId !== null
      ? { odId: removal.odId }
      : "odId" in source && { odId: null }),
    ...(removal.name !== null && { name: removal.name }),
  };
};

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
    const current = lineAt(state.lines, position);
    const left = quantityOf(current);
    if (kind === "remove") {
      if (left === 0) fail("gone");
      else if ((quantity ?? left) > left) fail("too-many");
      else steps.push({ position, line: current, quantity: quantity ?? left });
      continue;
    }
    const stack = stacks.get(position);
    const removed = removedTotal(stack);
    const wanted = quantity ?? removed;
    if (removed === 0) fail("nothing-removed");
    else if (wanted > removed || left + wanted > quantityOf(source)) {
      fail("too-many");
    } else {
      const line = current ?? rebuildLine(source, stack[stack.length - 1]);
      steps.push({ position, line, quantity: wanted });
    }
  }
  return { problems, steps };
};

const nextLinesOf = (lines, kind, steps) => {
  let next = lines.map((line) => ({ ...line }));
  for (const step of steps) {
    const line = lineAt(next, step.position);
    if (kind === "remove") {
      line.quantity = quantityOf(line) - step.quantity;
      if (line.quantity === 0) next = next.filter((item) => item !== line);
    } else if (line) {
      line.quantity = quantityOf(line) + step.quantity;
    } else {
      next.push({
        ...step.line,
        quantity: step.quantity,
        position: step.position,
      });
    }
  }
  return next.sort((a, b) => toInteger(a.position) - toInteger(b.position));
};

const holdColumnOf = (strapi) =>
  strapi.db.metadata.get(PRODUCT_UID).attributes.restockHeldUntil.columnName;

const lockProductToZero = async (trx, products, item, limitLockWait) => {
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
  return { column, value, rows };
};

const zeroProduct = async (trx, products, hold, item, limitLockWait, locked) => {
  if (locked) await limitLockWait();
  const { column, value, rows } = locked ?? (await lockProductToZero(trx, products, item, limitLockWait));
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
  return {
    stockBefore: Math.min(
      ...rows.map((row) => Number(row[products.columns.numberOf]))
    ),
    moved: rows.map((row) => ({
      compositeId: row[products.columns.compositeId] ?? undefined,
      odId: row[products.columns.odId] ?? undefined,
    })),
  };
};

const removalRecords = (steps, reason, reserved) =>
  steps.map(({ position, line, quantity }) => ({
    position,
    line,
    quantity,
    action: "removed",
    reason,
    stockEffect: reason === REASON.supplierOut || reserved ? null : "none",
    move: reason === REASON.supplierOut ? "zero" : reserved ? "release" : null,
  }));

const restoreRecords = (steps, stacks, reserved) =>
  steps.flatMap(({ position, line, quantity }) => {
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
          line,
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

const addRecords = (items, baseLength, reserved) =>
  items.map((line, index) => {
    const position = baseLength + index + 1;
    return {
      position,
      line: { ...line, position },
      quantity: line.quantity,
      action: "added",
      stockEffect: reserved ? "reserved" : "none",
      move: reserved ? "reserve" : null,
    };
  });

const stockMoves = (records) =>
  records
    .filter((record) => record.move)
    .map((record) => ({
      record,
      item: stockItemOf(record.line, record.quantity),
    }))
    .sort(byStockKey);

const moveRecordStock = async (moves, context, hold) => {
  const { trx, products, limitLockWait } = context;
  const moved = [];
  const shortages = [];
  for (const { record, item, locked } of moves) {
    if (record.move === "release" && locked) {
      await limitLockWait();
      moved.push(...await releaseLockedStock(trx, products, locked, item.quantity));
      record.stockEffect = "returned";
    } else if (record.move === "release") {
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
        limitLockWait,
        locked
      );
      record.stockEffect = zeroed ? "consumed" : "unmatched";
      record.stockBefore = zeroed?.stockBefore ?? null;
      moved.push(...(zeroed?.moved ?? []));
    } else {
      const reservedNow = await reserveInTransaction(
        trx,
        products,
        [item],
        limitLockWait,
        context.row[context.orders.columns.promoTerms] != null
      );
      shortages.push(...reservedNow.shortages);
      moved.push(...reservedNow.moved);
    }
  }
  return { moved, shortages };
};

const sameMessage = (stored, wanted) =>
  stored !== null && stored !== undefined && String(stored) === String(wanted);

const stillConsumed = async ({ trx, products }, { column, value, rows }, hold) => {
  const c = products.columns;
  const current = await tableOf(trx, products).where(column, value).select(c.numberOf, c.stockBase, hold.column);
  const now = Date.now();
  return rows.length === current.length && current.every((row) =>
    row[c.numberOf] === 0 && row[c.stockBase] === 0 && new Date(row[hold.column]).getTime() > now);
};

const lockRemovalProducts = async (context, entries) => {
  const { trx, products, limitLockWait } = context;
  const targets = new Map();
  const resolve = (item) => resolveStockProduct(trx, products, item, limitLockWait);
  for (const entry of entries) {
    const product = await resolve(entry.item);
    if (!product) continue;
    const key = stockKey(product);
    if (!targets.has(key)) targets.set(key, { item: product, moves: [], changes: [] });
    entry.target = targets.get(key);
  }
  const ordered = [...targets.values()].sort(byStockKey);
  const c = products.columns;
  for (const target of ordered) {
    const { compositeId, odId } = target.item;
    const column = compositeId !== undefined ? c.compositeId : c.odId;
    const value = compositeId ?? odId;
    await limitLockWait();
    const rows = await lockAllStockRows(trx, products, column, value, limitLockWait);
    // A key that moved while we waited must be resolved and sorted again on retry.
    if (rows.length === 0) throw new StockRowsChanged();
    target.locked = { column, value, rows };
  }
  // Either lookup can straddle a key change, even when the first results appear disjoint.
  for (const { item, target, record, change } of entries) {
    const current = await resolve(item);
    if (!current && record) {
      Object.assign(record, { move: null, stockEffect: "unmatched" });
      continue;
    }
    if ((current && stockKey(current)) !== (target ? stockKey(target.item) : null)) throw new StockRowsChanged();
    if (change) target?.changes.push(change);
    else target.moves.push({ item, record });
  }
  return ordered;
};

const supplierZero = (entry) =>
  entry.action === "removed" && entry.reason === REASON.supplierOut && entry.stockEffect === "consumed";

const prepareDelayedRemoval = async (context, moves, newer, hold, empty) => {
  const changes = newer.map((change) => ({ item: stockItemOf(change, 0), change }));
  const ordered = await lockRemovalProducts(context, [...moves, ...changes]);
  const unresolved = changes.filter(({ target }) => !target);
  const pending = [];
  for (const { locked, moves, changes } of ordered) {
    if (!moves.length) continue;
    if (unresolved.some(({ item, change }) => supplierZero(change) &&
      (item.odId == null || locked.rows.some((row) => row[context.products.columns.odId] === item.odId)))) return null;
    const shared = changes.length > 0;
    if (shared && (empty || moves[0].record.move === "release" || !changes.every(supplierZero) ||
      !(await stillConsumed(context, locked, hold)))) return null;
    let consumed = shared;
    for (const { record, item } of moves) {
      if (consumed) {
        Object.assign(record, { move: null, stockEffect: "consumed", stockBefore: 0 });
      } else {
        pending.push({ record, item, locked });
        consumed = record.move === "zero";
      }
    }
  }
  return pending;
};

const changeOrderItems = async (
  strapi,
  orderId,
  { kind, reason, lines },
  { authorName = null, authorId = null, commentMessageId = null, at } = {},
  approval
) => {
  if (!KINDS.has(kind)) throw new TypeError(`Unknown item change "${kind}"`);
  if (kind === "remove" && !REASONS.has(reason)) {
    throw new TypeError(`Unknown removal reason "${reason}"`);
  }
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
      const { trx, row, orders, limitLockWait, onCommit } = context;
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
      const newer = commentMessageId == null || kind === "add" ? []
        : log.filter((entry) => Number(entry.commentMessageId) > Number(commentMessageId));
      if (newer.some((entry) => lines?.some(({ position }) => position === entry.position))) {
        return done({ outcome: "stale" });
      }
      const stacks = outstandingRemovals(log);
      const c = orders.columns;
      const sale = await currentSale(strapi, context);
      const refusal = sale && await basketRefusal(strapi, context);
      if (refusal) return done({ outcome: "rejected", refusal });
      if (approval && !sale) return done({ outcome: "stale" });
      const state = await readPositions(context, stacks, log, sale);
      if (state.edited) return done({ outcome: "edited" });
      const reserved = isStockReserved(row, orders);
      let records;
      let moves;
      let nextLines;
      let missingPromocode, nextSale;
      let additions = [];
      let nextBase = state.original === null ? state.base : null;
      const missing = sale ? await missingStock(strapi, row[c.documentId]) : [];
      const unavailable = async (productProblems) => done(approval
        ? await proposeChange(strapi, context, sale, approval.payload.next, { kind, reason, lines }, author, missing, true)
        : { outcome: "rejected", productProblems });
      if (kind === "add") {
        if (!lines?.length || lines.length > MAX_ORDER_ITEMS) {
          return done({ outcome: "rejected" });
        }
        if (lines.some(({ compositeId, odId, quantity }) =>
          typeof compositeId !== "string" || !compositeId || compositeId.length > MAX_COMPOSITE_ID_LENGTH ||
          !Number.isInteger(odId) || odId < 1 || odId > 2147483647 ||
          !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY
        )) {
          throw new TypeError("Invalid product or quantity for an order addition");
        }
        const priced = await priceAddedItems(strapi, lines, row, orders, trx, sale);
        additions = priced.decisions ?? [];
        if (priced.productProblems) return unavailable(priced.productProblems);
        const { items } = priced;
        missingPromocode = priced.missingPromocode;
        records = addRecords(items, state.base.length, reserved);
        nextLines = [...state.lines, ...records.map(({ line }) => line)];
        nextBase = [...state.base, ...records.map(({ line }) => ({ ...line, added: true }))];
      } else {
        const { problems, steps } = checkLines(state, stacks, kind, lines ?? []);
        if (problems.length || steps.length === 0) {
          return done({ outcome: "rejected", problems });
        }
        nextLines = nextLinesOf(state.lines, kind, steps);
        const empty = !nextLines.some((line) => quantityOf(line) > 0);
        records = kind === "remove"
          ? removalRecords(steps, reason, reserved)
          : restoreRecords(steps, stacks, reserved);
        const relevant = reason === REASON.supplierOut ? newer : newer.filter(supplierZero);
        if (kind === "remove" && relevant.length) {
          moves = await prepareDelayedRemoval(context, stockMoves(records), relevant, hold, empty);
          if (!moves) return done({ outcome: "stale" });
        }
        if (empty && !sale) return done({ outcome: "empties" });
      }
      if (sale) {
        if (kind === "restore") {
          const requested = records.map(({ line, quantity }) => stockItemOf(line, quantity));
          const { productProblems, products, rows } = await availableItems(strapi, requested, row, orders, sale);
          if (productProblems) return unavailable(productProblems);
          const current = await variants(strapi, products, rows, trx);
          const replaced = current.flatMap(({ productDocumentId, variantKey }, i) => {
            const original = sale.privateTerms.lines[records[i].position - 1];
            return original?.productDocumentId === productDocumentId && original.variantKey === variantKey
              ? [] : [{ compositeId: requested[i].compositeId, code: "changed" }];
          });
          if (replaced.length) return unavailable(replaced);
          if (reserved) for (const record of records) Object.assign(record, { stockEffect: "reserved", move: "reserve" });
        }
        const shortage = reason === REASON.supplierOut && kind === "remove";
        if (shortage) {
          for (const { position, line, quantity } of records) {
            const previous = missing.find((item) => item.position === position);
            if (previous) previous.quantity = Math.max(previous.quantity, quantity);
            else missing.push({ position, compositeId: line.compositeId, quantity });
          }
        }
        const remaining = structuredClone(missing);
        const effective = kind === "remove" ? applyShortages(records, remaining) : records;
        const removedByBuyer = effective.some((entry) => entry.action === "removed" && entry.reason === REASON.clientRefused);
        nextSale = revisedPricing(sale, nextLines, additions, removedByBuyer ? REASON.clientRefused : undefined);
        nextLines = nextSale.order;
        if (!approval || !sameOffer(approval, nextSale, sale.privateTerms.lines.length)) {
          if (shortage && !approval) {
            const { moved } = await moveRecordStock(moves ?? stockMoves(records), context, hold);
            await publishStockMove(strapi, { trx, onCommit, reason: PUBLICATION_REASON, products: moved, limitLockWait, orderId });
          }
          return done(await proposeChange(strapi, context, sale, nextSale, { kind, reason, lines }, author, missing));
        }
        if (kind === "remove" && missing.length) {
          records = effective;
          moves = stockMoves(records);
          await saveMissingStock(strapi, approval, remaining.filter((item) => item.quantity > 0));
        }
        if (kind === "add") {
          for (const record of records) {
            record.line = lineAt(nextLines, record.position);
            nextBase[record.position - 1] = { ...record.line, added: true };
          }
        }
      }
      const { moved, shortages } = await moveRecordStock(
        moves ?? stockMoves(records),
        context,
        hold
      );
      if (shortages.length) return { shortages };
      await tableOf(trx, orders)
        .where("id", orderId)
        .update({
          [orders.columns.order]: JSON.stringify(nextLines),
          [orders.columns.updatedAt]: new Date(),
          ...(nextBase !== null && {
            [orders.columns.originalItems]: JSON.stringify(nextBase),
          }),
        });
      if (nextSale) await commitPricing(strapi, context, nextSale);
      await insertRecords(trx, changes, orderId, records, author);
      await recordChange(strapi, context, "items", "command", { content: true, accepting: Boolean(approval) });
      const refresh = strapi.service(ORDER_REFRESH_UID);
      if (approval) await refresh.schedule(context, orderId, { proposal: true });
      else await refresh.record(trx, orderId);
      await publishStockMove(strapi, {
        trx, onCommit,
        reason: PUBLICATION_REASON,
        products: moved,
        limitLockWait,
        orderId,
      });
      return done({
        outcome: "changed",
        applied: records.map((record) => ({
          position: record.position,
          name: record.line.name ?? null,
          quantity: record.quantity,
          left: quantityOf(lineAt(nextLines, record.position)),
          stockEffect: record.stockEffect,
          stockBefore: record.stockBefore ?? null,
          ...(kind === "add" && { amount: lineAmountsKop(record.line).totalKop / 100 }),
        })),
        totals: orderAmounts(nextLines),
        ...(missingPromocode && { missingPromocode }),
      });
    },
    kind === "add"
      ? "Cannot add the order items, not enough stock"
      : "Cannot restore the order items, not enough stock"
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
      return { unmatched: [], zeroed: [] };
    }
    const refusal = await currentSale(strapi, context) && await basketRefusal(strapi, context);
    if (refusal) return { refusal };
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
      outcomes.set(key, zeroed?.stockBefore ?? null);
      moved.push(...(zeroed?.moved ?? []));
    }
    await tableOf(trx, orders)
      .where("id", orderId)
      .update({ [orders.columns.stockReserved]: false });
    await publishStockMove(strapi, {
      trx, onCommit,
      reason: PUBLICATION_REASON,
      products: moved,
      limitLockWait,
      orderId,
    });
    const unmatched = [];
    const zeroed = [];
    const listed = new Set();
    for (const line of lines) {
      const item = stockItemOf(line, 0);
      const key = stockKey(item);
      const label = item.name ?? item.compositeId ?? `#${item.odId ?? "?"}`;
      const stockBefore = outcomes.get(key) ?? null;
      if (stockBefore === null) unmatched.push(label);
      else if (!listed.has(key)) {
        listed.add(key);
        zeroed.push({ name: label, stockBefore });
      }
    }
    return { unmatched, zeroed };
  });
  if (result === null) throw new Error(`Order ${orderId} was not found`);
  return result;
};

const loadOrderView = async (strapi, orderId, db = strapi.db.connection) => {
  const orders = getTable(strapi, ORDER_UID, ["order", "originalItems"]);
  const row = await tableOf(db, orders)
    .where("id", orderId)
    .first(orders.columns);
  return row ? orderViewOf(strapi, { ...row, id: orderId }, db) : null;
};

const orderViewOf = async (strapi, { id, order, originalItems }, db) => {
  const current = listOf(order) ?? [];
  const original = listOf(originalItems);
  const base = original ?? current;
  const stacks = outstandingRemovals(
    await readChanges(db, getChangeTables(strapi), id)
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
      ...(line?.promoPricing && { promoPricing: line.promoPricing }),
      ...(line?.salePricing && { salePricing: line.salePricing }),
      ...(now?.packingPending && { packingPending: true }),
      ...(now?.salePricing && { currentPricing: {
        price: now.price, discount: now.discount, salePricing: now.salePricing, promoPricing: now.promoPricing,
      } }),
      originalQuantity: quantityOf(line),
      quantity: quantityOf(now),
      removed,
      ...(original && line?.added === true && { added: true }),
    };
  });
  return {
    changed: original !== null,
    positions,
    totals: orderAmounts(current),
    originalTotals: orderAmounts(original ? base.filter((line) => line?.added !== true) : base),
  };
};

module.exports = {
  orderAmounts,
  isProductIdRepair,
  changeOrderItems,
  consumeOrderStock,
  loadOrderView,
  orderViewOf,
};
