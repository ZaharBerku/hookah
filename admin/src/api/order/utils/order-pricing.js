"use strict";

const { errors } = require("@strapi/utils");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("./order-limits");

const PRODUCT_UID = "api::product.product";
const PROMOCODE_UID = "api::promocode.promocode";
const NO_PROMO_CATEGORIES = new Set(["pod"]);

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
    minAmount: Number(promocode.minAmount || 0),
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
  if (data.checkoutVersion === 2 && promocode) {
    data.promocodeSnapshot = { ...promocode, categories: [...promocode.categories] };
  }
  data.stockReserved = false;
};

module.exports = {
  PRODUCT_UID, NO_PROMO_CATEGORIES, MAX_ORDER_ITEMS, MAX_ITEM_QUANTITY, MAX_COMPOSITE_ID_LENGTH, ERROR_CODES,
  toInteger, invalidOrder, validateColumnLimits, normalizeItems, parseOrderItems, describeItems, shortageError,
  priceAddedItems, prepareOrderData,
};
