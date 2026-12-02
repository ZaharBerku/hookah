"use strict";

// Read-only: lists tobacco products of one brand that look like the same flavour in
// different weights, for the owner to review before merging their tobacco entries.
// Usage: node scripts/report-tobacco-weight-pairs.js --out pairs.csv|pairs.md [--plan merge.json] [--locale uk]

const fs = require("node:fs");
const path = require("node:path");
const { findPairGroups, formatReport, mergeTemplate, parseArgs } = require("./lib/tobacco-weights");
const { TOBACCO_COMPONENT, connect, tablesOf, assertTables } = require("./lib/catalog-db");

const groupBy = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row[key]) ?? [];
    list.push(row);
    map.set(row[key], list);
  }
  return map;
};

/** One row per tobacco product: the published version of `locale` when there is one, else its draft. */
const loadProducts = async (trx, schema, locale) => {
  const t = tablesOf(schema);
  const rows = await trx(`${t.products} as p`)
    .join(`${t.products_cmps} as z`, function joinZone() {
      this.on("z.entity_id", "p.id").andOnVal("z.field", "product").andOnVal("z.component_type", TOBACCO_COMPONENT);
    })
    .leftJoin(`${t.components_products_tobaccos_tobacco_lnk} as tl`, "tl.tobacco_id", "z.cmp_id")
    .leftJoin(`${t.tobaccos} as t`, "t.id", "tl.inv_tobacco_id")
    .leftJoin(`${t.components_products_tobaccos_weight_lnk} as wl`, "wl.tobacco_id", "z.cmp_id")
    .leftJoin(`${t.weights} as w`, "w.id", "wl.weight_id")
    .leftJoin(`${t.products_brand_lnk} as bl`, "bl.product_id", "p.id")
    .leftJoin(`${t.brands} as b`, "b.id", "bl.brand_id")
    .where("p.locale", locale)
    .select({
      id: "p.id",
      documentId: "p.document_id",
      publishedAt: "p.published_at",
      name: "p.name",
      odId: "p.od_id",
      brandDocumentId: "b.document_id",
      brandName: "b.name",
      tobaccoRowId: "t.id",
      tobaccoDocumentId: "t.document_id",
      tobaccoName: "t.name",
      tasteChart: "t.taste_chart",
      strength: "t.strength",
      weight: "w.size",
    })
    .orderBy([{ column: "p.od_id" }, { column: "p.id" }]);

  const chosen = new Map();
  for (const row of rows) {
    const known = chosen.get(row.documentId);
    if (!known || (!known.publishedAt && row.publishedAt)) {
      chosen.set(row.documentId, row);
    }
  }
  const tobaccoRowIds = [...new Set([...chosen.values()].map((row) => row.tobaccoRowId).filter(Boolean))];

  const tastes = groupBy(
    tobaccoRowIds.length
      ? await trx(`${t.tobaccos_tastes_lnk} as l`)
          .join(`${t.tastes} as s`, "s.id", "l.taste_id")
          .whereIn("l.tobacco_id", tobaccoRowIds)
          .select({ tobaccoRowId: "l.tobacco_id", documentId: "s.document_id" })
      : [],
    "tobaccoRowId"
  );
  const tobaccoWeights = groupBy(
    tobaccoRowIds.length
      ? await trx(`${t.tobaccos_weights_lnk} as l`)
          .join(`${t.weights} as w`, "w.id", "l.weight_id")
          .whereIn("l.tobacco_id", tobaccoRowIds)
          .select({ tobaccoRowId: "l.tobacco_id", documentId: "w.document_id", size: "w.size" })
      : [],
    "tobaccoRowId"
  );

  return [...chosen.values()].map((row) => {
    const fallback = [...new Set((tobaccoWeights.get(row.tobaccoRowId) ?? []).map((weight) => Number(weight.size)))];
    const own = row.weight === null || row.weight === undefined ? null : Number(row.weight);
    return {
      documentId: row.documentId,
      odId: row.odId,
      name: row.name,
      status: row.publishedAt ? "published" : "draft",
      brandDocumentId: row.brandDocumentId ?? null,
      brandName: row.brandName ?? "",
      weight: own ?? (fallback.length === 1 ? fallback[0] : null),
      weightSource: own !== null ? "product" : fallback.length === 1 ? "tobacco" : "",
      tobaccoDocumentId: row.tobaccoDocumentId ?? null,
      tobacco: row.tobaccoRowId
        ? {
            name: row.tobaccoName,
            tasteChart: row.tasteChart,
            strength: row.strength,
            tastes: (tastes.get(row.tobaccoRowId) ?? []).map((taste) => taste.documentId),
          }
        : null,
    };
  });
};

const reportPairs = async ({ db, schema, locale = "uk" }) =>
  db.transaction(async (trx) => findPairGroups(await loadProducts(trx, schema, locale)), { readOnly: true });

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    throw new Error("Pass --out <file.csv|file.md> for the report");
  }
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    const groups = await reportPairs({ db, schema, locale: args.locale ?? "uk" });
    const format = path.extname(args.out).toLowerCase() === ".md" ? "md" : "csv";
    fs.writeFileSync(args.out, formatReport(groups, format));
    console.log(`groups: ${groups.length}, products: ${groups.reduce((sum, group) => sum + group.products.length, 0)}`);
    console.log(`report: ${args.out}`);
    if (args.plan) {
      const plan = mergeTemplate(groups);
      fs.writeFileSync(args.plan, `${JSON.stringify(plan, null, 2)}\n`);
      console.log(`merge list draft (${plan.length} group(s)) for review: ${args.plan}`);
    }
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

module.exports = { reportPairs, loadProducts };
