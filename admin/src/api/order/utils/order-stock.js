"use strict";

const { isDeepStrictEqual } = require("node:util");
const { errors } = require("@strapi/utils");
const { afterCommit, withTransaction } = require("../../../database/transaction");
const {
  publishForDelivery,
  recordIntent,
} = require("../../../storefront/delivery");
const { stockChangeOfProducts } = require("../../../storefront/catalog-state");
const { deliverStorefront } = require("../../../storefront/refresh");

const { ORDER_UID, STATUS, isDispatched } = require("./order-domain");
const { currentSale, dispatchHeld } = require("../../../order-portal/fulfillment");
const { restorationProblems } = require("../../../order-portal/pricing");
const { statusIntent, statusActor } = require("./order-status");
const { missingStock, clearMissingStock } = require("../../../order-portal/changes");
const { recordEdit, contactFields } = require("../../../order-portal/events");
const { SHIPPING_FIELDS } = require("../../../order-portal/recipient");
const { recipientKey } = require("../../../order-tracking/store");
const { getTable, tableOf } = require("./order-tables");
const {
  PRODUCT_UID, MAX_ORDER_ITEMS, MAX_ITEM_QUANTITY, MAX_COMPOSITE_ID_LENGTH, ERROR_CODES,
  toInteger, invalidOrder, validateColumnLimits, normalizeItems, parseOrderItems, describeItems, shortageError,
  priceAddedItems, prepareOrderData: priceOrderData,
} = require("./order-pricing");

const CANCELLED_STATUS = STATUS.cancelled;
const LOCK_WAIT = { budgetMs: 20 * 1000, publicationMs: 300, intentMs: 1000 };
const BUSY_ERROR_CODES = new Set(["55P03", "57014", "40P01"]);
const RESERVATION_MAX_AGE_MS = 90 * 1000;
const RESERVATION_CLOCK = { now: () => Date.now() };

const getProductTable = (strapi) =>
  getTable(strapi, PRODUCT_UID, [
    "compositeId",
    "odId",
    "numberOf",
    "stockBase",
    "name",
  ]);

const getOrderTable = (strapi) =>
  getTable(strapi, ORDER_UID, [
    "documentId",
    ...SHIPPING_FIELDS, "checkoutVersion", "revision", "contentRevision", "checkedRevision", "checkedAt", "checkedBy",
    "orderStatus",
    "statusChangedAt",
    "statusChangedBy",
    "statusCommentId",
    "cancelReason",
    "paymentMethod",
    "paid",
    "refund",
    "refundAmount",
    "deliveryLoss",
    "deliveryLossChangedAt",
    "deliveryLossMessageId",
    "order",
    "stockReserved",
    "originalItems",
    "promocode",
    "promocodeDiscount",
    "promoTerms",
    "updatedAt",
  ]);

const readStockItems = (order) => {
  const parsed = parseOrderItems(order);
  if (!Array.isArray(parsed)) return { items: [], complete: false };
  let complete = parsed.length > 0;
  const merged = new Map();
  for (const item of parsed) {
    const quantity = toInteger(item?.quantity);
    const odId = toInteger(item?.odId);
    const hasCompositeId =
      typeof item?.compositeId === "string" && item.compositeId.length > 0;
    if (
      quantity === null ||
      quantity <= 0 ||
      (!hasCompositeId && odId === null)
    ) {
      complete = false;
      continue;
    }
    const key = hasCompositeId ? `c:${item.compositeId}` : `o:${odId}`;
    const current = merged.get(key);
    const knownOdId = current?.odId ?? odId;
    merged.set(key, {
      ...(hasCompositeId && { compositeId: item.compositeId }),
      ...(knownOdId !== null && { odId: knownOdId }),
      name: current?.name ?? item.name ?? null,
      quantity: (current?.quantity || 0) + quantity,
    });
  }
  const items = [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, item]) => item);
  return { items, complete };
};

const getStockItems = (order) => readStockItems(order).items;

class StockShortage extends Error {}
class StockRowsChanged extends Error {}

function assertStableCatalog(problems) {
  if (problems.some(({ code }) => code === "catalogChanged")) throw new StockRowsChanged();
}

const stockRows = (trx, table, column, value) =>
  tableOf(trx, table).where(column, value);

const lockStockRows = (trx, table, column, value) =>
  stockRows(trx, table, column, value)
    .orderBy("id")
    .forNoKeyUpdate()
    .select(
      "id",
      table.columns.numberOf,
      table.columns.compositeId,
      table.columns.odId
    );

const movedProducts = (table, rows) =>
  rows.map((row) => ({
    compositeId: row[table.columns.compositeId] ?? undefined,
    odId: row[table.columns.odId] ?? undefined,
  }));

const lockAllStockRows = async (trx, table, column, value, limitLockWait) => {
  let rows = await lockStockRows(trx, table, column, value);
  for (let attempt = 0; attempt < 2 && rows.length > 0; attempt += 1) {
    const [{ count }] = await stockRows(trx, table, column, value).count({
      count: "*",
    });
    if (Number(count) === rows.length) break;
    await limitLockWait();
    rows = await lockStockRows(trx, table, column, value);
  }
  return rows;
};

const addToLockedRows = async (trx, table, column, value, rows, quantity) => {
  const movedStock = trx.raw("?? + ?", [table.columns.numberOf, quantity]);
  const updated = await stockRows(trx, table, column, value)
    .whereIn(
      "id",
      rows.map((row) => row.id)
    )
    .update({
      [table.columns.numberOf]: movedStock,
      [table.columns.stockBase]: movedStock,
    });
  const [{ count }] = await stockRows(trx, table, column, value).count({
    count: "*",
  });
  if (updated !== rows.length || Number(count) !== rows.length) {
    throw new StockRowsChanged();
  }
};

const lookupStockProductByOdId = async (trx, table, item) => {
  const rows = await stockRows(
    trx,
    table,
    table.columns.odId,
    item.odId
  ).distinct(table.columns.compositeId, table.columns.name);
  const products = new Set(rows.map((row) => row[table.columns.compositeId]));
  if (products.size === 0) return { outcome: "missing" };
  if (products.size > 1) return { outcome: "ambiguous" };
  const named = typeof item.name === "string" && item.name.length > 0;
  return named && rows.some((row) => row[table.columns.name] === item.name)
    ? { outcome: "matched", compositeId: rows[0][table.columns.compositeId] }
    : { outcome: "otherProduct" };
};

const matchProductByOdId = async (trx, table, item) =>
  (await lookupStockProductByOdId(trx, table, item)).outcome;

const resolveStockProduct = async (trx, table, item, limitLockWait) => {
  if (item.compositeId !== undefined) {
    await limitLockWait();
    const exact = await stockRows(trx, table, table.columns.compositeId, item.compositeId).first("id");
    if (exact) return { compositeId: item.compositeId };
  }
  if (item.odId === undefined) return null;
  await limitLockWait();
  const { outcome, compositeId } = await lookupStockProductByOdId(trx, table, item);
  return outcome === "matched" ? (compositeId ? { compositeId } : { odId: item.odId }) : null;
};

const createLockWaitLimit = async (trx) => {
  if (trx.client?.dialect !== "postgresql") {
    return { limitLockWait: async () => {}, restoreTimeouts: async () => {} };
  }
  const {
    rows: [previous],
  } = await trx.raw(
    "select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement"
  );
  const deadline = Date.now() + LOCK_WAIT.budgetMs;
  return {
    limitLockWait: async (capMs = Infinity) => {
      const remainingMs = Math.max(
        1,
        Math.floor(Math.min(deadline - Date.now(), capMs))
      );
      await trx.raw(`set local lock_timeout = ${remainingMs}`);
      await trx.raw(`set local statement_timeout = ${remainingMs}`);
    },
    restoreTimeouts: () =>
      trx.raw(
        "select set_config('lock_timeout', ?, true), set_config('statement_timeout', ?, true)",
        [previous.lock, previous.statement]
      ),
  };
};

const reserveInTransaction = async (trx, table, items, limitLockWait, hasTerms) => {
  const shortages = [];
  const moved = [];
  for (const item of items) {
    await limitLockWait();
    let column = table.columns.compositeId;
    let value = item.compositeId;
    let rows =
      value === undefined
        ? []
        : await lockAllStockRows(trx, table, column, value, limitLockWait);
    if (rows.length === 0 && item.odId !== undefined) {
      await limitLockWait();
      const match = await matchProductByOdId(trx, table, item);
      if (match === "ambiguous" || match === "otherProduct") {
        const problem = match === "ambiguous"
          ? "matches several products"
          : `now belongs to a product not named "${item.name}"`;
        const advice = hasTerms
          ? "Check the catalog mapping. Confirmed promo items cannot be edited."
          : "Set the compositeId of that line while the order is cancelled, then restore it.";
        throw invalidOrder(`odId ${item.odId} ${problem}. ${advice}`);
      }
      column = table.columns.odId;
      value = item.odId;
      rows = await lockAllStockRows(trx, table, column, value, limitLockWait);
    }
    const available = rows.length
      ? Math.min(...rows.map((row) => Number(row[table.columns.numberOf])))
      : 0;
    if (rows.length === 0 || available < item.quantity) {
      shortages.push({ item, available });
      continue;
    }
    await addToLockedRows(trx, table, column, value, rows, -item.quantity);
    moved.push(...movedProducts(table, rows));
  }
  return { shortages, moved };
};

const releaseLockedStock = async (trx, table, { column, value, rows }, quantity) => {
  await addToLockedRows(trx, table, column, value, rows, quantity);
  return movedProducts(table, rows);
};

const releaseInTransaction = async (trx, table, items, limitLockWait) => {
  const unreleased = [];
  const moved = [];
  for (const item of items) {
    await limitLockWait();
    let column = table.columns.compositeId;
    let value = item.compositeId;
    let rows =
      value === undefined
        ? []
        : await lockAllStockRows(trx, table, column, value, limitLockWait);
    if (rows.length === 0 && item.odId !== undefined) {
      await limitLockWait();
      if ((await matchProductByOdId(trx, table, item)) === "matched") {
        column = table.columns.odId;
        value = item.odId;
        rows = await lockAllStockRows(trx, table, column, value, limitLockWait);
      }
    }
    if (rows.length === 0) {
      unreleased.push(item);
      continue;
    }
    moved.push(...await releaseLockedStock(trx, table, { column, value, rows }, item.quantity));
  }
  return { unreleased, moved };
};

const resolveOrderId = async (strapi, where) => {
  if (where?.id !== undefined) return where.id;
  const order = await strapi.db.query(ORDER_UID).findOne({ where });
  return order?.id;
};

const lockOrder = (trx, orders, orderId) =>
  tableOf(trx, orders)
    .where("id", orderId)
    .forUpdate()
    .first(...Object.values(orders.columns));

const isStockReserved = (row, orders) => {
  const flag = row[orders.columns.stockReserved];
  return flag === null || flag === undefined
    ? row[orders.columns.orderStatus] !== CANCELLED_STATUS
    : Boolean(flag);
};

const moveStock = async (
  strapi,
  trx,
  products,
  row,
  orders,
  shouldHold,
  limitLockWait
) => {
  if (isStockReserved(row, orders) === shouldHold) {
    return { shortages: [], unreleased: [], moved: [] };
  }
  const { items, complete } = readStockItems(row[orders.columns.order]);
  if (!shouldHold) {
    if (row[orders.columns.checkoutVersion] === 2 && items.length) {
      const missing = await missingStock(strapi, row[orders.columns.documentId]);
      for (const { compositeId, quantity } of missing) {
        const item = items.find((entry) => entry.compositeId === compositeId);
        if (item) item.quantity = Math.max(0, item.quantity - quantity);
      }
    }
    const { unreleased, moved } = await releaseInTransaction(
      trx,
      products,
      items.filter((item) => item.quantity > 0),
      limitLockWait
    );
    return { shortages: [], unreleased, moved };
  }
  const hasTerms = row[orders.columns.promoTerms] != null;
  if (!complete) {
    const advice = hasTerms
      ? "Confirmed promo items cannot be edited. Create a new order instead."
      : "Fix the items while the order is cancelled, then restore it.";
    throw invalidOrder(`The order items are empty or invalid, so its stock cannot be reserved. ${advice}`);
  }
  const { shortages, moved } = await reserveInTransaction(
    trx,
    products,
    items,
    limitLockWait,
    hasTerms
  );
  if (!shortages.length && row[orders.columns.checkoutVersion] === 2) {
    await clearMissingStock(strapi, row[orders.columns.documentId]);
  }
  return { shortages, unreleased: [], moved };
};

const runWithStockLocks = async (strapi, action, shortageMessage) => {
  let shortages = [];
  try {
    return await withTransaction(strapi, async (trx, onCommit) => {
      const { limitLockWait, restoreTimeouts } = await createLockWaitLimit(trx);
      await limitLockWait();
      const result = await action({ trx, limitLockWait, onCommit });
      shortages = result?.shortages ?? [];
      if (shortages.length) throw new StockShortage();
      await restoreTimeouts();
      return result;
    });
  } catch (error) {
    if (
      BUSY_ERROR_CODES.has(error?.code) ||
      error instanceof StockRowsChanged
    ) {
      throw new errors.ApplicationError(
        "The order or its products are being changed by another request. Try again in a moment.",
        { code: ERROR_CODES.stockBusy }
      );
    }
    if (!(error instanceof StockShortage)) throw error;
    throw shortageError(shortages, shortageMessage);
  }
};

const runLockedOrder = (strapi, orderId, action, shortageMessage) =>
  runWithStockLocks(strapi, async (context) => {
    const orders = getOrderTable(strapi);
    const row = await lockOrder(context.trx, orders, orderId);
    return row ? action({ ...context, orderId, row, orders, products: getProductTable(strapi) }) : null;
  }, shortageMessage);

// Hold the confirmed prices until the surrounding order transaction reserves stock.
const prepareOrderData = (strapi, data, pricing) => !pricing && data.order?.[0]?.promoQuoteId === undefined
  ? priceOrderData(strapi, data)
  : runWithStockLocks(strapi, ({ trx }) => priceOrderData(strapi, data, trx, pricing));

// The move limited to the listings that show its products; every listing when they cannot be read.
const stockMoveChange = async (strapi, { products, reason, limitLockWait }) => {
  try {
    await limitLockWait(LOCK_WAIT.publicationMs);
    return await strapi.db.savepoint(() =>
      strapi.db.transaction(({ trx }) => stockChangeOfProducts(strapi, trx, products))
    );
  } catch (error) {
    strapi.log.warn(
      `The listings of ${reason} could not be read, so every listing is refreshed: ${error?.message ?? error}`
    );
    return { products };
  }
};

// A stock move commits only with a durable record of its publication: the publication itself or,
// while the catalog state is busy, an intent published after the commit. Without either it fails.
const publishStockMove = async (
  strapi,
  { trx, onCommit, reason, products, limitLockWait, orderId }
) => {
  if (products.length === 0) return;
  const change = await stockMoveChange(strapi, { products, reason, limitLockWait });
  try {
    await limitLockWait(LOCK_WAIT.publicationMs);
    await strapi.db.savepoint(() => publishForDelivery(strapi, change));
  } catch (error) {
    strapi.log.warn(
      `Storefront publication after ${reason} waits for the commit: ${error?.message ?? error}`
    );
    await limitLockWait(LOCK_WAIT.intentMs);
    await strapi.db.savepoint(() =>
      recordIntent(strapi, change, { orderId })
    );
  }
  try {
    afterCommit({ trx, onCommit }, () => deliverStorefront(strapi, { reason }));
  } catch (error) {
    strapi.log.warn(
      `Storefront refresh after ${reason} was not scheduled: ${error?.message ?? error}`
    );
  }
};

const reserveStockForOrder = async (strapi, orderId) => {
  const startedAt = RESERVATION_CLOCK.now();
  const result = await runLockedOrder(
    strapi,
    orderId,
    async ({ trx, row, orders, products, limitLockWait, onCommit }) => {
      if (row[orders.columns.orderStatus] === CANCELLED_STATUS)
        return { shortages: [] };
      const movesStock = !isStockReserved(row, orders);
      const { shortages, moved } = await moveStock(
        strapi, trx,
        products,
        row,
        orders,
        true,
        limitLockWait
      );
      if (shortages.length === 0) {
        if (RESERVATION_CLOCK.now() - startedAt > RESERVATION_MAX_AGE_MS) {
          throw new errors.ApplicationError(
            "Reserving the stock took too long, the order was not created. Try again.",
            { code: ERROR_CODES.stockBusy }
          );
        }
        await tableOf(trx, orders)
          .where("id", orderId)
          .update({ [orders.columns.stockReserved]: true });
        if (movesStock) {
          await publishStockMove(strapi, {
            trx, onCommit,
            reason: "a new order",
            products: moved,
            limitLockWait,
            orderId,
          });
        }
      }
      return { shortages };
    }
  );
  if (result === null) {
    throw new Error(`Order ${orderId} was not found while reserving its stock`);
  }
};

async function verifyReservation(strapi, context, sale) {
  const lines = parseOrderItems(context.row[context.orders.columns.order]);
  const active = new Map(sale.quote.lines.map((line) => [line.lineId, line]));
  const matches = Array.isArray(lines) && lines.length === sale.quote.lines.length && lines.every((line) => {
    const agreed = active.get(line?.lineId);
    return agreed && agreed.compositeId === line.compositeId && agreed.quantity === line.quantity && active.delete(line.lineId);
  });
  if (matches) {
    const problems = await restorationProblems(strapi, context, sale, lines, { checkStock: false });
    assertStableCatalog(problems);
    if (!problems.length) return;
  }
  throw invalidOrder("The agreed items have changed or are unavailable. Create a new order with the buyer's approval.");
}

const syncOrderUpdate = async (strapi, where, data, onTrackingChange, onRefresh) => {
  const nextStatus =
    typeof data.orderStatus === "string" ? data.orderStatus : undefined;
  const clearsStatus = data.orderStatus === null;
  const hasItems = data.order !== undefined;
  const hasPromo = data.promocode !== undefined || data.promocodeDiscount !== undefined;
  const hasReason = data.cancelReason !== undefined;
  const recipientFields = contactFields.filter((field) => data[field] !== undefined);
  const prepareStatus = statusIntent(strapi, data);
  if (nextStatus === undefined && !clearsStatus && !hasItems && !hasReason && !hasPromo && !recipientFields.length)
    return { statusChanged: false };
  validateColumnLimits(data);
  const orderId = await resolveOrderId(strapi, where);
  if (orderId === undefined || orderId === null)
    return { statusChanged: false };
  const nextItems = hasItems ? parseOrderItems(data.order) : undefined;
  const result = await runLockedOrder(
    strapi,
    orderId,
    async ({ trx, row, orders, products, limitLockWait, onCommit }) => {
      const currentStatus = row[orders.columns.orderStatus];
      const restoring = nextStatus !== undefined && nextStatus !== CANCELLED_STATUS && !isStockReserved(row, orders);
      const sale = (hasItems || hasPromo || restoring) && await currentSale(strapi, { row, orders });
      const hasTerms = sale || row[orders.columns.promoTerms] != null;
      if (hasTerms) {
        delete data.promocode;
        delete data.promocodeDiscount;
      }
      if (clearsStatus && currentStatus !== null) {
        throw invalidOrder("The order status cannot be empty");
      }
      const previous = {
        orderStatus: currentStatus,
        order: row[orders.columns.order],
        originalItems: row[orders.columns.originalItems],
        statusChangedAt: row[orders.columns.statusChangedAt],
        cancelReason: row[orders.columns.cancelReason],
      };
      const stamp = prepareStatus(orderId, previous);
      const changes = Object.fromEntries(Object.entries(stamp).map(([key, value]) => [orders.columns[key], value]));
      let unreleased = [];
      let stockMoved = [];
      if (
        hasItems &&
        !isDeepStrictEqual(
          nextItems,
          parseOrderItems(row[orders.columns.order])
        )
      ) {
        const staysCancelled =
          currentStatus === CANCELLED_STATUS &&
          (nextStatus ?? currentStatus) === CANCELLED_STATUS;
        if (!staysCancelled) {
          throw invalidOrder(
            "Items of an order that is not cancelled cannot be edited. Cancel the order and create a new one instead."
          );
        }
        if (!Array.isArray(nextItems)) {
          throw invalidOrder("Order items must be a list");
        }
        if (hasTerms || nextItems.some((item) => item?.promoPricing !== undefined || item?.promoQuoteId !== undefined || item?.salePricing !== undefined)) {
          throw invalidOrder("Confirmed promo prices cannot be edited");
        }
        changes[orders.columns.order] = JSON.stringify(nextItems);
      }
      const statusChanged = nextStatus !== undefined && nextStatus !== currentStatus;
      const actor = statusActor(orderId);
      if (statusChanged && isDispatched(nextStatus) && actor !== "carrier" &&
          ((row[orders.columns.checkedRevision] != null && contactFields.some((field) =>
            Object.hasOwn(data, field) && !isDeepStrictEqual(row[orders.columns[field]], data[field]))) ||
          await dispatchHeld(strapi, { row, orders, completing: nextStatus === STATUS.done }))) {
        throw new errors.ValidationError("Review this order with a manager before dispatch or completion.", {
          code: ERROR_CODES.dispatchBlocked,
        });
      }
      if (nextStatus !== undefined) {
        const shouldHold = nextStatus !== CANCELLED_STATUS;
        const movesStock = isStockReserved(row, orders) !== shouldHold;
        if (restoring && sale) await verifyReservation(strapi, { trx, row, orders }, sale);
        const moved = await moveStock(
          strapi, trx,
          products,
          row,
          orders,
          shouldHold,
          limitLockWait
        );
        if (moved.shortages.length) return { shortages: moved.shortages };
        if (movesStock) stockMoved = moved.moved;
        unreleased = moved.unreleased;
        changes[orders.columns.orderStatus] = nextStatus;
        changes[orders.columns.stockReserved] = shouldHold;
      }
      await recordEdit(strapi, { trx, row, orders }, data, {
        status: nextStatus, statusChanged, reasonChanged: stamp.cancelReason !== undefined && stamp.cancelReason !== previous.cancelReason,
        itemsChanged: Object.hasOwn(changes, orders.columns.order), actor,
      });
      const recipient = Object.fromEntries(SHIPPING_FIELDS.map((field) => [field, row[orders.columns[field]]]));
      const edited = Object.fromEntries(recipientFields.map((field) => [field, data[field]]));
      const recipientChanged = recipientFields.length > 0 && recipientKey(recipient) !== recipientKey({ ...recipient, ...edited });
      if (statusChanged || recipientChanged) {
        const next = { orderStatus: nextStatus ?? currentStatus, ...stamp };
        const tracked = await onTrackingChange(trx, orderId, previous, next, recipientChanged);
        if (tracked && recipientChanged) {
          for (const field of recipientFields) changes[orders.columns[field]] = data[field];
        }
      }
      if (Object.keys(changes).length) {
        await tableOf(trx, orders).where("id", orderId).update(changes);
      }
      if (statusChanged || Object.hasOwn(changes, orders.columns.order) ||
          (stamp.cancelReason !== undefined && stamp.cancelReason !== previous.cancelReason)) {
        await onRefresh?.({ trx, onCommit }, orderId);
      }
      await publishStockMove(strapi, {
        trx, onCommit,
        reason: "an order status change",
        products: stockMoved,
        limitLockWait,
        orderId,
      });
      return {
        shortages: [],
        unreleased,
        statusChanged,
        recipientSaved: recipientFields.some((field) => Object.hasOwn(changes, orders.columns[field])),
      };
    },
    "Cannot restore the order, not enough stock"
  );
  if (result === null) return { statusChanged: false };
  if (result.unreleased.length) {
    strapi.log.error(
      `Order ${orderId} was cancelled, but no product matches these lines, so their stock was not returned: ${describeItems(result.unreleased)}`
    );
  }
  if (hasItems) delete data.order;
  if (result.recipientSaved) for (const field of recipientFields) delete data[field];
  if (nextStatus !== undefined || clearsStatus) delete data.orderStatus;
  return { statusChanged: result.statusChanged };
};

module.exports = {
  ORDER_UID,
  BUSY_ERROR_CODES,
  createLockWaitLimit,
  LOCK_WAIT,
  RESERVATION_MAX_AGE_MS,
  RESERVATION_CLOCK,
  CANCELLED_STATUS,
  ERROR_CODES,
  MAX_ORDER_ITEMS,
  MAX_ITEM_QUANTITY,
  MAX_COMPOSITE_ID_LENGTH,
  StockRowsChanged,
  assertStableCatalog,
  toInteger,
  normalizeItems,
  getStockItems,
  getTable,
  getProductTable,
  tableOf,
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
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
};
