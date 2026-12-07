"use strict";

const { mergeChanges, normalizeChange, publishCatalog } = require("./catalog-state");

const TABLE = "storefront_catalog_deliveries";
const OPEN_INTENTS = `${TABLE}_open`;
const ORDER_INTENTS = `${TABLE}_order`;
const MAX_ROWS = 64;
const INTENTS_PER_PASS = 16;
const MAX_ORDER_INTENTS = 16;
const LOCK_TIMEOUT_MS = 5000;
const ORDER_LOCK_TIMEOUT_MS = 3000;
const INSTALL_LOCK = 815_200_403;

const isPostgres = (strapi) => strapi.db.dialect.client === "postgres";

const scopeOf = (row) => {
  try {
    return JSON.parse(row.scope);
  } catch {
    return { all: true };
  }
};

const insertRow = (trx, { revision = null, epoch = null, scope, orderId = null }) =>
  trx(TABLE).insert({
    revision,
    epoch,
    scope: JSON.stringify(scope),
    order_id: orderId,
    created_at: new Date(),
  });

// A transaction of its own waits a bounded time for row locks; inside a caller's transaction the
// caller's limits apply.
const transaction = (strapi, work, lockTimeoutMs = LOCK_TIMEOUT_MS) => {
  const own = !strapi.db.inTransaction();
  return strapi.db.transaction(async ({ trx }) => {
    if (own && isPostgres(strapi)) await trx.raw(`set local lock_timeout = ${lockTimeoutMs}`);
    return work(trx);
  });
};

const isInstalled = async (strapi, db) => {
  if (!(await db.schema.hasTable(TABLE)) || !(await db.schema.hasColumn(TABLE, "order_id"))) {
    return false;
  }
  const indexes = isPostgres(strapi)
    ? (
        await db.raw(
          "select indexname as name from pg_indexes where schemaname = current_schema() and tablename = ?",
          [TABLE]
        )
      ).rows
    : await db.raw("select name from sqlite_master where type = 'index' and tbl_name = ?", [TABLE]);
  const names = new Set(indexes.map(({ name }) => name));
  return names.has(OPEN_INTENTS) && names.has(ORDER_INTENTS);
};

const install = async (db) => {
  if (!(await db.schema.hasTable(TABLE))) {
    await db.schema.createTable(TABLE, (table) => {
      table.increments("id");
      table.bigInteger("revision").nullable();
      table.text("epoch").nullable();
      table.text("scope").notNullable();
      table.integer("order_id").nullable();
      table.timestamp("created_at", { useTz: true }).notNullable();
    });
  } else if (!(await db.schema.hasColumn(TABLE, "order_id"))) {
    await db.schema.alterTable(TABLE, (table) => table.integer("order_id").nullable());
  }
  await db.raw("create index if not exists ?? on ?? (??) where ?? is null", [OPEN_INTENTS, TABLE, "id", "revision"]);
  await db.raw("create index if not exists ?? on ?? (??) where ?? is null", [
    ORDER_INTENTS,
    TABLE,
    "order_id",
    "revision",
  ]);
};

const ensureStorefrontDelivery = async (strapi) => {
  const knex = strapi.db.connection;
  if (await isInstalled(strapi, knex)) return;
  if (!isPostgres(strapi)) {
    await install(knex);
    return;
  }
  // Processes that start together install the table one after another.
  await knex.transaction(async (trx) => {
    await trx.raw("select pg_advisory_xact_lock(?)", [INSTALL_LOCK]);
    if (!(await isInstalled(strapi, trx))) await install(trx);
  });
};

/**
 * Records a storefront publication and keeps its scope until the storefront acknowledges it. Inside
 * an open transaction both join it, so they commit or roll back with the caller's writes.
 */
const publishForDelivery = (strapi, change) =>
  transaction(strapi, async (trx) => {
    const published = await publishCatalog(strapi, change);
    await insertRow(trx, {
      revision: published.state.revision,
      epoch: published.state.epoch,
      scope: published.scope,
    });
    return published;
  });

/** Keeps a stock move that could not be published yet; it is published after the commit. */
const recordIntent = (strapi, change, { orderId = null } = {}) =>
  transaction(strapi, (trx) => insertRow(trx, { scope: normalizeChange(change), orderId }));

// One publication per recorded stock move; its pending row takes the intent's place.
const publishIntent = async (strapi, trx, intent) => {
  const { scope, state } = await publishCatalog(strapi, scopeOf(intent));
  await trx(TABLE).where({ id: intent.id }).delete();
  await insertRow(trx, { revision: state.revision, epoch: state.epoch, scope });
};

const publishNextIntent = (strapi) =>
  transaction(strapi, async (trx) => {
    const query = trx(TABLE).whereNull("revision").orderBy("id").first();
    const intent = await (isPostgres(strapi) ? query.forUpdate().skipLocked() : query);
    if (!intent) return false;
    await publishIntent(strapi, trx, intent);
    return true;
  });

/** Publishes up to `INTENTS_PER_PASS` recorded intents and resolves with how many it published. */
const publishIntents = async (strapi) => {
  let published = 0;
  while (published < INTENTS_PER_PASS && (await publishNextIntent(strapi))) published += 1;
  return published;
};

/**
 * Publishes the intents an order's stock moves left, waiting a bounded time for a worker that is
 * publishing them already. Resolves with how many it published.
 */
const publishOrderIntents = (strapi, orderId) =>
  transaction(
    strapi,
    async (trx) => {
      const query = trx(TABLE)
        .whereNull("revision")
        .where({ order_id: orderId })
        .orderBy("id")
        .limit(MAX_ORDER_INTENTS);
      const intents = await (isPostgres(strapi) ? query.forUpdate() : query);
      for (const intent of intents) await publishIntent(strapi, trx, intent);
      return intents.length;
    },
    ORDER_LOCK_TIMEOUT_MS
  );

// The latest history among the rows and the highest revision recorded in it.
const coverage = (rows) => {
  const { epoch } = rows.at(-1);
  const revisions = rows.filter((row) => row.epoch === epoch).map((row) => Number(row.revision));
  return { revision: Math.max(...revisions), epoch };
};

// Folds the oldest pending publications into the newest of them. Rows another worker holds stay
// as they are, and only the rows read here are removed.
const compact = (strapi) =>
  transaction(strapi, async (trx) => {
    const query = trx(TABLE).whereNotNull("revision").orderBy("id").limit(MAX_ROWS);
    const rows = await (isPostgres(strapi) ? query.forUpdate().skipLocked() : query);
    if (rows.length < 2) return;
    await trx(TABLE)
      .where({ id: rows.at(-1).id })
      .update({ ...coverage(rows), scope: JSON.stringify(rows.map(scopeOf).reduce(mergeChanges)) });
    await trx(TABLE)
      .whereIn(
        "id",
        rows.slice(0, -1).map(({ id }) => id)
      )
      .delete();
  });

/**
 * The oldest publications not yet acknowledged, at most `MAX_ROWS` of them: their union, the latest
 * history and its highest revision. `more` tells that others wait.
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
  const batch = rows.slice(0, MAX_ROWS);
  return {
    ids: batch.map(({ id }) => id),
    ...coverage(batch),
    scope: batch.map(scopeOf).reduce(mergeChanges),
    more: rows.length > MAX_ROWS,
  };
};

const deliveryBody = ({ revision, epoch, scope }) => ({ revision, epoch, ...scope });

/** Forgets the publications a delivery carried; later ones stay. */
const acknowledgeDelivery = (strapi, delivered) =>
  transaction(strapi, (trx) => trx(TABLE).whereIn("id", delivered.ids).delete());

module.exports = {
  INTENTS_PER_PASS,
  MAX_ROWS,
  TABLE,
  acknowledgeDelivery,
  deliveryBody,
  ensureStorefrontDelivery,
  loadPending,
  publishForDelivery,
  publishIntents,
  publishOrderIntents,
  recordIntent,
};
