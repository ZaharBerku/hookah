"use strict";

// Sets each tobacco product's weight from its tobacco entry. Dry run unless --apply.
// Usage: node scripts/backfill-tobacco-weights.js [--apply]

const { decideBackfill, parseArgs, tobaccoUsers, versionKey } = require("./lib/tobacco-weights");
const {
  connect,
  tablesOf,
  assertTables,
  selectIn,
  tobaccoProductDocuments,
  loadProductRows,
  loadTobaccoLinks,
  lockProductDocuments,
  runCli,
} = require("./lib/catalog-db");
const { PACK_LOCK, updatePackWeights } = require("../src/api/product/utils/pack-weight");

const USAGE = "node scripts/backfill-tobacco-weights.js [--apply]";
const LOCK_TIMEOUT = "5s";

class BusyError extends Error {}

const loadWeights = async (trx, schema, tobaccoRowIds) => {
  const t = tablesOf(schema);
  const tobaccoWeights = new Map();
  const links = await selectIn(tobaccoRowIds, (chunk) =>
    trx(`${t.tobaccos_weights_lnk} as l`)
      .join(`${t.weights} as w`, "w.id", "l.weight_id")
      .whereIn("l.tobacco_id", chunk)
      .select({ tobaccoRowId: "l.tobacco_id", documentId: "w.document_id", size: "w.size" })
  );
  for (const link of links) {
    const list = tobaccoWeights.get(link.tobaccoRowId) ?? [];
    list.push({ documentId: link.documentId, size: Number(link.size) });
    tobaccoWeights.set(link.tobaccoRowId, list);
  }
  const weightVersions = new Map();
  for (const weight of await trx(t.weights).select({ id: "id", documentId: "document_id", publishedAt: "published_at", size: "size" })) {
    const versions = weightVersions.get(weight.documentId) ?? {};
    versions[weight.publishedAt ? "published" : "draft"] = { id: weight.id, size: Number(weight.size) };
    weightVersions.set(weight.documentId, versions);
  }
  return { tobaccoWeights, weightVersions };
};

const lockedDocuments = async (trx, schema) => {
  await trx.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
  const documents = await tobaccoProductDocuments(trx, schema);
  try {
    await lockProductDocuments(trx, schema, documents);
  } catch (error) {
    if (error?.code === "55P03") {
      throw new BusyError(`products stayed locked for more than ${LOCK_TIMEOUT}; nothing was written, run it again`);
    }
    throw error;
  }
  return documents;
};

const backfillWeights = async ({ db, schema, apply = false, log = console.log }) =>
  db.transaction(
    async (trx) => {
      if (apply) await trx.raw("select pg_advisory_xact_lock_shared(?)", [PACK_LOCK]);
      const documentIds = apply ? await lockedDocuments(trx, schema) : undefined;
      const rows = await loadProductRows(trx, schema, { documentIds });
      const users = tobaccoUsers(await loadTobaccoLinks(trx, schema));
      const { tobaccoWeights, weightVersions } = await loadWeights(
        trx,
        schema,
        rows.map((row) => row.tobacco?.rowId).filter(Boolean)
      );
      const documents = decideBackfill({ rows, tobaccoWeights, weightVersions, users });
      const sets = documents.flatMap((document) => document.sets);
      const reported = documents.filter((document) => document.reasons.length > 0);
      const sizes = new Map();
      for (const { size } of sets) {
        sizes.set(size, (sizes.get(size) ?? 0) + 1);
      }

      log(`tobacco products: ${documents.length} (${rows.length} rows)`);
      log(`  rows that already have a weight: ${documents.reduce((sum, document) => sum + document.kept, 0)}`);
      log(
        `  rows to set: ${sets.length}${
          sets.length ? ` (${[...sizes].sort(([a], [b]) => a - b).map(([size, count]) => `${size} g: ${count}`).join(", ")})` : ""
        }`
      );
      log(`  products reported, nothing set: ${reported.length}`);
      for (const document of reported) {
        log(`    odId ${document.odId} ${document.documentId} "${document.name}": ${document.reasons.join("; ")}`);
      }

      if (!apply) {
        log("dry run: nothing written; run again with --apply to set the weights");
        return { documents: documents.length, set: sets.length, reported: reported.length, written: 0 };
      }
      const t = tablesOf(schema);
      for (let index = 0; index < sets.length; index += 1000) {
        await trx(t.components_products_tobaccos_weight_lnk).insert(
          sets.slice(index, index + 1000).map(({ row, weightId }) => ({ tobacco_id: row.cmpId, weight_id: weightId }))
        );
      }
      const builder = schema ? trx.schema.withSchema(schema) : trx.schema;
      if (await builder.hasColumn("products", "pack_weight")) {
        await updatePackWeights(
          trx,
          {
            products: t.products,
            documentId: "document_id",
            packWeight: "pack_weight",
            zone: t.products_cmps,
            link: t.components_products_tobaccos_weight_lnk,
            linkComponent: "tobacco_id",
            linkWeight: "weight_id",
            weights: t.weights,
          },
          { productIds: [...new Set(sets.map(({ row }) => row.id))] }
        );
      }
      for (const { row, size } of sets) {
        log(`  set odId ${row.odId} ${row.documentId} ${versionKey(row.locale, row.published)} (row ${row.id}): weight none -> ${size}`);
      }
      log(`written: ${sets.length} weight link(s)`);
      return { documents: documents.length, set: sets.length, reported: reported.length, written: sets.length };
    },
    apply ? undefined : { readOnly: true }
  );

const main = async () => {
  const args = parseArgs(process.argv.slice(2), { apply: "boolean" });
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    await backfillWeights({ db, schema, apply: args.apply });
  } finally {
    await db.destroy();
  }
};

if (require.main === module) {
  runCli(main, USAGE);
}

module.exports = { backfillWeights, BusyError };
