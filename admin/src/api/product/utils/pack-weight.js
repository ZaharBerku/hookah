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

/** Copies each product row's tobacco pack weight (grams) into packWeight, which the catalog filters on. */
const syncPackWeights = async (strapi, { trx, documentId } = {}) => {
  const t = tablesOf(strapi);
  const knex = strapi.db.connection;
  const sizes = knex(`${t.zone} as z`)
    .join(`${t.link} as l`, `l.${t.linkComponent}`, "z.cmp_id")
    .join(`${t.weights} as w`, "w.id", `l.${t.linkWeight}`)
    .where("z.field", DYNAMIC_ZONE)
    .where("z.component_type", TOBACCO_COMPONENT)
    .groupBy("z.entity_id")
    .select({ entityId: "z.entity_id" })
    .min({ size: "w.size" });
  const query = knex
    .with("sizes", sizes)
    .from(`${t.products} as p`)
    .leftJoin("sizes as s", "s.entityId", "p.id")
    .whereRaw(`p.?? is distinct from s.size`, [t.packWeight])
    .modify((builder) => {
      if (documentId) builder.where(`p.${t.documentId}`, documentId);
    })
    .select({ id: "p.id", size: "s.size" });
  if (trx) query.transacting(trx);
  const changes = await query;
  for (const { id, size } of changes) {
    const update = knex(t.products)
      .where("id", id)
      .update({ [t.packWeight]: size === null ? null : Number(size) });
    if (trx) update.transacting(trx);
    await update;
  }
  return changes.length;
};

module.exports = { syncPackWeights };
