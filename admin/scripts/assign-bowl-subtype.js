"use strict";

// Links every product of a type that has no subtype to one subtype, per locale and state. Dry run unless --apply.
// Usage: node scripts/assign-bowl-subtype.js [--apply]

const { parseArgs } = require("./lib/tobacco-weights");
const { connect, tablesOf, assertTables, selectIn, lockProductDocuments, runCli } = require("./lib/catalog-db");

const USAGE = "node scripts/assign-bowl-subtype.js [--apply]";
const LOCK_TIMEOUT = "5s";
const TABLE_NAMES = ["products", "types", "products_type_lnk", "subtypes", "subtypes_type_lnk", "products_subtype_lnk"];

class BusyError extends Error {}
class RefusalError extends Error {}

const stateOf = (row) => (row.publishedAt ? "published" : "draft");

const typeDocuments = async (trx, t, type) =>
  trx(`${t.products} as p`)
    .join(`${t.products_type_lnk} as tl`, "tl.product_id", "p.id")
    .join(`${t.types} as ty`, "ty.id", "tl.type_id")
    .where("ty.slug_type", type)
    .distinct("p.document_id")
    .pluck("p.document_id");

const lock = async (trx, schema, documentIds) => {
  await trx.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
  try {
    await lockProductDocuments(trx, schema, documentIds);
  } catch (error) {
    if (error?.code === "55P03") {
      throw new BusyError(`products stayed locked for more than ${LOCK_TIMEOUT}; nothing was written, run it again`);
    }
    throw error;
  }
};

const loadProducts = async (trx, t, type, documentIds) =>
  selectIn(documentIds, (chunk) =>
    trx(`${t.products} as p`)
      .join(`${t.products_type_lnk} as tl`, "tl.product_id", "p.id")
      .join(`${t.types} as ty`, "ty.id", "tl.type_id")
      .leftJoin(`${t.products_subtype_lnk} as sl`, "sl.product_id", "p.id")
      .where("ty.slug_type", type)
      .whereIn("p.document_id", chunk)
      .distinct({ id: "p.id", locale: "p.locale", publishedAt: "p.published_at", subtypeId: "sl.subtype_id" })
  );

const loadSubtypeRows = async (trx, t, type, subtype) => {
  const rows = await trx(`${t.subtypes} as s`)
    .join(`${t.subtypes_type_lnk} as stl`, "stl.subtype_id", "s.id")
    .join(`${t.types} as ty`, "ty.id", "stl.type_id")
    .where("s.slug", subtype)
    .where("ty.slug_type", type)
    .distinct({ id: "s.id", documentId: "s.document_id", locale: "s.locale", publishedAt: "s.published_at" });
  const documents = new Set(rows.map((row) => row.documentId));
  if (documents.size > 1) {
    throw new RefusalError(`subtype "${subtype}" of type "${type}" matches ${documents.size} documents; nothing was written`);
  }
  return new Map(rows.map((row) => [`${row.locale}/${stateOf(row)}`, row.id]));
};

const assignBowlSubtype = async (db, schema, { apply = false, type = "chasha", subtype = "hlyniani" } = {}) => {
  await assertTables(db, schema, TABLE_NAMES);
  const t = tablesOf(schema);
  const { result, linkedIds } = await db.transaction(
    async (trx) => {
      const documentIds = await typeDocuments(trx, t, type);
      if (apply) {
        await lock(trx, schema, documentIds);
      }
      const rows = await loadProducts(trx, t, type, documentIds);
      const targets = await loadSubtypeRows(trx, t, type, subtype);

      const linked = { uk: { draft: 0, published: 0 }, ru: { draft: 0, published: 0 } };
      const alreadySet = new Set(rows.filter((row) => row.subtypeId).map((row) => row.id)).size;
      const pending = rows.filter((row) => !row.subtypeId);
      const missing = new Set();
      for (const locale of new Set(pending.map((row) => row.locale))) {
        for (const state of ["draft", "published"]) {
          if (!targets.has(`${locale}/${state}`)) {
            missing.add(`${locale} ${state}`);
          }
        }
      }
      if (missing.size > 0) {
        throw new RefusalError(
          `subtype "${subtype}" of type "${type}" has no ${[...missing].join(", ")} version; nothing was written`
        );
      }

      const inserts = pending.map((row) => ({ product_id: row.id, subtype_id: targets.get(`${row.locale}/${stateOf(row)}`) }));
      for (const row of pending) {
        linked[row.locale] ??= { draft: 0, published: 0 };
        linked[row.locale][stateOf(row)] += 1;
      }
      if (!apply || inserts.length === 0) {
        return { result: { linked, alreadySet }, linkedIds: [] };
      }

      const nextOrder = new Map();
      for (const { subtypeId, max } of await trx(t.products_subtype_lnk)
        .whereIn("subtype_id", [...new Set(inserts.map((insert) => insert.subtype_id))])
        .groupBy("subtype_id")
        .select({ subtypeId: "subtype_id" })
        .max({ max: "product_ord" })) {
        nextOrder.set(subtypeId, Number(max ?? 0));
      }
      for (const insert of inserts) {
        const order = (nextOrder.get(insert.subtype_id) ?? 0) + 1;
        nextOrder.set(insert.subtype_id, order);
        insert.product_ord = order;
      }
      for (let index = 0; index < inserts.length; index += 1000) {
        await trx(t.products_subtype_lnk).insert(inserts.slice(index, index + 1000));
      }

      return { result: { linked, alreadySet }, linkedIds: pending.map((row) => row.id) };
    },
    apply ? undefined : { readOnly: true }
  );

  const stored = await selectIn(linkedIds, (chunk) =>
    db(t.products_subtype_lnk).whereIn("product_id", chunk).distinct("product_id").pluck("product_id")
  );
  if (stored.length !== new Set(linkedIds).size) {
    throw new Error(`${new Set(linkedIds).size - stored.length} product row(s) have no subtype after the commit; check the database`);
  }
  return result;
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2), { apply: "boolean" });
  const { db, schema } = connect();
  const options = { apply: args.apply, type: "chasha", subtype: "hlyniani" };
  try {
    const result = await assignBowlSubtype(db, schema, options);
    console.log(JSON.stringify({ ...result, mode: args.apply ? "applied" : "dry run" }, null, 2));
  } finally {
    await db.destroy();
  }
};

if (require.main === module) {
  runCli(main, USAGE);
}

module.exports = { assignBowlSubtype, BusyError, RefusalError };
