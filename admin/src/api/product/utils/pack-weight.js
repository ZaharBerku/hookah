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

/**
 * One statement, so a concurrent save cannot interleave between reading and writing.
 * The first tobacco component wins, as on the product card.
 */
const updatePackWeights = async (knex, t, { trx, documentId, productIds } = {}) => {
  const filters = [];
  const bindings = [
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
  ];
  if (documentId) {
    filters.push("and p.?? = ?");
    bindings.push(t.documentId, documentId);
  }
  if (productIds) {
    if (productIds.length === 0) return 0;
    filters.push(`and p.id in (${productIds.map(() => "?").join(", ")})`);
    bindings.push(...productIds);
  }
  const query = knex.raw(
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
     where q.id = p.id and p.?? is distinct from s.size ${filters.join(" ")}`,
    bindings
  );
  if (trx) query.transacting(trx);
  const result = await query;
  return result.rowCount ?? 0;
};

/** Copies each product row's tobacco pack weight (grams) into packWeight, which the catalog filters on. */
const syncPackWeights = (strapi, options) => updatePackWeights(strapi.db.connection, tablesOf(strapi), options);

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
  const result = await next();
  await syncPackWeights(strapi);
  return result;
};

module.exports = { syncPackWeights, updatePackWeights, patchPackWeights, weightDocumentMiddleware };
