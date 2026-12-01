"use strict";

const { isDeepStrictEqual } = require("node:util");
const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const ORDER_UID = "api::order.order";
const PROMOCODE_UID = "api::promocode.promocode";
const MAX_ORDER_ITEMS = 20;
const MAX_ITEM_QUANTITY = 20;
const MAX_COMPOSITE_ID_LENGTH = 200;
const CANCELLED_STATUS = "Скасовано";

const STRING_FIELD_LIMITS = {
  name: 255,
  lastName: 255,
  phoneNumber: 255,
  idempotencyKey: 255,
  requestHash: 255,
  address: 1000,
  department: 1000,
};

const ERROR_CODES = {
  invalidOrder: "INVALID_ORDER",
  outOfStock: "OUT_OF_STOCK",
  promocodeInvalid: "PROMOCODE_INVALID",
  stockBusy: "STOCK_BUSY",
};

const LOCK_WAIT = { budgetMs: 20 * 1000 };
const LOCK_TIMEOUT_CODE = "55P03";

const isValidQuantity = (value) =>
  Number.isInteger(value) && value > 0 && value <= MAX_ITEM_QUANTITY;

const toInteger = (value) => {
  const number = typeof value === "string" ? Number(value) : value;
  return Number.isInteger(number) ? number : null;
};

const invalidOrder = (message = "Order is invalid") =>
  new errors.ValidationError(message, { code: ERROR_CODES.invalidOrder });

const validateFields = (data) => {
  for (const [field, max] of Object.entries(STRING_FIELD_LIMITS)) {
    const value = data[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || value.length > max) {
      throw invalidOrder(`Order field "${field}" is invalid`);
    }
  }
};

const normalizeItems = (rawItems) => {
  if (
    !Array.isArray(rawItems) ||
    rawItems.length === 0 ||
    rawItems.length > MAX_ORDER_ITEMS
  ) {
    throw invalidOrder("Order items are invalid");
  }
  return rawItems.map((item) => {
    if (!isValidQuantity(item?.quantity)) {
      throw invalidOrder("Order items are invalid");
    }
    const { compositeId } = item;
    if (
      typeof compositeId === "string" &&
      compositeId.length > 0 &&
      compositeId.length <= MAX_COMPOSITE_ID_LENGTH
    ) {
      return { compositeId, quantity: item.quantity };
    }
    const odId = toInteger(item.odId);
    if (compositeId === undefined && odId !== null) {
      return { odId, quantity: item.quantity };
    }
    throw invalidOrder("Order items are invalid");
  });
};

const getTable = (strapi, uid, attributes) => {
  const meta = strapi.db.metadata.get(uid);
  return {
    name: meta.tableName,
    schema: strapi.db.getSchemaName?.(),
    columns: Object.fromEntries(
      attributes.map((attribute) => [
        attribute,
        meta.attributes[attribute].columnName,
      ])
    ),
  };
};

const getProductTable = (strapi) =>
  getTable(strapi, PRODUCT_UID, ["compositeId", "odId", "numberOf"]);

const getOrderTable = (strapi) =>
  getTable(strapi, ORDER_UID, ["status", "order", "stockReserved"]);

const tableOf = (db, table) =>
  table.schema ? db(table.name).withSchema(table.schema) : db(table.name);

const pickCanonicalRows = (rows) => {
  const byCompositeId = new Map();
  for (const row of rows) {
    if (!row.compositeId) continue;
    const current = byCompositeId.get(row.compositeId);
    const isPreferred =
      !current ||
      (row.locale === "uk" && current.locale !== "uk") ||
      (row.locale === current.locale && row.id < current.id);
    if (isPreferred) byCompositeId.set(row.compositeId, row);
  }
  return byCompositeId;
};

const loadProductRows = async (strapi, items) => {
  const compositeIds = items.flatMap((item) => item.compositeId ?? []);
  const odIds = items.flatMap((item) => item.odId ?? []);
  const conditions = [];
  if (compositeIds.length) {
    conditions.push({ compositeId: { $in: compositeIds } });
  }
  if (odIds.length) conditions.push({ odId: { $in: odIds } });
  return strapi.db.query(PRODUCT_UID).findMany({
    where: { $or: conditions },
    populate: { category: true },
  });
};

const resolveItems = async (strapi, rawItems) => {
  const requested = normalizeItems(rawItems);
  const rows = await loadProductRows(strapi, requested);
  const byCompositeId = pickCanonicalRows(rows);
  const byOdId = new Map();
  const ambiguousOdIds = new Set();
  for (const row of rows) {
    if (row.odId == null || !byCompositeId.has(row.compositeId)) continue;
    const known = byOdId.get(row.odId);
    if (known && known.compositeId !== row.compositeId) {
      ambiguousOdIds.add(row.odId);
    }
    byOdId.set(row.odId, byCompositeId.get(row.compositeId));
  }

  const merged = new Map();
  const missing = [];
  for (const item of requested) {
    if (ambiguousOdIds.has(item.odId)) {
      throw invalidOrder(
        `odId ${item.odId} matches several products, use compositeId`
      );
    }
    const product =
      item.compositeId !== undefined
        ? byCompositeId.get(item.compositeId)
        : byOdId.get(item.odId);
    if (!product) {
      missing.push(item);
      continue;
    }
    const current = merged.get(product.compositeId);
    merged.set(product.compositeId, {
      product,
      quantity: (current?.quantity || 0) + item.quantity,
    });
  }
  const items = [...merged.values()].sort((a, b) =>
    a.product.compositeId < b.product.compositeId ? -1 : 1
  );
  if (missing.length) {
    throw outOfStockError([
      ...findShortItems(rows, items),
      ...missing.map((item) => ({
        ...unavailableDetails(item),
        missing: true,
      })),
    ]);
  }
  if (items.some((item) => item.quantity > MAX_ITEM_QUANTITY)) {
    throw invalidOrder("Order items are invalid");
  }
  return items;
};

const findShortItems = (rows, items) => {
  const available = new Map();
  for (const row of rows) {
    if (!row.compositeId) continue;
    const stock = Number(row.numberOf) || 0;
    const current = available.get(row.compositeId);
    available.set(
      row.compositeId,
      current === undefined ? stock : Math.min(current, stock)
    );
  }
  return items.flatMap(({ product, quantity }) => {
    const stock = available.get(product.compositeId) ?? 0;
    if (quantity <= stock) return [];
    return [
      unavailableDetails(
        {
          compositeId: product.compositeId,
          odId: product.odId ?? null,
          name: product.name,
          quantity,
        },
        stock
      ),
    ];
  });
};

const unavailableDetails = (item, available = 0) => ({
  compositeId: item.compositeId ?? null,
  odId: item.odId ?? null,
  name: item.name ?? null,
  requested: item.quantity,
  available: Math.max(0, available),
});

const outOfStockError = (items, message = "Not enough stock for") => {
  const names = items
    .map((item) => item.name || item.compositeId || `#${item.odId}`)
    .join(", ");
  return new errors.ApplicationError(`${message}: ${names}`, {
    code: ERROR_CODES.outOfStock,
    items,
  });
};

const resolvePromocode = async (strapi, name, amount) => {
  if (name === undefined || name === null || name === "") return null;
  const fail = () => {
    throw new errors.ApplicationError("Promocode is not valid", {
      code: ERROR_CODES.promocodeInvalid,
    });
  };
  if (typeof name !== "string") fail();
  const promocode = await strapi.db.query(PROMOCODE_UID).findOne({
    where: { name, publishedAt: { $notNull: true } },
    populate: { categories: true },
  });
  const now = Date.now();
  const isActive =
    promocode &&
    promocode.numberOfUses > 0 &&
    now >= new Date(promocode.dateStart).getTime() &&
    now <= new Date(promocode.dateEnd).getTime() &&
    Number(promocode.minAmount || 0) <= amount;
  if (!isActive) fail();
  return {
    name: promocode.name,
    discount: Number(promocode.discount) || 0,
    categories: new Set((promocode.categories || []).map((item) => item.name)),
  };
};

const buildOrderItems = (items, promocode) =>
  items.map(({ product, quantity }) => {
    const productDiscount = Number(product.discount) || 0;
    const applyPromocode =
      promocode && promocode.categories.has(product.category?.name);
    return {
      id: product.id,
      compositeId: product.compositeId,
      odId: product.odId ?? null,
      name: product.name,
      price: Number(product.price),
      discount: applyPromocode ? promocode.discount : productDiscount,
      quantity,
    };
  });

const parseOrderItems = (order) => {
  if (typeof order !== "string") return order;
  try {
    return JSON.parse(order);
  } catch {
    return null;
  }
};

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
    merged.set(key, {
      ...(hasCompositeId ? { compositeId: item.compositeId } : { odId }),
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

const stockRows = (trx, table, item) => {
  const column =
    item.compositeId !== undefined
      ? table.columns.compositeId
      : table.columns.odId;
  return tableOf(trx, table).where(column, item.compositeId ?? item.odId);
};

const createLockWaitLimit = (trx) => {
  if (trx.client?.dialect !== "postgresql") return async () => {};
  const deadline = Date.now() + LOCK_WAIT.budgetMs;
  return async () => {
    const remainingMs = Math.max(1, Math.floor(deadline - Date.now()));
    await trx.raw(`set local lock_timeout = ${remainingMs}`);
  };
};

const reserveInTransaction = async (trx, table, items, limitLockWait) => {
  const shortages = [];
  for (const item of items) {
    await limitLockWait();
    const rows = await stockRows(trx, table, item)
      .forUpdate()
      .select(table.columns.numberOf);
    const updated = await stockRows(trx, table, item)
      .andWhere(table.columns.numberOf, ">=", item.quantity)
      .update({
        [table.columns.numberOf]: trx.raw("?? - ?", [
          table.columns.numberOf,
          item.quantity,
        ]),
      });
    if (rows.length === 0 || updated !== rows.length) {
      const stock = rows.map((row) => Number(row[table.columns.numberOf]));
      shortages.push({
        item,
        available: rows.length ? Math.min(...stock) : 0,
      });
    }
  }
  return shortages;
};

const releaseInTransaction = async (trx, table, items, limitLockWait) => {
  for (const item of items) {
    await limitLockWait();
    await stockRows(trx, table, item).update({
      [table.columns.numberOf]: trx.raw("?? + ?", [
        table.columns.numberOf,
        item.quantity,
      ]),
    });
  }
};

const shortageError = (shortages, message) =>
  outOfStockError(
    shortages.map(({ item, available }) => unavailableDetails(item, available)),
    message
  );

const prepareOrderData = async (strapi, data) => {
  validateFields(data);
  const items = await resolveItems(strapi, data.order);
  const amount = items.reduce(
    (sum, { product, quantity }) =>
      sum + Math.floor(Number(product.price) * quantity),
    0
  );
  const promocode = await resolvePromocode(strapi, data.promocode, amount);
  data.order = buildOrderItems(items, promocode);
  data.promocode = promocode ? promocode.name : null;
  data.promocodeDiscount = promocode ? promocode.discount : 0;
  data.stockReserved = false;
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
    .first(
      orders.columns.status,
      orders.columns.order,
      orders.columns.stockReserved
    );

const isStockReserved = (row, orders) => {
  const flag = row[orders.columns.stockReserved];
  return flag === null || flag === undefined
    ? row[orders.columns.status] !== CANCELLED_STATUS
    : Boolean(flag);
};

const moveStock = async (
  trx,
  products,
  row,
  orders,
  shouldHold,
  limitLockWait
) => {
  if (isStockReserved(row, orders) === shouldHold) return [];
  const { items, complete } = readStockItems(row[orders.columns.order]);
  if (!shouldHold) {
    await releaseInTransaction(trx, products, items, limitLockWait);
    return [];
  }
  if (!complete) {
    throw invalidOrder(
      "The order items are empty or invalid, so its stock cannot be reserved. Fix the items while the order is cancelled, then restore it."
    );
  }
  return reserveInTransaction(trx, products, items, limitLockWait);
};

const runLockedOrder = async (strapi, orderId, action, shortageMessage) => {
  const orders = getOrderTable(strapi);
  const products = getProductTable(strapi);
  let shortages = [];
  try {
    return await strapi.db.connection.transaction(async (trx) => {
      const limitLockWait = createLockWaitLimit(trx);
      await limitLockWait();
      const row = await lockOrder(trx, orders, orderId);
      if (!row) return null;
      const result = await action({
        trx,
        row,
        orders,
        products,
        limitLockWait,
      });
      shortages = result.shortages;
      if (shortages.length) throw new StockShortage();
      return result;
    });
  } catch (error) {
    if (error?.code === LOCK_TIMEOUT_CODE) {
      throw new errors.ApplicationError(
        "The order or its products are being changed by another request. Try again in a moment.",
        { code: ERROR_CODES.stockBusy }
      );
    }
    if (!(error instanceof StockShortage)) throw error;
    throw shortageError(shortages, shortageMessage);
  }
};

const reserveStockForOrder = async (strapi, orderId) => {
  const result = await runLockedOrder(
    strapi,
    orderId,
    async ({ trx, row, orders, products, limitLockWait }) => {
      if (row[orders.columns.status] === CANCELLED_STATUS)
        return { shortages: [] };
      const shortages = await moveStock(
        trx,
        products,
        row,
        orders,
        true,
        limitLockWait
      );
      if (shortages.length === 0) {
        await tableOf(trx, orders)
          .where("id", orderId)
          .update({ [orders.columns.stockReserved]: true });
      }
      return { shortages };
    }
  );
  if (result === null) {
    throw new Error(`Order ${orderId} was not found while reserving its stock`);
  }
};

const syncOrderUpdate = async (strapi, where, data) => {
  const nextStatus = typeof data.status === "string" ? data.status : undefined;
  const hasItems = data.order !== undefined;
  if (nextStatus === undefined && !hasItems) return;
  const orderId = await resolveOrderId(strapi, where);
  if (orderId === undefined || orderId === null) return;
  const nextItems = hasItems ? parseOrderItems(data.order) : undefined;
  const result = await runLockedOrder(
    strapi,
    orderId,
    async ({ trx, row, orders, products, limitLockWait }) => {
      const currentStatus = row[orders.columns.status];
      const changes = {};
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
        changes[orders.columns.order] = JSON.stringify(nextItems);
      }
      if (nextStatus !== undefined) {
        const shouldHold = nextStatus !== CANCELLED_STATUS;
        const shortages = await moveStock(
          trx,
          products,
          row,
          orders,
          shouldHold,
          limitLockWait
        );
        if (shortages.length) return { shortages };
        changes[orders.columns.status] = nextStatus;
        changes[orders.columns.stockReserved] = shouldHold;
      }
      if (Object.keys(changes).length) {
        await tableOf(trx, orders).where("id", orderId).update(changes);
      }
      return { shortages: [] };
    },
    "Cannot restore the order, not enough stock"
  );
  if (result === null) return;
  if (hasItems) delete data.order;
  if (nextStatus !== undefined) delete data.status;
};

module.exports = {
  ORDER_UID,
  LOCK_WAIT,
  CANCELLED_STATUS,
  ERROR_CODES,
  MAX_ORDER_ITEMS,
  MAX_ITEM_QUANTITY,
  normalizeItems,
  getStockItems,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
};
