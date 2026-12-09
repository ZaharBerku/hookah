"use strict";

const { exclusionOf, isPersonIgnored, toTime } = require("./freshness");
const { loadProductEntries, productsLinkedToSupplier } = require("./links");

const publicItem = (item) => ({
  documentId: item.documentId,
  externalId: item.externalId,
  url: item.url,
  name: item.name,
  price: item.price,
  inStock: item.inStock,
  options: item.options,
  state: item.state,
  watchDocumentId: item.watchDocumentId,
  lastSeenAt: item.lastSeenAt,
});

/**
 * Every existing product with at least one link to the supplier, with all its links, except our own stock:
 * those are only counted in `ownStockProducts`. `excluded` lists the supplier's items linked to the other
 * products, other than those a person ignored, whose data this run (started at `runAt`) did not refresh;
 * they are stale links in the diff. `now` dates the data of the other suppliers.
 */
const loadSupplierWorkList = async ({ strapi, supplier, runAt, now = new Date() }) => {
  const documentId = typeof supplier === "string" ? supplier : supplier?.documentId;
  if (!documentId) throw new Error("loadSupplierWorkList needs a supplier documentId");
  const runTime = toTime(runAt);
  if (runTime === null) throw new Error("loadSupplierWorkList needs the start time of the crawl");
  const linked = await loadProductEntries(strapi, await productsLinkedToSupplier(strapi, documentId));
  const products = linked.filter((entry) => !entry.ownStock);
  const excluded = new Map();
  for (const entry of products) {
    for (const link of entry.links) {
      if (link.supplier?.documentId !== documentId || !link.item || isPersonIgnored(link.item) || excluded.has(link.item.id)) continue;
      const exclusion = exclusionOf(link.item, runTime);
      if (exclusion) excluded.set(link.item.id, { ...publicItem(link.item), ...exclusion });
    }
  }
  return {
    supplier: { documentId },
    context: { supplierDocumentId: documentId, runTime, now: toTime(now) ?? Date.now() },
    products,
    linkedProducts: products.length,
    ownStockProducts: linked.length - products.length,
    excluded: [...excluded.entries()].sort(([a], [b]) => a - b).map(([, item]) => item),
    warnings: [],
  };
};

module.exports = { loadSupplierWorkList };
