"use strict";

// Sets the weight of every tobacco product row (all locales, drafts and published
// versions) from its tobacco entry when that entry has exactly one weight.
// Dry run by default; --apply writes. Usage: node scripts/backfill-tobacco-weights.js [--apply]

const { decideBackfill, parseArgs } = require("./lib/tobacco-weights");
const { TOBACCO_COMPONENT, connect, tablesOf, assertTables } = require("./lib/catalog-db");

const loadRows = async (trx, schema) => {
  const t = tablesOf(schema);
  const rows = await trx(`${t.products} as p`)
    .join(`${t.products_cmps} as z`, function joinZone() {
      this.on("z.entity_id", "p.id").andOnVal("z.field", "product").andOnVal("z.component_type", TOBACCO_COMPONENT);
    })
    .leftJoin(`${t.components_products_tobaccos_tobacco_lnk} as tl`, "tl.tobacco_id", "z.cmp_id")
    .leftJoin(`${t.components_products_tobaccos_weight_lnk} as wl`, "wl.tobacco_id", "z.cmp_id")
    .select({
      id: "p.id",
      documentId: "p.document_id",
      locale: "p.locale",
      publishedAt: "p.published_at",
      name: "p.name",
      odId: "p.od_id",
      cmpId: "z.cmp_id",
      tobaccoRowId: "tl.inv_tobacco_id",
      weightLinkId: "wl.id",
    })
    .orderBy([{ column: "p.od_id" }, { column: "p.locale" }, { column: "p.id" }]);

  const byComponent = new Map();
  for (const row of rows) {
    const known = byComponent.get(row.cmpId);
    if (known) {
      known.hasWeight ||= row.weightLinkId !== null;
      known.tobaccoRowId ??= row.tobaccoRowId;
    } else {
      byComponent.set(row.cmpId, { ...row, hasWeight: row.weightLinkId !== null });
    }
  }

  const tobaccoWeights = new Map();
  for (const link of await trx(`${t.tobaccos_weights_lnk} as l`)
    .join(`${t.weights} as w`, "w.id", "l.weight_id")
    .select({ tobaccoRowId: "l.tobacco_id", documentId: "w.document_id", size: "w.size" })) {
    const list = tobaccoWeights.get(link.tobaccoRowId) ?? [];
    list.push({ documentId: link.documentId, size: Number(link.size) });
    tobaccoWeights.set(link.tobaccoRowId, list);
  }

  const weightVersions = new Map();
  for (const weight of await trx(t.weights).select({ id: "id", documentId: "document_id", publishedAt: "published_at" })) {
    const versions = weightVersions.get(weight.documentId) ?? {};
    versions[weight.publishedAt ? "published" : "draft"] = weight.id;
    weightVersions.set(weight.documentId, versions);
  }

  return { rows: [...byComponent.values()], tobaccoWeights, weightVersions };
};

const versionLabel = (row) => `${row.locale}/${row.publishedAt ? "published" : "draft"}`;

/** Runs the backfill in one transaction; without `apply` the transaction only reads. */
const backfillWeights = async ({ db, schema, apply = false, log = console.log }) =>
  db.transaction(async (trx) => {
    const { rows, tobaccoWeights, weightVersions } = await loadRows(trx, schema);
    const decided = rows.map((row) => ({
      row,
      decision: decideBackfill({
        hasWeight: row.hasWeight,
        tobaccoRowId: row.tobaccoRowId,
        tobaccoWeights: tobaccoWeights.get(row.tobaccoRowId),
        published: Boolean(row.publishedAt),
        weightVersions,
      }),
    }));

    const toSet = decided.filter(({ decision }) => decision.action === "set");
    const reported = decided.filter(({ decision }) => decision.action === "report");
    const sizes = new Map();
    for (const { decision } of toSet) {
      sizes.set(decision.size, (sizes.get(decision.size) ?? 0) + 1);
    }

    log(`tobacco product rows: ${rows.length}`);
    log(`  already have a weight: ${decided.length - toSet.length - reported.length}`);
    log(`  weight to set: ${toSet.length}${toSet.length ? ` (${[...sizes].sort(([a], [b]) => a - b).map(([size, count]) => `${size} g: ${count}`).join(", ")})` : ""}`);
    log(`  cannot be set: ${reported.length}`);

    const byDocument = new Map();
    for (const { row, decision } of reported) {
      const entry = byDocument.get(row.documentId) ?? { odId: row.odId, name: row.name, rows: [] };
      entry.rows.push(`${versionLabel(row)}: ${decision.reason}`);
      byDocument.set(row.documentId, entry);
    }
    for (const [documentId, entry] of byDocument) {
      log(`    odId ${entry.odId} ${documentId} "${entry.name}": ${entry.rows.join("; ")}`);
    }

    if (!apply) {
      log("dry run: nothing written; run again with --apply to set the weights");
      return { total: rows.length, set: toSet.length, reported: reported.length, written: 0 };
    }
    if (toSet.length > 0) {
      const t = tablesOf(schema);
      await trx(t.components_products_tobaccos_weight_lnk).insert(
        toSet.map(({ row, decision }) => ({ tobacco_id: row.cmpId, weight_id: decision.weightId }))
      );
    }
    log(`written: ${toSet.length} weight link(s)`);
    return { total: rows.length, set: toSet.length, reported: reported.length, written: toSet.length };
  }, apply ? undefined : { readOnly: true });

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    await backfillWeights({ db, schema, apply: args.apply });
  } finally {
    await db.destroy();
  }
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { backfillWeights };
