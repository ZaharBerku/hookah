"use strict";

// Read-only: same-flavour products in different weights, stale group keys and skipped products.
// Usage: node scripts/report-tobacco-weight-pairs.js --out <file.csv|file.md> [--plan <plan.json>] [--locale uk]

const fs = require("node:fs");
const path = require("node:path");
const {
  findPairGroups,
  formatReport,
  buildPlan,
  parseArgs,
  rowProblems,
  snapshotOf,
  staleGroupKeys,
  tobaccoUsers,
  versionKey,
  UsageError,
} = require("./lib/tobacco-weights");
const { connect, tablesOf, assertTables, selectIn, loadProductRows, loadTobaccoLinks, runCli } = require("./lib/catalog-db");

const USAGE = "node scripts/report-tobacco-weight-pairs.js --out <file.csv|file.md> [--plan <plan.json>] [--locale uk]";

const groupRows = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    map.set(row[key], [...(map.get(row[key]) ?? []), row]);
  }
  return map;
};

const loadTobaccoDetails = async (trx, schema, rowIds) => {
  const t = tablesOf(schema);
  const tobaccos = await selectIn(rowIds, (chunk) =>
    trx(t.tobaccos)
      .whereIn("id", chunk)
      .select({ id: "id", name: "name", tasteChart: "taste_chart", strength: "strength" })
  );
  const tastes = groupRows(
    await selectIn(rowIds, (chunk) =>
      trx(`${t.tobaccos_tastes_lnk} as l`)
        .join(`${t.tastes} as s`, "s.id", "l.taste_id")
        .whereIn("l.tobacco_id", chunk)
        .select({ tobaccoRowId: "l.tobacco_id", name: "s.name" })
    ),
    "tobaccoRowId"
  );
  const weights = groupRows(
    await selectIn(rowIds, (chunk) =>
      trx(`${t.tobaccos_weights_lnk} as l`)
        .join(`${t.weights} as w`, "w.id", "l.weight_id")
        .whereIn("l.tobacco_id", chunk)
        .select({ tobaccoRowId: "l.tobacco_id", size: "w.size" })
    ),
    "tobaccoRowId"
  );
  return new Map(
    tobaccos.map((tobacco) => [
      tobacco.id,
      {
        name: tobacco.name,
        tasteChart: tobacco.tasteChart,
        strength: tobacco.strength,
        tastes: (tastes.get(tobacco.id) ?? []).map((taste) => taste.name),
        weights: [...new Set((weights.get(tobacco.id) ?? []).map((weight) => Number(weight.size)))],
      },
    ])
  );
};

const describeProducts = (rows, details, locale) =>
  [...groupRows(rows, "documentId").entries()].map(([documentId, docRows]) => {
    const main =
      docRows.find((row) => row.locale === locale && row.published) ??
      docRows.find((row) => row.locale === locale) ??
      docRows[0];
    const problems = docRows.flatMap((row) =>
      rowProblems(row).map((problem) => `${versionKey(row.locale, row.published)}: ${problem}`)
    );
    const tobacco = main.tobacco ? details.get(main.tobacco.rowId) : null;
    const own = main.weightLinks.length === 1 ? main.weightLinks[0].size : null;
    const fallback = tobacco?.weights.length === 1 ? tobacco.weights[0] : null;
    return {
      documentId,
      odId: main.odId,
      name: main.name,
      status: main.published ? "published" : "draft",
      brandDocumentId: main.brandDocumentId ?? null,
      brandName: main.brandName ?? "",
      weight: own ?? fallback,
      weightSource: own !== null ? "product" : fallback !== null ? "tobacco" : "",
      tobaccoDocumentId: main.tobacco?.documentId ?? null,
      tobacco,
      snapshot: snapshotOf(docRows),
      problems,
    };
  });

const reportPairs = async ({ db, schema, locale = "uk" }) =>
  db.transaction(
    async (trx) => {
      const rows = await loadProductRows(trx, schema);
      const details = await loadTobaccoDetails(
        trx,
        schema,
        rows.map((row) => row.tobacco?.rowId).filter(Boolean)
      );
      const users = tobaccoUsers(await loadTobaccoLinks(trx, schema));
      const products = describeProducts(rows, details, locale);
      return {
        groups: findPairGroups(products, users),
        stale: staleGroupKeys(rows),
        skipped: products.filter((product) => product.problems.length > 0),
      };
    },
    { readOnly: true }
  );

const main = async () => {
  const args = parseArgs(process.argv.slice(2), { out: "string", plan: "string", locale: "string" });
  if (!args.out) {
    throw new UsageError("--out is required");
  }
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    const report = await reportPairs({ db, schema, locale: args.locale ?? "uk" });
    const format = path.extname(args.out).toLowerCase() === ".md" ? "md" : "csv";
    const written = formatReport(report, format);
    if (format === "md") {
      fs.writeFileSync(args.out, written);
      console.log(`report: ${args.out}`);
    } else {
      const base = args.out.replace(/\.csv$/i, "");
      fs.writeFileSync(args.out, written.pairs);
      fs.writeFileSync(`${base}.stale-keys.csv`, written.stale);
      fs.writeFileSync(`${base}.skipped.csv`, written.skipped);
      console.log(`report: ${args.out}, ${base}.stale-keys.csv, ${base}.skipped.csv`);
    }
    console.log(
      `pair groups: ${report.groups.length}, stale group keys: ${report.stale.length}, skipped products: ${report.skipped.length}`
    );
    if (args.plan) {
      const plan = buildPlan(report.groups);
      fs.writeFileSync(args.plan, `${JSON.stringify(plan, null, 2)}\n`);
      console.log(`plan with ${plan.groups.length} unconfirmed group(s): ${args.plan}`);
    }
  } finally {
    await db.destroy();
  }
};

if (require.main === module) {
  runCli(main, USAGE);
}

module.exports = { reportPairs };
