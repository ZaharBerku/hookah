"use strict";

const { randomBytes } = require("node:crypto");

const TABLE = "storefront_catalog_state";
const ROW_ID = 1;
const PRODUCT_BUCKETS = 64;
const HISTORY = 3;
const MAX_PRODUCTS = 200;
const MAX_OD_ID = 2 ** 31 - 1;

const newToken = () => randomBytes(9).toString("base64url");

const parseProductNumber = (value) => {
  if (Number.isInteger(value)) return value > 0 && value <= MAX_OD_ID ? value : undefined;
  if (typeof value !== "string" || value.length > 200) return undefined;
  const digits = /^(\d{1,10})(?:-|$)/.exec(value)?.[1];
  const number = Number(digits);
  return digits && number > 0 && number <= MAX_OD_ID ? number : undefined;
};

/** Distinct product numbers a change touches: stored odIds and the number each compositeId starts with. */
const productNumbers = (products) => {
  const numbers = new Set();
  for (const product of products ?? []) {
    for (const value of [product?.odId, product?.compositeId]) {
      const number = parseProductNumber(typeof value === "string" ? value : Number(value));
      if (number !== undefined) numbers.add(number);
    }
  }
  return [...numbers].sort((a, b) => a - b);
};

/** A change list the storefront can scope, or `{ all: true }` when it cannot. */
const normalizeChange = (change = {}) => {
  if (change.all === true || !Array.isArray(change.products)) return { all: true };
  const products = [];
  const seen = new Set();
  for (const product of change.products) {
    const odId = parseProductNumber(Number(product?.odId));
    const compositeId =
      typeof product?.compositeId === "string" && product.compositeId.length <= 200
        ? product.compositeId
        : undefined;
    if (odId === undefined && parseProductNumber(compositeId) === undefined) return { all: true };
    const key = `${odId ?? ""}:${compositeId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({ ...(odId !== undefined && { odId }), ...(compositeId && { compositeId }) });
  }
  if (products.length === 0 || products.length > MAX_PRODUCTS) return { all: true };
  return { products };
};

const mergeChanges = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  if (a.all || b.all) return { all: true };
  return normalizeChange({ products: [...a.products, ...b.products] });
};

const initialRow = () => {
  const token = newToken();
  return {
    id: ROW_ID,
    revision: 1,
    state: JSON.stringify({
      epoch: newToken(),
      origin: [1, token],
      all: [[1, token]],
      lists: [],
      products: {},
    }),
    published_at: new Date(),
  };
};

const ensureCatalogState = async (strapi) => {
  const knex = strapi.db.connection;
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.integer("id").primary();
      table.bigInteger("revision").notNullable();
      table.text("state").notNullable();
      table.timestamp("published_at", { useTz: true }).notNullable();
    });
  }
  await knex(TABLE).insert(initialRow()).onConflict("id").ignore();
};

const toState = (row) => {
  const stored = JSON.parse(row.state);
  return {
    epoch: stored.epoch,
    revision: Number(row.revision),
    publishedAt: new Date(row.published_at).toISOString(),
    buckets: PRODUCT_BUCKETS,
    origin: stored.origin,
    all: stored.all,
    lists: stored.lists,
    products: stored.products,
  };
};

const readRow = async (query) => {
  const row = await query.first();
  if (!row) throw new Error("The storefront catalog state is missing");
  return row;
};

const readCatalogState = async (strapi) =>
  toState(await readRow(strapi.db.connection(TABLE).where({ id: ROW_ID })));

/** Records one storefront publication and returns the resulting state. Publications are serialized by a row lock. */
const publishCatalog = async (strapi, change) => {
  const scope = normalizeChange(change);
  return strapi.db.transaction(async ({ trx }) => {
    const query = trx(TABLE).where({ id: ROW_ID });
    const row = await readRow(strapi.db.dialect.client === "postgres" ? query.forUpdate() : query);
    const revision = Number(row.revision) + 1;
    const entry = [revision, newToken()];
    const stored = JSON.parse(row.state);
    const push = (history = []) => [entry, ...history].slice(0, HISTORY);
    if (scope.all) {
      stored.all = push(stored.all);
    } else {
      stored.lists = push(stored.lists);
      const buckets = new Set(productNumbers(scope.products).map((number) => number % PRODUCT_BUCKETS));
      for (const bucket of buckets) stored.products[bucket] = push(stored.products[bucket]);
    }
    const published_at = new Date();
    await trx(TABLE)
      .where({ id: ROW_ID })
      .update({ revision, state: JSON.stringify(stored), published_at });
    return { scope, state: toState({ revision, state: JSON.stringify(stored), published_at }) };
  });
};

module.exports = {
  TABLE,
  PRODUCT_BUCKETS,
  HISTORY,
  MAX_PRODUCTS,
  ensureCatalogState,
  mergeChanges,
  normalizeChange,
  parseProductNumber,
  productNumbers,
  publishCatalog,
  readCatalogState,
};
