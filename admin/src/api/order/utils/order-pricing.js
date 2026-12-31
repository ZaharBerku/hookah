"use strict";

const { isDeepStrictEqual } = require("node:util");
const { errors } = require("@strapi/utils");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("./order-limits");
const { costTerms, costOrderItems, costQuote } = require("./order-cost");

const PRODUCT_UID = "api::product.product";
const PROMOCODE_UID = "api::promocode.promocode";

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
  promocodeMinimum: "PROMOCODE_MIN_AMOUNT",
  promocodeChanged: "PROMOCODE_CHANGED",
  stockBusy: "STOCK_BUSY",
  dispatchBlocked: "ORDER_DISPATCH_BLOCKED",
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

const normalizeItems = (rawItems, requireCompositeId = false) => {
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
      !compositeId.includes("\0") &&
      compositeId.length <= MAX_COMPOSITE_ID_LENGTH
    ) {
      return { compositeId, quantity: item.quantity };
    }
    const odId = toInteger(item.odId);
    if (!requireCompositeId && compositeId === undefined && odId !== null) {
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

const pricingRows = async (strapi, uid, params, lock) => {
  if (lock) {
    // A publish can replace a row while the lock waits. Read prices in a fresh statement after the wait.
    await strapi.db.queryBuilder(uid).select("id").where(params.where).orderBy(params.orderBy).forUpdate().execute();
  }
  return strapi.db.query(uid).findMany(params);
};

const productOrder = [{ compositeId: "asc" }, { id: "asc" }];

const productWhere = (items, candidates = []) => {
  const compositeIds = [...new Set([...items, ...candidates].flatMap((item) => item.compositeId ?? []))];
  const odIds = [...new Set(items.flatMap((item) => item.odId ?? []))];
  const documentIds = [...new Set(candidates.map(({ documentId }) => documentId))];
  const conditions = [];
  if (compositeIds.length) {
    conditions.push({ compositeId: { $in: compositeIds } });
  }
  if (odIds.length) conditions.push({ odId: { $in: odIds } });
  if (documentIds.length) conditions.push({ documentId: { $in: documentIds } });
  return { $or: conditions };
};

const lockChangeProducts = async (strapi, requested) => {
  const products = strapi.db.query(PRODUCT_UID);
  const candidates = await products.findMany({
    select: ["id", "documentId", "compositeId", "odId", "locale", "publishedAt"],
    where: productWhere(requested), orderBy: productOrder,
  });
  // Lock the whole batch in one order, including translations and drafts with no article.
  const where = productWhere(requested, candidates);
  const locked = await strapi.db.queryBuilder(PRODUCT_UID).select("id").where(where)
    .orderBy(productOrder).forUpdate().execute();
  const rows = await products.findMany({ where, orderBy: productOrder, populate: { category: true } });
  if (locked.length !== rows.length || locked.some(({ id }, i) => id !== rows[i].id)) return null;
  const direct = rows.filter((row) => requested.some((item) =>
    (item.odId != null && item.odId === row.odId) || (item.compositeId != null && item.compositeId === row.compositeId)));
  const identity = ({ id, documentId, compositeId, odId, locale, publishedAt }) =>
    [id, documentId, compositeId, odId, locale, Boolean(publishedAt)];
  return isDeepStrictEqual(candidates.map(identity), direct.map(identity)) ? rows : null;
};

const matchItems = (rows, requested, canUseOdId = () => true) => {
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

  return requested.map((item) => {
    const exact = byCompositeId.get(item.compositeId);
    const unpublished = !exact && knownCompositeIds.has(item.compositeId);
    const useOdId = !exact && !unpublished && canUseOdId(item);
    const ambiguous = useOdId && ambiguousOdIds.has(item.odId);
    const product = exact ?? (useOdId && !ambiguous ? byOdId.get(item.odId) : undefined);
    return { item, product, ambiguous, unpublished };
  });
};

const resolveItems = async (strapi, rawItems, { preview, lock }) => {
  const requested = normalizeItems(rawItems, preview);
  const rows = await pricingRows(strapi, PRODUCT_UID, {
    where: productWhere(requested), populate: { category: true }, ...(lock && { orderBy: productOrder }),
  }, lock);
  const matches = matchItems(rows, requested);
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
  if (items.some((item) => item.quantity > MAX_ITEM_QUANTITY)) {
    throw invalidOrder("Order items are invalid");
  }
  if (preview && (missing.length || findShortItems(rows, items).length)) {
    throw new errors.ApplicationError("Product is unavailable", { code: ERROR_CODES.outOfStock });
  }
  if (missing.length) {
    throw outOfStockError([
      ...findShortItems(rows, items),
      ...missing.map((item) => ({
        ...unavailableDetails(item),
        missing: true,
      })),
    ]);
  }
  return { items, rows };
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

const promocodeCategories = (promocode) =>
  new Set((promocode.categories || []).map((item) => item.name));

const invalidPromocode = () =>
  new errors.ApplicationError("Promocode is not valid", { code: ERROR_CODES.promocodeInvalid });

const changedPromocode = () =>
  new errors.ApplicationError("Promocode terms have changed", { code: ERROR_CODES.promocodeChanged });

const resolvePromocode = async (strapi, name, amount, { preview, lock, confirming }) => {
  if (!preview && (name === undefined || name === null || name === "")) return null;
  if (typeof name !== "string" || !name.trim() || name.length > 100 || name.includes("\0")) {
    throw invalidPromocode();
  }
  const matches = await pricingRows(strapi, PROMOCODE_UID, {
    where: { name, publishedAt: { $notNull: true } },
    populate: { categories: true },
    orderBy: { id: "asc" },
  }, lock);
  const [promo] = matches;
  const now = Date.now();
  if (!promo || promo.name !== name || !(promo.numberOfUses > 0) ||
      !(Date.parse(promo.dateStart) <= now && now <= Date.parse(promo.dateEnd)) ||
      (matches.length > 1 && matches.some((row) => row.usePurchasePrice))) {
    throw invalidPromocode();
  }
  if (!preview && Boolean(promo.usePurchasePrice) !== confirming) throw changedPromocode();
  const minAmount = Number(promo.minAmount || 0);
  if (!Number.isFinite(minAmount)) throw invalidPromocode();
  if (amount < minAmount) {
    if (confirming) throw changedPromocode();
    if (!preview) throw invalidPromocode();
    throw new errors.ApplicationError("Promocode minimum not reached", { code: ERROR_CODES.promocodeMinimum, minAmount });
  }
  return promo;
};

const percentQuote = (promo) => ({
  mode: "percent",
  promocode: {
    name: promo.name,
    discount: Number(promo.discount) || 0,
    dateStart: promo.dateStart,
    dateEnd: promo.dateEnd,
    minAmount: Number(promo.minAmount) || 0,
    numberOfUses: promo.numberOfUses,
    categories: { data: promo.categories.map(({ name }) => ({ attributes: { name } })) },
  },
});

const buildOrderItems = (items, promocode) =>
  items.map(({ product, quantity }) => {
    const productDiscount = Number(product.discount) || 0;
    const applyPromocode = promocode?.categories.has(product.category?.name);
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

const matchArticles = (rows, requested) => {
  const byCompositeId = pickCanonicalRows(rows);
  return requested.map((item) => {
    const candidates = rows.filter((row) => row.odId === item.odId);
    const published = candidates.filter((row) => row.publishedAt);
    if (!published.length) return { item, unpublished: candidates.length > 0 };
    const owners = new Map();
    for (const { compositeId, documentId } of published) {
      if (owners.has(compositeId) && owners.get(compositeId) !== documentId) return { item, sharedKey: true };
      owners.set(compositeId, documentId);
    }
    if (owners.size > 1) return { item, ambiguous: true };
    return { item, product: byCompositeId.get(published[0].compositeId) };
  });
};

const checkAvailability = (rows, matches, { articles, adding, reserved, sale, checkStock }) => {
  const totals = new Map();
  const productProblems = [];
  for (const { item, product, unpublished, ambiguous, sharedKey } of matches) {
    const key = articles ? { odId: item.odId } : { compositeId: item.compositeId };
    if (sharedKey || (product && rows.some((row) =>
      row.compositeId === product.compositeId && row.documentId !== product.documentId))) {
      productProblems.push({ ...key, code: "ambiguous", sharedKey: true });
      continue;
    }
    const legacyLink = !sale && !articles && product?.odId == null && product?.compositeId === item.compositeId &&
      !rows.some((row) => row.compositeId === item.compositeId && row.odId != null);
    if (!product || (!legacyLink && product.odId !== item.odId)) {
      productProblems.push({ ...key, code: unpublished ? "unpublished" : ambiguous ? "ambiguous" : "missing" });
      continue;
    }
    const quantity = (totals.get(product.compositeId)?.quantity ?? 0) + item.quantity;
    if (adding && quantity > MAX_ITEM_QUANTITY) productProblems.push({ ...key, code: "too-many" });
    totals.set(product.compositeId, { product, quantity });
  }
  if (!productProblems.length && (sale ? checkStock : articles && !reserved)) {
    const short = findShortItems(rows, [...totals.values()]);
    if (short.length && !sale) throw outOfStockError(short);
    for (const { compositeId } of short) productProblems.push({ compositeId, code: "short" });
  }
  return productProblems;
};

const attachedQuantity = /[x\u0445][._-]*(?:\d+(?:[._-]+\d+)*\p{L}*)?$/iu;
const attachedQuantityWithUnit = /[x\u0445]\d+(?:[._-]+\d+)*[._-]+\p{L}+$/iu;

const availableItems = async (strapi, requested, row, orders, sale, options = {}) => {
  const { checkStock = true, adding = false, reserved } = options;
  const terms = parseOrderItems(row[orders.columns.promoTerms]);
  const articles = adding && requested[0]?.compositeId === undefined;
  const rows = await lockChangeProducts(strapi, requested);
  if (!rows) return { productProblems: [{ code: "catalogChanged" }] };
  const canUseOdId = ({ compositeId }) =>
    !sale && !attachedQuantity.test(compositeId) && !attachedQuantityWithUnit.test(compositeId);
  const matches = articles ? matchArticles(rows, requested) : matchItems(rows, requested, canUseOdId);
  const productProblems = checkAvailability(rows, matches, { articles, adding, reserved, sale, checkStock });
  if (productProblems.length) return { productProblems };
  const products = matches.map(({ product, item }) => ({ product, quantity: item.quantity }));
  return { rows, products, terms };
};

const priceAddedItems = async (strapi, requested, row, orders, trx, sale, reserved) => {
  const { rows, products, terms, productProblems } = await availableItems(strapi, requested, row, orders, sale, { adding: true, reserved });
  if (productProblems) return { productProblems };
  if (sale) {
    const { addedPricing } = require("../../../order-portal/pricing");
    return addedPricing(strapi, trx, products, rows, sale);
  }
  if (terms) {
    const items = await costOrderItems(strapi, trx, products, rows, buildOrderItems(products), terms);
    return { items };
  }
  const name = row[orders.columns.promocode];
  const discount = Number(row[orders.columns.promocodeDiscount]) || 0;
  const promos = name ? await strapi.db.query(PROMOCODE_UID).findMany({
    where: { name },
    populate: { categories: true },
    orderBy: { id: "asc" },
  }) : [];
  const promo = promos.find(({ publishedAt }) => publishedAt) ?? promos[0];
  const items = buildOrderItems(
    products,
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

const priceOrder = async (strapi, name, rawItems, { preview = false, trx, personal = false } = {}) => {
  const options = { preview, lock: Boolean(trx), confirming: !preview && rawItems?.[0]?.promoQuoteId !== undefined };
  const { items, rows } = await resolveItems(strapi, rawItems, personal && trx ? { ...options, preview: false } : options);
  if (personal && trx) {
    const shortages = findShortItems(rows, items);
    if (shortages.length) throw outOfStockError(shortages);
  }
  const amount = items.reduce(
    (sum, { product, quantity }) => sum + Math.floor(Number(product.price) * quantity),
    0
  );
  const promo = personal && !name ? null : await resolvePromocode(strapi, name, amount, options);
  if (personal) return { items, rows, promo };
  if (!promo?.usePurchasePrice) {
    const discount = Number(promo?.discount) || 0;
    const order = buildOrderItems(items, promo && { discount, categories: promocodeCategories(promo) });
    return { order, discount, promo, quote: promo ? percentQuote(promo) : null };
  }
  const regular = buildOrderItems(items);
  const terms = costTerms(strapi, promo);
  const order = await costOrderItems(strapi, trx ?? strapi.db.connection, items, rows, regular, terms);
  return { order, terms, promo, discount: 0, quote: costQuote(promo, terms, items, regular, order) };
};

const quotePromocode = async (strapi, input) =>
  (await priceOrder(strapi, input?.name, input?.items, { preview: true })).quote;

const prepareOrderData = async (strapi, data, trx, pricing) => {
  validateFields(data);
  if (pricing) return pricing(data, trx);
  const { quote, order, terms, discount, promo } = await priceOrder(strapi, data.promocode, data.order, { trx });
  if (data.order[0].promoQuoteId !== quote?.quoteId || data.order.slice(1).some((item) => item.promoQuoteId !== undefined)) {
    throw changedPromocode();
  }
  data.order = order;
  data.promocode = data.promocode || null;
  data.promocodeDiscount = discount;
  data.promoTerms = terms ?? null;
  if (data.checkoutVersion === 2 && promo) {
    data.promocodeSnapshot = {
      name: promo.name, minAmount: Number(promo.minAmount || 0), discount,
      categories: [...promocodeCategories(promo)], ...(terms && { quoteId: quote.quoteId }),
    };
  }
  data.stockReserved = false;
};

module.exports = {
  PRODUCT_UID, MAX_ORDER_ITEMS, MAX_ITEM_QUANTITY, MAX_COMPOSITE_ID_LENGTH, ERROR_CODES,
  toInteger, invalidOrder, validateColumnLimits, normalizeItems, parseOrderItems, describeItems, shortageError,
  availableItems, priceAddedItems, prepareOrderData, quotePromocode, priceOrder, buildOrderItems,
};
