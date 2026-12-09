"use strict";

const { SUPPLIER_LINK_UID } = require("./content-types");
const { cleanOption, linkKeyOf } = require("./links");

const PRODUCT_UID = "api::product.product";
const MARKER = { type: "api", name: "supplier-watch", key: "legacy-links-migration" };
const LEGACY_FIELDS = ["supplierItem", "supplierOption"];
const LEGACY_DESCRIPTION = "Legacy, read-only and ignored: products are linked through Supplier links (supplier_watch_link).";

const legacyRows = (strapi) =>
  strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "documentId", "supplierOption"],
    where: { supplierItem: { id: { $notNull: true } } },
    populate: { supplierItem: { select: ["id", "documentId"] } },
    orderBy: { id: "asc" },
  });

// Rows of one product that disagree on the item or the colour have no single link to convert.
const legacyLink = (rows) => {
  const items = new Set(rows.map((row) => row.supplierItem.documentId));
  if (items.size > 1) return { conflict: "different-items", items: [...items] };
  const options = new Set(rows.map((row) => cleanOption(row.supplierOption)));
  if (options.size > 1) return { conflict: "different-options", items: [...items], options: [...options] };
  return { itemDocumentId: [...items][0], option: [...options][0] };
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
  const result = { products: byProduct.size, created: 0, kept: 0, partial: [], conflicts: [] };
  for (const [documentId, rows] of byProduct) {
    const link = legacyLink(rows);
    if (link.conflict) {
      result.conflicts.push({ product: documentId, code: link.conflict, items: link.items, ...(link.options ? { options: link.options } : {}) });
      continue;
    }
    result[await migrateProduct(strapi, documentId, link)] += 1;
    if ((totals.get(documentId) ?? 0) > rows.length) result.partial.push(documentId);
  }
  return result;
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
  await store.set({ key: MARKER.key, value: { version: 1, at: new Date().toISOString(), ...result } });
  const { products, created, kept, partial, conflicts } = result;
  if (created > 0 || conflicts.length > 0) {
    strapi.log.info(`Supplier watch: ${created} supplier links created from ${products} legacy-linked products (${kept} already linked, ${partial.length} were linked on some rows only)`);
  }
  for (const conflict of conflicts) {
    strapi.log.warn(`Supplier watch: product ${conflict.product} was not migrated (${conflict.code}: ${[...conflict.items, ...(conflict.options ?? [])].join(", ")}); link it with supplier_watch_link`);
  }
  return result;
};

const bootSupplierLinks = async (strapi) => {
  try {
    await lockLegacyFields(strapi);
    return await ensureSupplierLinksMigrated(strapi);
  } catch (error) {
    strapi.log.error(`Supplier watch: the supplier links migration failed and runs again on the next start: ${error?.message ?? error}`);
    return null;
  }
};

module.exports = { MARKER, bootSupplierLinks, ensureSupplierLinksMigrated, lockLegacyFields, migrateLegacySupplierLinks };
