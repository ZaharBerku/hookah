"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const TOBACCO_COMPONENT = "products.tobacco";
const WEIGHT_UID = "api::weight.weight";
const DYNAMIC_ZONE = "product";

const tablesOf = (strapi) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const link = strapi.db.metadata.get(TOBACCO_COMPONENT).attributes.weight.joinTable;
  return {
    products: product.tableName,
    documentId: product.attributes.documentId.columnName,
    packWeight: product.attributes.packWeight.columnName,
    zone: `${product.tableName}_cmps`,
    link: link.name,
    linkComponent: link.joinColumn.name,
    linkWeight: link.inverseJoinColumn.name,
    weights: strapi.db.metadata.get(WEIGHT_UID).tableName,
  };
};

const CHUNK = 1000;

const chunksOf = (list) => {
  const chunks = [];
  for (let index = 0; index < list.length; index += CHUNK) chunks.push(list.slice(index, index + CHUNK));
  return chunks;
};

const run = (builder, trx) => (trx ? builder.transacting(trx) : builder);

const PACK_LOCK = 815_200_402;

const packLock = (knex, trx, fn) =>
  knex.client.dialect === "postgresql" ? run(knex.raw(`select ${fn}(?)`, [PACK_LOCK]), trx) : undefined;

/** Product saves hold this shared and weight edits exclusive, so a weight check sees every committed pack. */
const sharePackLock = (strapi, trx) => packLock(strapi.db.connection, trx, "pg_advisory_xact_lock_shared");

const sizeOfRow = (t) => ({
  sql: `(select w.size from ?? as z
    left join ?? as l on l.?? = z.cmp_id
    left join ?? as w on w.id = l.??
    where z.entity_id = p.id and z.field = ? and z.component_type = ?
    order by z."order", z.id limit 1)`,
  bindings: [t.zone, t.link, t.linkComponent, t.weights, t.linkWeight, DYNAMIC_ZONE, TOBACCO_COMPONENT],
});

const differs = (t) => {
  const size = sizeOfRow(t);
  return {
    sql: `((p.?? is null) <> (${size.sql} is null) or p.?? <> ${size.sql})`,
    bindings: [t.packWeight, ...size.bindings, t.packWeight, ...size.bindings],
  };
};

/**
 * Copies the size of each product row's first tobacco weight into packWeight. Takes no row locks
 * of its own: product saves have locked their rows already, and a whole-catalog run only writes
 * rows that differ.
 */
const updatePackWeights = async (knex, t, { trx, documentId, productIds } = {}) => {
  const scopes = productIds ? chunksOf(productIds) : [null];
  let changed = 0;
  for (const ids of scopes) {
    if (ids && ids.length === 0) continue;
    const filters = [];
    const bindings = [];
    if (documentId) {
      filters.push("p.?? = ?");
      bindings.push(t.documentId, documentId);
    }
    if (ids) {
      filters.push(`p.id in (${ids.map(() => "?").join(", ")})`);
      bindings.push(...ids);
    }
    const size = sizeOfRow(t);
    const stale = differs(t);
    const result = await run(
      knex.raw(
        `update ?? as p set ?? = ${size.sql} where ${stale.sql}${filters.map((filter) => ` and ${filter}`).join("")}`,
        [t.products, t.packWeight, ...size.bindings, ...stale.bindings, ...bindings]
      ),
      trx
    );
    changed += result.rowCount ?? result.changes ?? (typeof result === "number" ? result : 0);
  }
  return changed;
};

const staleIds = async (knex, t) => {
  const stale = differs(t);
  return knex(`${t.products} as p`).whereRaw(stale.sql, stale.bindings).orderBy("p.id").pluck("p.id");
};

/**
 * Whole-catalog catch-up. Rows another transaction holds are skipped and retried, never waited
 * on, so it cannot deadlock with orders; each row is recomputed after it is locked.
 */
const catchUpPackWeights = async (strapi, { rounds = 5, pause = 1000 } = {}) => {
  const knex = strapi.db.connection;
  const t = tablesOf(strapi);
  let changed = 0;
  let ids = await staleIds(knex, t);
  for (let round = 0; ids.length > 0 && round < rounds; round += 1) {
    if (round > 0) await new Promise((resolve) => setTimeout(resolve, pause));
    for (const chunk of chunksOf(ids)) {
      changed += await knex.transaction(async (trx) => {
        const query = trx(t.products).whereIn("id", chunk).pluck("id");
        const locked = await (knex.client.dialect === "postgresql" ? query.forNoKeyUpdate().skipLocked() : query);
        return locked.length > 0 ? updatePackWeights(knex, t, { trx, productIds: locked }) : 0;
      });
    }
    ids = await staleIds(knex, t);
  }
  if (ids.length > 0) strapi.log.warn(`Pack weight left stale on ${ids.length} product rows that stayed locked`);
  return changed;
};

/** Copies each product row's tobacco pack weight (grams) into packWeight, which the catalog filters on. */
const syncPackWeights = (strapi, { trx, documentId } = {}) =>
  documentId
    ? updatePackWeights(strapi.db.connection, tablesOf(strapi), { trx, documentId })
    : catchUpPackWeights(strapi);

/** Puts the stored packWeight on Document Service results, which were read before the sync. */
const patchPackWeights = async (strapi, { trx, documentId }, entries) => {
  const list = entries.filter((entry) => entry && typeof entry === "object" && "id" in entry);
  if (list.length === 0) return;
  const t = tablesOf(strapi);
  const query = strapi.db
    .connection(t.products)
    .where(t.documentId, documentId)
    .select("id", { packWeight: t.packWeight });
  if (trx) query.transacting(trx);
  const stored = new Map((await query).map((row) => [row.id, row.packWeight]));
  for (const entry of list) {
    if (stored.has(entry.id)) entry.packWeight = stored.get(entry.id);
  }
};

const productsUsingWeight = async (knex, t, trx, documentId) =>
  run(
    knex(`${t.zone} as z`)
      .join(`${t.link} as l`, `l.${t.linkComponent}`, "z.cmp_id")
      .join(`${t.weights} as w`, "w.id", `l.${t.linkWeight}`)
      .where({ "z.field": DYNAMIC_ZONE, "z.component_type": TOBACCO_COMPONENT, "w.document_id": documentId })
      .distinct("z.entity_id")
      .pluck("z.entity_id"),
    trx
  );

const sizesOf = async (knex, t, trx, productIds) => {
  const sizes = new Map();
  const size = sizeOfRow(t);
  for (const ids of chunksOf(productIds)) {
    const rows = await run(
      knex(`${t.products} as p`)
        .whereIn("p.id", ids)
        .select("p.id", knex.raw(`${size.sql} as size`, size.bindings)),
      trx
    );
    for (const row of rows) sizes.set(row.id, row.size);
  }
  return sizes;
};

const WEIGHT_ACTIONS = new Set(["update", "publish", "unpublish", "discardDraft", "delete"]);

const WEIGHT_IN_USE =
  "This weight is used by tobacco packs. Move the packs to another weight first, then change or remove this one.";

const REMOVING = new Set(["unpublish", "delete"]);

const inUse = () =>
  new errors.ValidationError(WEIGHT_IN_USE, {
    errors: [{ path: ["size"], message: WEIGHT_IN_USE, name: "ValidationError" }],
  });

/**
 * Pack weights are copied onto products, so a weight entry that packs use keeps its size.
 * Rewriting those products from here would lock product rows in a different order than saves and orders do.
 */
const weightDocumentMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== WEIGHT_UID || !WEIGHT_ACTIONS.has(context.action)) return next();
  const { documentId } = context.params;
  if (!documentId) return next();
  return strapi.db.transaction(async ({ trx }) => {
    const knex = strapi.db.connection;
    const t = tablesOf(strapi);
    await packLock(knex, trx, "pg_advisory_xact_lock");
    const used = await productsUsingWeight(knex, t, trx, documentId);
    if (used.length > 0 && REMOVING.has(context.action)) throw inUse();
    const before = await sizesOf(knex, t, trx, used);
    const result = await next();
    const after = await sizesOf(knex, t, trx, used);
    if ([...before].some(([id, size]) => after.get(id) !== size)) throw inUse();
    return result;
  });
};

module.exports = { PACK_LOCK, sharePackLock, syncPackWeights, updatePackWeights, patchPackWeights, weightDocumentMiddleware };
