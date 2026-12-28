"use strict";

const { isDeepStrictEqual } = require("node:util");
const { errors } = require("@strapi/utils");
const {
  publishForDelivery,
  recordIntent,
} = require("../../../storefront/delivery");
const { deliverStorefront } = require("../../../storefront/refresh");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("./order-limits");

const PRODUCT_UID = "api::product.product";
const ORDER_UID = "api::order.order";
const PROMOCODE_UID = "api::promocode.promocode";
const NO_PROMO_CATEGORIES = new Set(["pod"]);
const CANCELLED_STATUS = "Скасовано";

const STRING_FIELD_LIMITS = {
  name: 255,
  lastName: 255,
  phoneNumber: 255,
  idempotencyKey: 255,
  requestHash: 255,
  address: 1000,
  department: 1000,
  street: 255,
  house: 255,
  apartment: 255,
};

const ERROR_CODES = {
  invalidOrder: "INVALID_ORDER",
  outOfStock: "OUT_OF_STOCK",
  promocodeInvalid: "PROMOCODE_INVALID",
  stockBusy: "STOCK_BUSY",
  orderLimit: "ORDER_LIMIT",
};

const LOCK_WAIT = { budgetMs: 20 * 1000, publicationMs: 300, intentMs: 1000 };
const BUSY_ERROR_CODES = new Set(["55P03", "57014", "40P01"]);
const RESERVATION_MAX_AGE_MS = 90 * 1000;
const RESERVATION_CLOCK = { now: () => Date.now() };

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

const VARCHAR_FIELDS = [
  "name",
  "lastName",
  "phoneNumber",
  "idempotencyKey",
  "requestHash",
  "promocode",
  "street",
  "house",
  "apartment",
];

const validateColumnLimits = (data) => {
  for (const field of VARCHAR_FIELDS) {
    const value = data[field];
    if (typeof value === "string" && Array.from(value).length > 255) {
      throw invalidOrder(`Order field "${field}" is too long`);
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
  getTable(strapi, PRODUCT_UID, [
    "compositeId",
    "odId",
    "numberOf",
    "stockBase",
    "name",
  ]);

const getOrderTable = (strapi) =>
  getTable(strapi, ORDER_UID, [
    "orderStatus",
    "statusChangedAt",
    "order",
    "stockReserved",
    "originalItems",
    "promocode",
    "promocodeDiscount",
    "updatedAt",
  ]);

const tableOf = (db, table) =>
  table.schema ? db(table.name).withSchema(table.schema) : db(table.name);

const pickCanonicalRows = (rows) => {
  const byCompositeId = new Map();
  for (const row of rows) {
    if (!row.compositeId || !row.publishedAt) continue;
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

const matchItems = async (strapi, requested, canUseOdId = () => true) => {
  const rows = await loadProductRows(strapi, requested);
  const byCompositeId = pickCanonicalRows(rows);
  const knownCompositeIds = new Set(rows.map(({ compositeId }) => compositeId));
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

  const matches = requested.map((item) => {
    const exact = byCompositeId.get(item.compositeId);
    const unpublished = !exact && knownCompositeIds.has(item.compositeId);
    const useOdId = !exact && !unpublished && canUseOdId(item);
    const ambiguous = useOdId && ambiguousOdIds.has(item.odId);
    const product = exact ?? (useOdId && !ambiguous ? byOdId.get(item.odId) : undefined);
    return { item, product, ambiguous, unpublished };
  });
  return { rows, matches };
};

const resolveItems = async (strapi, rawItems) => {
  const { rows, matches } = await matchItems(strapi, normalizeItems(rawItems));
  const merged = new Map();
  const missing = [];
  for (const { item, product, ambiguous } of matches) {
    if (ambiguous) {
      throw invalidOrder(
        `odId ${item.odId} matches several products, use compositeId`
      );
    }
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

const describeItems = (items) =>
  items
    .map((item) => item.name || item.compositeId || `#${item.odId}`)
    .join(", ");

const outOfStockError = (items, message = "Not enough stock for") =>
  new errors.ApplicationError(`${message}: ${describeItems(items)}`, {
    code: ERROR_CODES.outOfStock,
    items,
  });

const findPromocode = (strapi, name) =>
  strapi.db.query(PROMOCODE_UID).findOne({
    where: { name, publishedAt: { $notNull: true } },
    populate: { categories: true },
  });

const promocodeCategories = (promocode) =>
  new Set((promocode.categories || []).map((item) => item.name));

const resolvePromocode = async (strapi, name, amount) => {
  if (name === undefined || name === null || name === "") return null;
  const fail = () => {
    throw new errors.ApplicationError("Promocode is not valid", {
      code: ERROR_CODES.promocodeInvalid,
    });
  };
  if (typeof name !== "string") fail();
  const promocode = await findPromocode(strapi, name);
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
    categories: promocodeCategories(promocode),
  };
};

const buildOrderItems = (items, promocode) =>
  items.map(({ product, quantity }) => {
    const noPromo = NO_PROMO_CATEGORIES.has(product.category?.name);
    const productDiscount = noPromo ? 0 : Number(product.discount) || 0;
    const applyPromocode =
      !noPromo && promocode && promocode.categories.has(product.category?.name);
    return {
      id: product.id,
      compositeId: product.compositeId,
      odId: product.odId ?? null,
      name: product.name,
      price: Number(product.price),
      discount: applyPromocode ? promocode.discount : productDiscount,
      quantity,
      category: product.category?.name ?? null,
    };
  });

const priceAddedItems = async (strapi, requested, row, orders) => {
  const { matches } = await matchItems(strapi, requested, ({ compositeId }) => !/x\d+$/i.test(compositeId));
  const productProblems = matches
    .filter(({ product }) => !product)
    .map(({ item, unpublished, ambiguous }) => ({
      compositeId: item.compositeId,
      code: unpublished ? "unpublished" : ambiguous ? "ambiguous" : "missing",
    }));
  if (productProblems.length) return { productProblems };

  const name = row[orders.columns.promocode];
  const discount = Number(row[orders.columns.promocodeDiscount]) || 0;
  const promos = name ? await strapi.db.query(PROMOCODE_UID).findMany({
    where: { name },
    populate: { categories: true },
    orderBy: { id: "asc" },
  }) : [];
  const promo = promos.find(({ publishedAt }) => publishedAt) ?? promos[0];
  const items = buildOrderItems(
    matches.map(({ product, item }) => ({ product, quantity: item.quantity })),
    promo && { discount, categories: promocodeCategories(promo) }
  );
  return { items, missingPromocode: name && !promo ? name : null };
};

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

const reserveInTransaction = async (trx, table, items, limitLockWait) => {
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
      if (match === "ambiguous") {
        throw invalidOrder(
          `odId ${item.odId} matches several products. Set the compositeId of that line while the order is cancelled, then restore it.`
        );
      }
      if (match === "otherProduct") {
        throw invalidOrder(
          `odId ${item.odId} now belongs to a product not named "${item.name}". Set the compositeId of that line while the order is cancelled, then restore it.`
        );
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
    await addToLockedRows(trx, table, column, value, rows, item.quantity);
    moved.push(...movedProducts(table, rows));
  }
  return { unreleased, moved };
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
      NO_PROMO_CATEGORIES.has(product.category?.name)
        ? sum
        : sum + Math.floor(Number(product.price) * quantity),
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
      orders.columns.orderStatus,
      orders.columns.statusChangedAt,
      orders.columns.order,
      orders.columns.stockReserved,
      orders.columns.originalItems,
      orders.columns.promocode,
      orders.columns.promocodeDiscount
    );

const isStockReserved = (row, orders) => {
  const flag = row[orders.columns.stockReserved];
  return flag === null || flag === undefined
    ? row[orders.columns.orderStatus] !== CANCELLED_STATUS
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
  if (isStockReserved(row, orders) === shouldHold) {
    return { shortages: [], unreleased: [], moved: [] };
  }
  const { items, complete } = readStockItems(row[orders.columns.order]);
  if (!shouldHold) {
    const { unreleased, moved } = await releaseInTransaction(
      trx,
      products,
      items,
      limitLockWait
    );
    return { shortages: [], unreleased, moved };
  }
  if (!complete) {
    throw invalidOrder(
      "The order items are empty or invalid, so its stock cannot be reserved. Fix the items while the order is cancelled, then restore it."
    );
  }
  const { shortages, moved } = await reserveInTransaction(
    trx,
    products,
    items,
    limitLockWait
  );
  return { shortages, unreleased: [], moved };
};

// Inside a Document Service write the stock moves in the same transaction as
// the order row; the savepoint undoes only this work when it fails.
const withOrderTransaction = (strapi, work) => {
  const run = () =>
    strapi.db.transaction(({ trx, onCommit }) => work(trx, onCommit));
  return strapi.db.inTransaction() ? strapi.db.savepoint(run) : run();
};

const runLockedOrder = async (strapi, orderId, action, shortageMessage) => {
  const orders = getOrderTable(strapi);
  const products = getProductTable(strapi);
  let shortages = [];
  try {
    return await withOrderTransaction(strapi, async (trx, onCommit) => {
      const { limitLockWait, restoreTimeouts } = await createLockWaitLimit(trx);
      await limitLockWait();
      const row = await lockOrder(trx, orders, orderId);
      const result = row
        ? await action({ trx, row, orders, products, limitLockWait, onCommit })
        : null;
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

// A stock move commits only with a durable record of its publication: the publication itself or,
// while the catalog state is busy, an intent published after the commit. Without either it fails.
const publishStockMove = async (
  strapi,
  { onCommit, reason, products, limitLockWait, orderId }
) => {
  if (products.length === 0) return;
  try {
    await limitLockWait(LOCK_WAIT.publicationMs);
    await strapi.db.savepoint(() => publishForDelivery(strapi, { products }));
  } catch (error) {
    strapi.log.warn(
      `Storefront publication after ${reason} waits for the commit: ${error?.message ?? error}`
    );
    await limitLockWait(LOCK_WAIT.intentMs);
    await strapi.db.savepoint(() =>
      recordIntent(strapi, { products }, { orderId })
    );
  }
  try {
    onCommit(() => deliverStorefront(strapi, { reason }));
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
        trx,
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
            onCommit,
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

const syncOrderUpdate = async (strapi, where, data, onStatusChange) => {
  const nextStatus =
    typeof data.orderStatus === "string" ? data.orderStatus : undefined;
  const clearsStatus = data.orderStatus === null;
  const hasItems = data.order !== undefined;
  if (nextStatus === undefined && !clearsStatus && !hasItems)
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
      if (clearsStatus && currentStatus !== null) {
        throw invalidOrder("The order status cannot be empty");
      }
      const changes = {};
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
        changes[orders.columns.order] = JSON.stringify(nextItems);
      }
      if (nextStatus !== undefined) {
        const shouldHold = nextStatus !== CANCELLED_STATUS;
        const movesStock = isStockReserved(row, orders) !== shouldHold;
        const moved = await moveStock(
          trx,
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
      const statusChanged = nextStatus !== undefined && nextStatus !== currentStatus;
      if (statusChanged) {
        await onStatusChange(trx, orderId, {
          orderStatus: currentStatus,
          order: row[orders.columns.order],
          originalItems: row[orders.columns.originalItems],
          statusChangedAt: row[orders.columns.statusChangedAt],
        });
      }
      if (Object.keys(changes).length) {
        await tableOf(trx, orders).where("id", orderId).update(changes);
      }
      await publishStockMove(strapi, {
        onCommit,
        reason: "an order status change",
        products: stockMoved,
        limitLockWait,
        orderId,
      });
      return {
        shortages: [],
        unreleased,
        statusChanged,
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
  if (nextStatus !== undefined) delete data.orderStatus;
  return { statusChanged: result.statusChanged };
};

module.exports = {
  ORDER_UID,
  BUSY_ERROR_CODES,
  createLockWaitLimit,
  NO_PROMO_CATEGORIES,
  LOCK_WAIT,
  RESERVATION_MAX_AGE_MS,
  RESERVATION_CLOCK,
  CANCELLED_STATUS,
  ERROR_CODES,
  MAX_ORDER_ITEMS,
  MAX_ITEM_QUANTITY,
  MAX_COMPOSITE_ID_LENGTH,
  StockRowsChanged,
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
  releaseInTransaction,
  reserveInTransaction,
  runLockedOrder,
  publishStockMove,
  priceAddedItems,
  prepareOrderData,
  reserveStockForOrder,
  syncOrderUpdate,
};
