"use strict";

const { SUPPLIER_LINK_UID } = require("./content-types");
const { adapterHasOptions } = require("./adapters");
const { cleanOption, linkKeyOf } = require("./links");

const PRODUCT_UID = "api::product.product";
const MARKER = { type: "api", name: "supplier-watch", key: "legacy-links-migration" };
const PROBLEMS = { type: "api", name: "supplier-watch", key: "legacy-links-problems" };
const LEGACY_FIELDS = ["supplierItem", "supplierOption"];
const LEGACY_DESCRIPTION = "Legacy and read-only: a copy of the main supplier link kept for a rollback. Link products through Supplier links (supplier_watch_link).";

const legacyRows = (strapi) =>
  strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "documentId", "supplierOption"],
    where: { supplierItem: { id: { $notNull: true } } },
    populate: { supplierItem: { select: ["id", "documentId"], populate: { supplier: { select: ["id", "adapter"] } } } },
    orderBy: { id: "asc" },
  });

// Rows of one product that disagree on the item or the colour have no single link to convert.
const legacyLink = (rows) => {
  const items = new Set(rows.map((row) => row.supplierItem.documentId));
  if (items.size > 1) return { conflict: "different-items", items: [...items] };
  const options = new Set(rows.map((row) => cleanOption(row.supplierOption)));
  if (options.size > 1) return { conflict: "different-options", items: [...items], options: [...options] };
  const adapter = rows[0].supplierItem.supplier?.adapter;
  return { itemDocumentId: [...items][0], option: adapter && !adapterHasOptions(adapter) ? null : [...options][0] };
};

const migrateProduct = (strapi, documentId, link) =>
  strapi.db.transaction(async () => {
    const existing = await strapi.db.query(SUPPLIER_LINK_UID).findOne({
      select: ["id"],
      where: { linkKey: linkKeyOf(documentId, link.itemDocumentId) },
    });
    if (existing) return "kept";
    await strapi.documents(SUPPLIER_LINK_UID).create({
      data: { product: documentId, supplierItem: link.itemDocumentId, supplierOption: link.option },
    });
    return "created";
  });

/**
 * Turns the old per-row `supplierItem`/`supplierOption` of products into supplier links, one transaction
 * per product. Existing links are never changed, so it can run any number of times.
 */
const migrateLegacySupplierLinks = async (strapi) => {
  const byProduct = new Map();
  for (const row of await legacyRows(strapi)) {
    if (!row.supplierItem?.documentId) continue;
    const rows = byProduct.get(row.documentId) ?? [];
    rows.push(row);
    byProduct.set(row.documentId, rows);
  }
  const totals = new Map();
  if (byProduct.size > 0) {
    const all = await strapi.db.query(PRODUCT_UID).findMany({ select: ["documentId"], where: { documentId: { $in: [...byProduct.keys()] } } });
    for (const row of all) totals.set(row.documentId, (totals.get(row.documentId) ?? 0) + 1);
  }
  const result = { products: byProduct.size, created: 0, kept: 0, partial: [], conflicts: [], failures: [] };
  for (const [documentId, rows] of byProduct) {
    const link = legacyLink(rows);
    if (link.conflict) {
      result.conflicts.push({ product: documentId, code: link.conflict, items: link.items, ...(link.options ? { options: link.options } : {}) });
      continue;
    }
    try {
      result[await migrateProduct(strapi, documentId, link)] += 1;
    } catch (error) {
      result.failures.push({ product: documentId, code: "migration-error", message: String(error?.message ?? error) });
      continue;
    }
    if ((totals.get(documentId) ?? 0) > rows.length) result.partial.push(documentId);
  }
  return result;
};

const problemKey = (problem) => `${problem.product}:${problem.code}`;

// Products the migration could not link wait here until a Telegram report has named them once.
const rememberProblems = async (strapi, problems) => {
  if (problems.length === 0) return;
  const store = strapi.store(PROBLEMS);
  const known = new Map(((await store.get({ key: PROBLEMS.key }))?.problems ?? []).map((problem) => [problemKey(problem), problem]));
  for (const problem of problems) known.set(problemKey(problem), problem);
  await store.set({ key: PROBLEMS.key, value: { problems: [...known.values()] } });
};

const pendingLinkProblems = async (strapi) => {
  if (typeof strapi?.store !== "function") return [];
  return (await strapi.store(PROBLEMS).get({ key: PROBLEMS.key }))?.problems ?? [];
};

const clearLinkProblems = async (strapi, reported) => {
  const store = strapi.store(PROBLEMS);
  const done = new Set(reported.map(problemKey));
  const left = ((await store.get({ key: PROBLEMS.key }))?.problems ?? []).filter((problem) => !done.has(problemKey(problem)));
  if (left.length > 0) await store.set({ key: PROBLEMS.key, value: { problems: left } });
  else await store.delete({ key: PROBLEMS.key });
};

// The Content Manager keeps its own copy of the layout, so the legacy fields are locked there too.
const lockLegacyFields = async (strapi) => {
  const service = strapi.plugin("content-manager")?.service("content-types");
  const model = service?.findContentType(PRODUCT_UID);
  if (!model) return;
  const configuration = await service.findConfiguration(model);
  const next = JSON.parse(JSON.stringify(configuration));
  for (const field of LEGACY_FIELDS) {
    const metadata = (next.metadatas[field] ??= { edit: {}, list: {} });
    metadata.edit = { ...metadata.edit, editable: false, description: LEGACY_DESCRIPTION };
  }
  if (JSON.stringify(next) !== JSON.stringify(configuration)) await service.updateConfiguration(model, next);
};

/**
 * Runs the migration until it has finished once, and again whenever the links table is empty: a rollback
 * to a release without supplier links drops that table, and the legacy fields it kept up to date refill it.
 */
const ensureSupplierLinksMigrated = async (strapi) => {
  const store = strapi.store(MARKER);
  const marker = await store.get({ key: MARKER.key });
  const links = await strapi.db.query(SUPPLIER_LINK_UID).count();
  if (marker && links > 0) return null;
  const result = await migrateLegacySupplierLinks(strapi);
  await rememberProblems(strapi, [...result.conflicts, ...result.failures]);
  await store.set({ key: MARKER.key, value: { version: 1, at: new Date().toISOString(), ...result } });
  const { products, created, kept, partial, conflicts, failures } = result;
  if (created > 0 || conflicts.length > 0 || failures.length > 0) {
    strapi.log.info(`Supplier watch: ${created} supplier links created from ${products} legacy-linked products (${kept} already linked, ${partial.length} were linked on some rows only)`);
  }
  for (const conflict of conflicts) {
    strapi.log.warn(`Supplier watch: product ${conflict.product} was not migrated (${conflict.code}: ${[...conflict.items, ...(conflict.options ?? [])].join(", ")}); link it with supplier_watch_link`);
  }
  for (const failure of failures) {
    strapi.log.error(`Supplier watch: product ${failure.product} was not migrated: ${failure.message}; link it with supplier_watch_link`);
  }
  return result;
};

const bootSupplierLinks = async (strapi) => {
  let result = null;
  try {
    result = await ensureSupplierLinksMigrated(strapi);
  } catch (error) {
    strapi.log.error(`Supplier watch: the supplier links migration failed and runs again on the next start: ${error?.message ?? error}`);
  }
  try {
    await lockLegacyFields(strapi);
  } catch (error) {
    strapi.log.warn(`Supplier watch: the legacy supplier fields were not locked in the admin: ${error?.message ?? error}`);
  }
  return result;
};

module.exports = {
  MARKER,
  PROBLEMS,
  bootSupplierLinks,
  clearLinkProblems,
  ensureSupplierLinksMigrated,
  lockLegacyFields,
  migrateLegacySupplierLinks,
  pendingLinkProblems,
};
