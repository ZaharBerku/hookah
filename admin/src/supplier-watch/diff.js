"use strict";

const RESTOCK_QUANTITY = 10;

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const samePrice = (a, b) => Math.abs(a - b) < 0.005;

const optionKey = (name) =>
  String(name ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const optionNames = (options) =>
  new Set(
    (Array.isArray(options) ? options : [])
      .map((option) => optionKey(typeof option === "string" ? option : option?.name))
      .filter(Boolean)
  );

/** Groups product rows (locales, draft and published) into one entry per document. */
const groupProducts = (products) => {
  const documents = new Map();
  for (const row of products ?? []) {
    if (!row?.documentId) continue;
    const entry = documents.get(row.documentId) ?? { documentId: row.documentId, rows: [] };
    entry.rows.push(row);
    documents.set(row.documentId, entry);
  }
  return [...documents.values()].map(({ documentId, rows }) => {
    const option = rows.map((row) => row.supplierOption).find((value) => typeof value === "string" && value.trim() !== "");
    const stocks = rows.map((row) => toNumber(row.numberOf) ?? 0);
    return {
      documentId,
      prices: rows.map((row) => toNumber(row.price)),
      numberOf: Math.min(...stocks),
      supplierOption: option ? option.trim() : null,
    };
  });
};

const stockTarget = (item, product, available) => {
  if (item.state === "gone") return { inStock: false, reason: "supplier-gone" };
  if (item.inStock !== true && item.inStock !== false) return null;
  if (!item.inStock) return { inStock: false, reason: "supplier-out-of-stock" };
  if (!product.supplierOption) return { inStock: true, reason: "supplier-in-stock" };
  return available.has(optionKey(product.supplierOption))
    ? { inStock: true, reason: "option-in-stock" }
    : { inStock: false, reason: "option-not-listed" };
};

/**
 * The price and stock changes our products need so they follow one supplier item.
 * `linkedProducts` are product rows that link to the item: `{ documentId, price, numberOf, supplierOption }`;
 * several rows of the same document are merged. Each change is
 * `{ productDocumentId, supplierItemDocumentId, field, from, to, reason, option }`.
 */
const diffSupplierItem = (supplierItem, linkedProducts) => {
  const item = supplierItem ?? {};
  const changes = [];
  const available = optionNames(item.options);
  const supplierPrice = toNumber(item.price);

  for (const product of groupProducts(linkedProducts)) {
    const base = { productDocumentId: product.documentId, supplierItemDocumentId: item.documentId ?? null };

    if (item.state !== "gone" && supplierPrice !== null) {
      const current = product.prices.find((price) => price === null || !samePrice(price, supplierPrice));
      if (current !== undefined) {
        changes.push({ ...base, field: "price", from: current, to: supplierPrice, reason: "price-changed", option: null });
      }
    }

    const target = stockTarget(item, product, available);
    if (!target) continue;
    const option = product.supplierOption;
    if (!target.inStock && product.numberOf !== 0) {
      changes.push({ ...base, field: "numberOf", from: product.numberOf, to: 0, reason: target.reason, option });
    } else if (target.inStock && product.numberOf <= 0) {
      changes.push({ ...base, field: "numberOf", from: product.numberOf, to: RESTOCK_QUANTITY, reason: target.reason, option });
    }
  }
  return changes;
};

module.exports = { RESTOCK_QUANTITY, diffSupplierItem, groupProducts };
