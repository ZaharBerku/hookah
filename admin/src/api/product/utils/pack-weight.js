"use strict";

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
  knex.client.dialect === "postgresql"
    ? run(knex.raw(`select ${fn}(?)`, [PACK_LOCK]), trx)
    : undefined;

/** Product saves hold this shared, so a whole-catalog sync waits for them and they wait for it. */
const sharePackLock = (strapi, trx) => packLock(strapi.db.connection, trx, "pg_advisory_xact_lock_shared");

/**
 * Must run in a transaction. The rows are locked in id order first, as product saves and
 * orders lock them, so the sizes are read after any concurrent save has committed.
 * The first tobacco component wins, as on the product card.
 */
const updatePackWeights = async (knex, t, { trx, documentId, productIds } = {}) => {
  if (!documentId) await packLock(knex, trx, "pg_advisory_xact_lock");
  const lockedIds = [];
  for (const ids of productIds ? chunksOf(productIds) : [null]) {
    const query = knex(t.products).orderBy("id").forNoKeyUpdate().pluck("id");
    if (documentId) query.where(t.documentId, documentId);
    if (ids) query.whereIn("id", ids);
    for (const id of await run(query, trx)) lockedIds.push(id);
  }
  let changed = 0;
  for (const ids of chunksOf(lockedIds)) {
    const result = await run(
      knex.raw(
        `with sizes as (
           select distinct on (z.entity_id) z.entity_id, w.size
           from ?? as z
           left join ?? as l on l.?? = z.cmp_id
           left join ?? as w on w.id = l.??
           where z.field = ? and z.component_type = ?
           order by z.entity_id, z."order", z.id
         )
         update ?? as p set ?? = s.size
         from ?? as q left join sizes as s on s.entity_id = q.id
         where q.id = p.id and p.?? is distinct from s.size and p.id in (${ids.map(() => "?").join(", ")})`,
        [
          t.zone,
          t.link,
          t.linkComponent,
          t.weights,
          t.linkWeight,
          DYNAMIC_ZONE,
          TOBACCO_COMPONENT,
          t.products,
          t.packWeight,
          t.products,
          t.packWeight,
          ...ids,
        ]
      ),
      trx
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
};

/** Copies each product row's tobacco pack weight (grams) into packWeight, which the catalog filters on. */
const syncPackWeights = (strapi, { documentId } = {}) =>
  strapi.db.transaction(({ trx }) => updatePackWeights(strapi.db.connection, tablesOf(strapi), { trx, documentId }));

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

const WEIGHT_ACTIONS = new Set(["update", "publish", "unpublish", "discardDraft", "delete"]);

/** A changed weight entry changes the pack weight of every product that uses it. */
const weightDocumentMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== WEIGHT_UID || !WEIGHT_ACTIONS.has(context.action)) return next();
  return strapi.db.transaction(async ({ trx }) => {
    await packLock(strapi.db.connection, trx, "pg_advisory_xact_lock");
    const result = await next();
    await syncPackWeights(strapi);
    return result;
  });
};

module.exports = { sharePackLock, syncPackWeights, updatePackWeights, patchPackWeights, weightDocumentMiddleware };
