"use strict";

// Moves each confirmed group of a reviewed plan onto one tobacco entry. Dry run unless --apply.
// Usage: node scripts/merge-tobacco-weight-pairs.js <plan.json> [--apply]

const fs = require("node:fs");
const { TOBACCO_COMPONENT, UsageError, parseArgs, planMerge, tobaccoUsers, validatePlan, versionKey } = require("./lib/tobacco-weights");
const {
  connect,
  tablesOf,
  assertTables,
  selectIn,
  loadProductRows,
  loadTobaccoLinks,
  lockProductDocuments,
  takeProductLock,
  runCli,
} = require("./lib/catalog-db");

const USAGE = "node scripts/merge-tobacco-weight-pairs.js <plan.json> [--apply]";
const STORE_KEY = "api_product_last-productOdId";
const PROTECTED = ["odId", "compositeId", "slug", "numberOf", "stockBase", "likes", "publishedAt", "updatedAt"];
const KNOWN_LINKS = [
  { table: "tobaccos_tastes_lnk", column: "tobacco_id" },
  { table: "tobaccos_weights_lnk", column: "tobacco_id" },
  { table: "components_products_tobaccos_tobacco_lnk", column: "inv_tobacco_id" },
  { table: "components_products_hookahs_tobacco_lnk", column: "tobacco_id" },
];

class GroupError extends Error {
  constructor(errors) {
    super(errors.join("; "));
    this.errors = errors;
  }
}
class DryRunDone extends Error {}

const unique = (values) => [...new Set(values)];

const tobaccoLinkTables = async (db, schema, log) => {
  const { rows } = await db.raw(
    `select c.conrelid::regclass::text as tbl, a.attname as col
       from pg_constraint c
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
      where c.contype = 'f' and c.confrelid = ?::regclass`,
    [`${schema}.tobaccos`]
  );
  const found = rows.map(({ tbl, col }) => ({ table: tbl.split(".").pop().replace(/"/g, ""), column: col }));
  const all = new Map([...KNOWN_LINKS, ...found].map((link) => [`${link.table}.${link.column}`, link]));
  for (const link of KNOWN_LINKS) {
    if (!found.some((fk) => fk.table === link.table && fk.column === link.column)) {
      log(`note: ${link.table}.${link.column} has no foreign key to tobaccos; it is cleaned explicitly`);
    }
  }
  return [...all.values()].map((link) => ({ ...link, outgoing: link.table.startsWith("tobaccos_") }));
};

const allocateKey = async (trx, schema) => {
  const t = tablesOf(schema);
  const stored = await trx(t.strapi_core_store_settings).where("key", STORE_KEY).forUpdate().first("value");
  let issued = 0;
  try {
    issued = Number(JSON.parse(stored?.value ?? "0")) || 0;
  } catch {
    issued = Number(stored?.value) || 0;
  }
  const { max } = await trx(t.products).max({ max: "product_od_id" }).first();
  const next = Math.max(issued, Number(max) || 0) + 1;
  if (stored) {
    await trx(t.strapi_core_store_settings).where("key", STORE_KEY).update({ value: JSON.stringify(next) });
  } else {
    await trx(t.strapi_core_store_settings).insert({ key: STORE_KEY, value: JSON.stringify(next), type: "number" });
  }
  return next;
};

const describeRow = (row) => `odId ${row.odId} ${row.documentId} ${versionKey(row.locale, row.published)} (row ${row.id})`;

const comparable = (value) => (value instanceof Date ? value.toISOString() : String(value ?? ""));

const lockGroup = async (trx, schema, group) => {
  const t = tablesOf(schema);
  const listed = group.products.map((product) => product.documentId);
  await lockProductDocuments(trx, schema, listed);
  const rows = await loadProductRows(trx, schema, { documentIds: listed });
  const cmpIds = rows.map((row) => row.cmpId).filter(Boolean).sort((a, b) => a - b);
  await selectIn(cmpIds, (chunk) =>
    trx(t.components_products_tobaccos).whereIn("id", chunk).orderBy("id").forUpdate().select("id")
  );
  const tobaccos = unique([
    group.survivor,
    ...group.products.flatMap((product) => Object.values(product.tobacco ?? {})),
    ...rows.map((row) => row.tobacco?.documentId),
  ]).filter(Boolean);
  await trx(t.tobaccos).whereIn("document_id", tobaccos).orderBy("id").forNoKeyUpdate().select("id");
  await takeProductLock(trx);
};

const loadGroup = async (trx, schema, group) => {
  const t = tablesOf(schema);
  const listed = group.products.map((product) => product.documentId);
  const productRows = await loadProductRows(trx, schema, { documentIds: listed });
  const replaced = unique(productRows.map((row) => row.tobacco?.documentId)).filter((id) => id && id !== group.survivor);
  const tobaccoRows = (
    await trx(t.tobaccos)
      .whereIn("document_id", [group.survivor, ...replaced])
      .select({ id: "id", documentId: "document_id", locale: "locale", publishedAt: "published_at", name: "name" })
  ).map((row) => ({ ...row, published: Boolean(row.publishedAt) }));
  const links = await loadTobaccoLinks(trx, schema, { tobaccoDocumentIds: [group.survivor, ...replaced] });
  const groupComponents = new Set(productRows.map((row) => row.cmpId).filter(Boolean));
  const outsideLinks = new Map();
  for (const link of links) {
    if (link.tobaccoDocumentId !== group.survivor && !(link.kind === TOBACCO_COMPONENT && groupComponents.has(link.cmpId))) {
      outsideLinks.set(link.tobaccoDocumentId, (outsideLinks.get(link.tobaccoDocumentId) ?? 0) + 1);
    }
  }
  const candidates = unique(productRows.map((row) => row.productOdId).filter((key) => key !== null && key !== undefined));
  const outsideKeys = new Map();
  if (candidates.length > 0) {
    for (const { locale, key } of await trx(t.products)
      .whereIn("product_od_id", candidates)
      .whereNotIn("document_id", listed)
      .distinct({ locale: "locale", key: "product_od_id" })) {
      if (!outsideKeys.has(locale)) outsideKeys.set(locale, new Set());
      outsideKeys.get(locale).add(Number(key));
    }
  }
  return {
    group,
    productRows,
    survivorRows: tobaccoRows.filter((row) => row.documentId === group.survivor),
    oldTobaccoRows: tobaccoRows.filter((row) => row.documentId !== group.survivor),
    users: tobaccoUsers(links.filter((link) => link.kind === TOBACCO_COMPONENT)),
    outsideKeys,
    outsideLinks,
  };
};

const referencesTo = async (trx, schema, linkTables, rowIds, { outgoing }) => {
  let count = 0;
  for (const link of linkTables.filter((entry) => entry.outgoing === outgoing)) {
    const [{ total }] = await trx(`${schema}.${link.table}`).whereIn(link.column, rowIds).count({ total: "*" });
    count += Number(total);
  }
  return count;
};

const unpublishTobacco = async (trx, schema, linkTables, documentId) => {
  const t = tablesOf(schema);
  const rows = await trx(t.tobaccos).where("document_id", documentId).orderBy("id").forUpdate().select("id", "locale", "published_at");
  const published = rows.filter((row) => row.published_at);
  const incoming = await referencesTo(trx, schema, linkTables, rows.map((row) => row.id), { outgoing: false });
  if (incoming > 0) {
    return { kept: `${incoming} link(s) appeared since the plan was made` };
  }
  const removed = {};
  for (const link of linkTables.filter((entry) => entry.outgoing)) {
    removed[link.table] = await trx(`${schema}.${link.table}`).whereIn(link.column, published.map((row) => row.id)).del();
  }
  await trx(t.tobaccos).whereIn("id", published.map((row) => row.id)).del();
  return { rows: published, removed };
};

const verify = async (trx, schema, linkTables, { group, productRows, survivorRows }, keys, unpublished) => {
  const t = tablesOf(schema);
  const problems = [];
  const listed = group.products.map((product) => product.documentId);
  const after = new Map(
    (await loadProductRows(trx, schema, { documentIds: listed })).map((row) => [row.id, row])
  );
  const survivor = new Map(survivorRows.map((row) => [versionKey(row.locale, row.published), row.id]));
  for (const row of productRows) {
    const now = after.get(row.id);
    if (!now) {
      problems.push(`${describeRow(row)} disappeared`);
      continue;
    }
    for (const field of PROTECTED) {
      if (comparable(row[field]) !== comparable(now[field])) {
        problems.push(`${describeRow(row)}: ${field} changed`);
      }
    }
    if (now.tobacco?.rowId !== survivor.get(versionKey(row.locale, row.published))) {
      problems.push(`${describeRow(row)} does not point at the survivor version of its locale and status`);
    }
    if (Number(now.productOdId) !== keys.get(row.locale)) {
      problems.push(`${describeRow(row)} has productOdId ${now.productOdId}, expected ${keys.get(row.locale)}`);
    }
  }
  if (after.size !== productRows.length) {
    problems.push("the group gained product rows while it was merged");
  }
  for (const [locale, key] of keys) {
    const [{ total }] = await trx(t.products)
      .where({ locale, product_od_id: key })
      .whereNotIn("document_id", listed)
      .count({ total: "*" });
    if (Number(total) > 0) {
      problems.push(`${total} product row(s) outside the group hold productOdId ${key} in ${locale}`);
    }
  }
  for (const { documentId, rows } of unpublished) {
    const left = await trx(t.tobaccos).where("document_id", documentId).select("id", "published_at");
    if (left.some((row) => row.published_at) || left.length === 0) {
      problems.push(`tobacco ${documentId} is not left as a draft only`);
    }
    const ids = rows.map((row) => row.id);
    if (
      (await referencesTo(trx, schema, linkTables, ids, { outgoing: true })) +
        (await referencesTo(trx, schema, linkTables, ids, { outgoing: false })) >
      0
    ) {
      problems.push(`link rows of unpublished tobacco ${documentId} are left behind`);
    }
  }
  return problems;
};

const mergeGroup = async (trx, schema, linkTables, group, log) => {
  await lockGroup(trx, schema, group);
  const snapshot = await loadGroup(trx, schema, group);
  const plan = planMerge(snapshot);
  if (plan.errors.length > 0) {
    throw new GroupError(plan.errors);
  }
  const t = tablesOf(schema);
  const lines = [];
  for (const { row, linkId, from, to } of plan.relinks) {
    await trx(t.components_products_tobaccos_tobacco_lnk).where("id", linkId).update({ inv_tobacco_id: to.id });
    lines.push(`${describeRow(row)}: tobacco ${from.documentId} (row ${from.rowId}) -> ${group.survivor} (row ${to.id})`);
  }
  const keys = new Map();
  const listed = group.products.map((product) => product.documentId);
  for (const { locale, key, rows } of plan.keys) {
    const final = key ?? (await allocateKey(trx, schema));
    if (key === null) {
      lines.push(`new productOdId ${final} for ${locale}`);
    }
    keys.set(locale, final);
    await trx(t.products).whereIn("document_id", listed).where("locale", locale).update({ product_od_id: final });
    for (const row of rows) {
      if (Number(row.productOdId) !== final || row.productOdId === null) {
        lines.push(`${describeRow(row)}: productOdId ${row.productOdId ?? "none"} -> ${final}`);
      }
    }
  }
  const unpublished = [];
  for (const { documentId } of plan.unpublish) {
    const result = await unpublishTobacco(trx, schema, linkTables, documentId);
    if (result.kept) {
      lines.push(`keep tobacco ${documentId}: ${result.kept}`);
      continue;
    }
    unpublished.push({ documentId, rows: result.rows });
    const removed = Object.entries(result.removed).map(([table, count]) => `${table} ${count}`).join(", ");
    lines.push(
      `unpublish tobacco ${documentId}: published rows ${result.rows.map((row) => `${row.locale} ${row.id}`).join(", ")} deleted; links removed: ${removed}`
    );
  }
  for (const { documentId, reason } of plan.keep) {
    lines.push(`keep tobacco ${documentId}: ${reason}`);
  }
  const problems = await verify(trx, schema, linkTables, snapshot, keys, unpublished);
  if (problems.length > 0) {
    throw new GroupError(problems.map((problem) => `verification failed: ${problem}`));
  }
  if (lines.length === 0) {
    lines.push("nothing to change");
  }
  for (const line of lines) {
    log(`  ${line}`);
  }
};

const runGroups = async ({ db, schema, groups, linkTables, apply, log, result }) => {
  const runOne = async (trx, group) => {
    log(`group ${group.position}${group.label ? ` "${group.label}"` : ""}:`);
    try {
      await trx.transaction(async (step) => {
        await mergeGroup(step, schema, linkTables, group, log);
      });
      result.merged += 1;
      log(apply ? "  merged" : "  would merge");
    } catch (error) {
      result.failed += 1;
      const errors = error instanceof GroupError ? error.errors : [error.message];
      result.errors.push(...errors);
      for (const message of errors) log(`  error: ${message}`);
      log("  skipped, nothing written for this group");
    }
  };
  if (apply) {
    for (const group of groups) {
      await db.transaction((trx) => runOne(trx, group));
    }
    return;
  }
  await db
    .transaction(async (trx) => {
      await lockProductDocuments(trx, schema, unique(groups.flatMap((group) => group.products.map((product) => product.documentId))));
      for (const group of groups) {
        await runOne(trx, group);
      }
      throw new DryRunDone();
    })
    .catch((error) => {
      if (!(error instanceof DryRunDone)) throw error;
    });
};

const mergePlan = async ({ db, schema, plan, apply = false, log = console.log }) => {
  const result = { merged: 0, failed: 0, unconfirmed: 0, errors: validatePlan(plan) };
  if (result.errors.length > 0) {
    for (const error of result.errors) log(`error: ${error}`);
    result.failed = Array.isArray(plan?.groups) ? plan.groups.length : 1;
    return result;
  }
  const linkTables = await tobaccoLinkTables(db, schema, log);
  const groups = [];
  plan.groups.forEach((group, index) => {
    if (group.confirmed === true) {
      groups.push({ ...group, position: index + 1 });
    } else {
      result.unconfirmed += 1;
      log(`group ${index + 1}${group.label ? ` "${group.label}"` : ""}: not confirmed, skipped`);
    }
  });
  await runGroups({ db, schema, groups, linkTables, apply, log, result });
  log(`${apply ? "merged" : "would merge"}: ${result.merged}, failed: ${result.failed}, not confirmed: ${result.unconfirmed}`);
  if (!apply) log("dry run: every change above was rolled back");
  return result;
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2), { apply: "boolean" }, { positional: 1 });
  const [file] = args.positional;
  if (!file) {
    throw new UsageError("the plan file is required");
  }
  const plan = JSON.parse(fs.readFileSync(file, "utf8"));
  const { db, schema } = connect();
  try {
    await assertTables(db, schema);
    const result = await mergePlan({ db, schema, plan, apply: args.apply });
    if (result.failed > 0) process.exitCode = 1;
  } finally {
    await db.destroy();
  }
};

if (require.main === module) {
  runCli(main, USAGE);
}

module.exports = { mergePlan };
