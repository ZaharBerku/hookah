"use strict";

const { mergeChanges, normalizeChange, publishCatalog } = require("./catalog-state");

const TABLE = "storefront_catalog_deliveries";
const MAX_ROWS = 64;
const LOCK_TIMEOUT_MS = 5000;

const isPostgres = (strapi) => strapi.db.dialect.client === "postgres";

const scopeOf = (row) => {
  try {
    return JSON.parse(row.scope);
  } catch {
    return { all: true };
  }
};

const insertRow = (trx, revision, epoch, scope) =>
  trx(TABLE).insert({
    revision,
    epoch,
    scope: JSON.stringify(scope),
    created_at: new Date(),
  });

// A transaction of its own waits a bounded time for row locks; inside a caller's transaction the
// caller's limits apply.
const transaction = (strapi, work) => {
  const own = !strapi.db.inTransaction();
  return strapi.db.transaction(async ({ trx }) => {
    if (own && isPostgres(strapi)) await trx.raw(`set local lock_timeout = ${LOCK_TIMEOUT_MS}`);
    return work(trx);
  });
};

const ensureStorefrontDelivery = async (strapi) => {
  const knex = strapi.db.connection;
  if (await knex.schema.hasTable(TABLE)) return;
  await knex.schema.createTable(TABLE, (table) => {
    table.increments("id");
    table.bigInteger("revision").nullable();
    table.text("epoch").nullable();
    table.text("scope").notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable();
  });
};

/**
 * Records a storefront publication and keeps its scope until the storefront acknowledges it. Inside
 * an open transaction both join it, so they commit or roll back with the caller's writes.
 */
const publishForDelivery = (strapi, change) =>
  transaction(strapi, async (trx) => {
    const published = await publishCatalog(strapi, change);
    await insertRow(trx, published.state.revision, published.state.epoch, published.scope);
    return published;
  });

/** Keeps a change that could not be published yet; `publishIntents` publishes it after the commit. */
const recordIntent = (strapi, change) =>
  transaction(strapi, (trx) => insertRow(trx, null, null, normalizeChange(change)));

const publishIntentBatch = (strapi) =>
  transaction(strapi, async (trx) => {
    const query = trx(TABLE).whereNull("revision").orderBy("id").limit(MAX_ROWS);
    const intents = await (isPostgres(strapi) ? query.forUpdate() : query);
    if (intents.length === 0) return 0;
    const published = await publishCatalog(strapi, intents.map(scopeOf).reduce(mergeChanges));
    await trx(TABLE).whereIn("id", intents.map(({ id }) => id)).delete();
    await insertRow(trx, published.state.revision, published.state.epoch, published.scope);
    return intents.length;
  });

/** Publishes recorded intents, up to `MAX_ROWS` per publication. Resolves with how many there were. */
const publishIntents = async (strapi) => {
  let total = 0;
  for (;;) {
    const count = await publishIntentBatch(strapi);
    total += count;
    if (count < MAX_ROWS) return total;
  }
};

// More undelivered publications than one request should carry become one row with their union.
const compact = (strapi) =>
  transaction(strapi, async (trx) => {
    const query = trx(TABLE).whereNotNull("revision").orderBy("id");
    const rows = await (isPostgres(strapi) ? query.forUpdate() : query);
    if (rows.length <= MAX_ROWS) return;
    const latest = rows.at(-1);
    await trx(TABLE).whereNotNull("revision").where("id", "<=", latest.id).delete();
    await insertRow(trx, latest.revision, latest.epoch, rows.map(scopeOf).reduce(mergeChanges));
  });

/**
 * Everything published and not yet acknowledged: the union of the scopes, with the revision and epoch
 * of the latest publication.
 */
const loadPending = async (strapi) => {
  const read = () =>
    strapi.db.connection(TABLE).whereNotNull("revision").orderBy("id").limit(MAX_ROWS + 1);
  let rows = await read();
  if (rows.length > MAX_ROWS) {
    await compact(strapi);
    rows = await read();
  }
  if (rows.length === 0) return null;
  const { epoch } = rows.at(-1);
  return {
    ids: rows.map(({ id }) => id),
    revision: Math.max(...rows.filter((row) => row.epoch === epoch).map((row) => Number(row.revision))),
    epoch,
    scope: rows.map(scopeOf).reduce(mergeChanges),
  };
};

const deliveryBody = ({ revision, epoch, scope }) => ({ revision, epoch, ...scope });

/** Forgets the publications a delivery carried; later ones stay. */
const acknowledgeDelivery = (strapi, delivered) =>
  transaction(strapi, (trx) => trx(TABLE).whereIn("id", delivered.ids).delete());

module.exports = {
  MAX_ROWS,
  TABLE,
  acknowledgeDelivery,
  deliveryBody,
  ensureStorefrontDelivery,
  loadPending,
  publishForDelivery,
  publishIntents,
  recordIntent,
};
