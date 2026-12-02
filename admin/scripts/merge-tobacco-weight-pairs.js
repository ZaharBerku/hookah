"use strict";

// Moves the products of each reviewed group to one tobacco entry (every locale, drafts
// and published versions), gives them one productOdId per locale and unpublishes the
// tobacco entries left without products. Dry run by default; --apply writes, one
// transaction per group. Usage: node scripts/merge-tobacco-weight-pairs.js <merge.json> [--apply]

const fs = require("node:fs");
const { planMerge, validateMergeList, parseArgs } = require("./lib/tobacco-weights");
const { TOBACCO_COMPONENT, PRODUCT_LOCK_KEY, connect, tablesOf, assertTables } = require("./lib/catalog-db");

const UNCHANGED = ["odId", "compositeId", "slug", "numberOf", "likes", "publishedAt"];

const tobaccoZone = () =>
  function joinZone() {
    this.on("z.entity_id", "p.id").andOnVal("z.field", "product").andOnVal("z.component_type", TOBACCO_COMPONENT);
  };

const loadProductRows = (trx, t, documentIds) =>
  trx(`${t.products} as p`)
    .leftJoin(`${t.products_cmps} as z`, tobaccoZone())
    .leftJoin(`${t.components_products_tobaccos_tobacco_lnk} as tl`, "tl.tobacco_id", "z.cmp_id")
    .leftJoin(`${t.tobaccos} as t`, "t.id", "tl.inv_tobacco_id")
    .leftJoin(`${t.components_products_tobaccos_weight_lnk} as wl`, "wl.tobacco_id", "z.cmp_id")
    .leftJoin(`${t.weights} as w`, "w.id", "wl.weight_id")
    .whereIn("p.document_id", documentIds)
    .select({
      id: "p.id",
      documentId: "p.document_id",
      locale: "p.locale",
      publishedAt: "p.published_at",
      name: "p.name",
      odId: "p.od_id",
      compositeId: "p.composite_id",
      slug: "p.slug",
      numberOf: "p.number_of",
      likes: "p.likes",
      productOdId: "p.product_od_id",
      cmpId: "z.cmp_id",
      linkId: "tl.id",
      tobaccoRowId: "t.id",
      tobaccoDocumentId: "t.document_id",
      tobaccoLocale: "t.locale",
      tobaccoPublishedAt: "t.published_at",
      weightId: "wl.weight_id",
      weightDocumentId: "w.document_id",
      weightSize: "w.size",
    })
    .orderBy([{ column: "p.od_id" }, { column: "p.locale" }, { column: "p.id" }])
    .then((rows) =>
      rows.map((row) => ({
        ...row,
        published: Boolean(row.publishedAt),
        tobaccoPublished: Boolean(row.tobaccoPublishedAt),
      }))
    );

const loadTobaccoRows = (trx, t, documentIds) =>
  documentIds.length === 0
    ? []
    : trx(t.tobaccos)
        .whereIn("document_id", documentIds)
        .select({ id: "id", documentId: "document_id", locale: "locale", publishedAt: "published_at", name: "name" })
        .then((rows) => rows.map((row) => ({ ...row, published: Boolean(row.publishedAt) })));

const loadSnapshot = async (trx, schema, group, { lock }) => {
  const t = tablesOf(schema);
  if (lock) {
    await trx.raw("select pg_advisory_xact_lock(?)", [PRODUCT_LOCK_KEY]);
    await trx(t.products).whereIn("document_id", group.products).forUpdate().select("id");
  }
  const productRows = await loadProductRows(trx, t, group.products);
  const survivorRows = await loadTobaccoRows(trx, t, [group.survivor]);

  const siblingDocuments = survivorRows.length
    ? (
        await trx(`${t.products} as p`)
          .join(`${t.products_cmps} as z`, tobaccoZone())
          .join(`${t.components_products_tobaccos_tobacco_lnk} as tl`, "tl.tobacco_id", "z.cmp_id")
          .whereIn(
            "tl.inv_tobacco_id",
            survivorRows.map((row) => row.id)
          )
          .distinct({ documentId: "p.document_id" })
      ).map((row) => row.documentId)
    : [];
  const siblingRows = siblingDocuments.length
    ? await trx(t.products)
        .whereIn("document_id", siblingDocuments)
        .select({ documentId: "document_id", locale: "locale", productOdId: "product_od_id" })
    : [];

  const oldDocuments = [
    ...new Set(productRows.map((row) => row.tobaccoDocumentId).filter((id) => id && id !== group.survivor)),
  ];
  const oldTobaccoRows = await loadTobaccoRows(trx, t, oldDocuments);
  const oldRowIds = oldTobaccoRows.map((row) => row.id);
  const listedComponents = productRows.map((row) => row.cmpId).filter(Boolean);
  const outsideLinks = new Map();
  if (oldRowIds.length) {
    const fromTobaccoComponents = await trx(t.components_products_tobaccos_tobacco_lnk)
      .whereIn("inv_tobacco_id", oldRowIds)
      .modify((query) => (listedComponents.length ? query.whereNotIn("tobacco_id", listedComponents) : query))
      .select({ rowId: "inv_tobacco_id" });
    const fromHookahComponents = await trx(t.components_products_hookahs_tobacco_lnk)
      .whereIn("tobacco_id", oldRowIds)
      .select({ rowId: "tobacco_id" });
    const documentOf = new Map(oldTobaccoRows.map((row) => [row.id, row.documentId]));
    for (const { rowId } of [...fromTobaccoComponents, ...fromHookahComponents]) {
      const documentId = documentOf.get(rowId);
      outsideLinks.set(documentId, (outsideLinks.get(documentId) ?? 0) + 1);
    }
  }

  return { group, productRows, survivorRows, siblingRows, oldTobaccoRows, outsideLinks };
};

const applyPlan = async (trx, schema, plan) => {
  const t = tablesOf(schema);
  for (const relink of plan.relinks) {
    if (relink.linkId) {
      await trx(t.components_products_tobaccos_tobacco_lnk)
        .where("id", relink.linkId)
        .update({ inv_tobacco_id: relink.to });
    } else {
      await trx(t.components_products_tobaccos_tobacco_lnk).insert({ tobacco_id: relink.cmpId, inv_tobacco_id: relink.to });
    }
  }
  for (const { locale, key, documentIds } of plan.keys) {
    await trx(t.products).whereIn("document_id", documentIds).where("locale", locale).update({ product_od_id: key });
  }
  for (const { rowIds } of plan.unpublish) {
    await trx(t.tobaccos).whereIn("id", rowIds).whereNotNull("published_at").del();
  }
};

const comparable = (value) => (value instanceof Date ? value.toISOString() : String(value ?? ""));

const verify = (before, after, survivorIds) => {
  const problems = [];
  const afterById = new Map(after.map((row) => [row.id, row]));
  for (const row of before) {
    const now = afterById.get(row.id);
    if (!now) {
      problems.push(`product row ${row.id} disappeared`);
      continue;
    }
    for (const field of UNCHANGED) {
      if (comparable(row[field]) !== comparable(now[field])) {
        problems.push(`product row ${row.id}: ${field} changed`);
      }
    }
    if (!survivorIds.has(now.tobaccoRowId)) {
      problems.push(`product row ${row.id} does not point at the survivor`);
    }
  }
  return problems;
};

const describeGroup = (snapshot, plan, after, log) => {
  const { group, productRows, survivorRows, oldTobaccoRows } = snapshot;
  const tobaccoName = (documentId) =>
    [...survivorRows, ...oldTobaccoRows].find((row) => row.documentId === documentId && row.locale === "uk")?.name ??
    [...survivorRows, ...oldTobaccoRows].find((row) => row.documentId === documentId)?.name ??
    "";
  log(`  survivor tobacco ${group.survivor} "${tobaccoName(group.survivor)}"`);
  const afterRows = after ?? [];
  const keyAfter = new Map(plan.keys.map(({ locale, key }) => [locale, key]));
  for (const documentId of group.products) {
    const rows = productRows.filter((row) => row.documentId === documentId);
    if (rows.length === 0) {
      continue;
    }
    const main = rows.find((row) => row.locale === "uk" && row.published) ?? rows[0];
    const tobaccos = [...new Set(rows.map((row) => row.tobaccoDocumentId ?? "none"))].join(", ");
    const locales = [...new Set(rows.map((row) => row.locale))].sort();
    const keys = locales
      .map((locale) => {
        const before = [...new Set(rows.filter((row) => row.locale === locale).map((row) => row.productOdId))].join("/");
        const now = after
          ? [...new Set(afterRows.filter((row) => row.documentId === documentId && row.locale === locale).map((row) => row.productOdId))].join("/")
          : keyAfter.get(locale) ?? before;
        return `${locale} ${before} -> ${now}`;
      })
      .join(", ");
    const weight = [...new Set(rows.map((row) => row.weightSize).filter((size) => size !== null))].join("/") || "none";
    log(`  odId ${main.odId} ${documentId} "${main.name}" (${weight} g): tobacco ${tobaccos} -> ${group.survivor}; productOdId ${keys}`);
  }
  for (const { documentId } of plan.unpublish) {
    log(`  unpublish tobacco ${documentId} "${tobaccoName(documentId)}"`);
  }
  for (const { documentId, reason } of plan.keep) {
    log(`  keep tobacco ${documentId} "${tobaccoName(documentId)}" as is: ${reason}`);
  }
  for (const warning of plan.warnings) {
    log(`  warning: ${warning}`);
  }
};

/** Merges every group in its own transaction; without `apply` nothing is written. */
const mergeGroups = async ({ db, schema, list, apply = false, log = console.log }) => {
  const listErrors = validateMergeList(list);
  if (listErrors.length > 0) {
    for (const error of listErrors) log(`error: ${error}`);
    return { merged: 0, failed: list?.length ?? 0, errors: listErrors };
  }
  const result = { merged: 0, failed: 0, errors: [] };
  for (const [index, group] of list.entries()) {
    log(`group ${index + 1}${group.label ? ` "${group.label}"` : ""}:`);
    try {
      await db.transaction(
        async (trx) => {
          const snapshot = await loadSnapshot(trx, schema, group, { lock: apply });
          const plan = planMerge(snapshot);
          if (plan.errors.length > 0) {
            for (const error of plan.errors) log(`  error: ${error}`);
            throw Object.assign(new Error("plan has errors"), { planErrors: plan.errors });
          }
          if (!apply) {
            describeGroup(snapshot, plan, null, log);
            return;
          }
          await applyPlan(trx, schema, plan);
          const after = await loadProductRows(trx, tablesOf(schema), group.products);
          const problems = verify(snapshot.productRows, after, new Set(snapshot.survivorRows.map((row) => row.id)));
          if (problems.length > 0) {
            for (const problem of problems) log(`  error: ${problem}`);
            throw Object.assign(new Error("verification failed"), { planErrors: problems });
          }
          describeGroup(snapshot, plan, after, log);
        },
        apply ? undefined : { readOnly: true }
      );
      result.merged += 1;
      log(apply ? "  merged" : "  dry run: nothing written");
    } catch (error) {
      result.failed += 1;
      result.errors.push(...(error.planErrors ?? [error.message]));
      if (!error.planErrors) log(`  error: ${error.message}`);
      log("  skipped, nothing written for this group");
    }
  }
  log(`${apply ? "merged" : "ready to merge"}: ${result.merged}, failed: ${result.failed}`);
  return result;
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const [file] = args.positional;
  if (!file) {
    throw new Error("Pass the reviewed merge list: node scripts/merge-tobacco-weight-pairs.js <merge.json> [--apply]");
  }
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    const result = await mergeGroups({ db, schema, list, apply: args.apply });
    if (!args.apply) console.log("dry run: run again with --apply to write");
    if (result.failed > 0) process.exitCode = 1;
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

module.exports = { mergeGroups };
