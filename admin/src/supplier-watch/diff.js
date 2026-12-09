"use strict";

const RESTOCK_QUANTITY = 10;

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const positivePrice = (value) => {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
};

const samePrice = (a, b) => Math.abs(a - b) < 0.005;

const optionKey = (name) =>
  String(name ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const optionNames = (options) =>
  new Set(
    (Array.isArray(options) ? options : [])
      .map((option) => optionKey(typeof option === "string" ? option : option?.name))
      .filter(Boolean)
  );

// Rows of one document (locales, draft and published) merge into one entry. Zeroing is due while any row
// has stock; a restock only when every row is empty.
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
      lowestStock: Math.min(...stocks),
      highestStock: Math.max(...stocks),
      supplierOption: option ? option.trim() : null,
    };
  });
};

const stockTarget = (item, product, available) => {
  if (item.state === "gone") return { inStock: false, reason: "supplier-gone" };
  if (item.inStock !== true && item.inStock !== false) return null;
  if (!item.inStock) return { inStock: false, reason: "supplier-out-of-stock" };
  if (!product.supplierOption) return { inStock: true, reason: "supplier-in-stock" };
  if (available.size === 0) return { warning: "options-missing" };
  return available.has(optionKey(product.supplierOption))
    ? { inStock: true, reason: "option-in-stock" }
    : { inStock: false, reason: "option-not-listed" };
};

const WARNING_MESSAGES = {
  "options-missing": "the supplier item lists no options, so the stock of this option is left unchanged",
  "stock-rows-differ": "some rows of the product are out of stock and some are not, so the stock is left unchanged",
};

const diffSupplierItemWithWarnings = (supplierItem, linkedProducts) => {
  const item = supplierItem ?? {};
  const changes = [];
  const warnings = [];
  const available = optionNames(item.options);
  const supplierPrice = positivePrice(item.price);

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
    if (target.warning) {
      warnings.push({ ...base, code: target.warning, option, message: WARNING_MESSAGES[target.warning] });
    } else if (!target.inStock && (product.highestStock !== 0 || product.lowestStock !== 0)) {
      const from = product.highestStock !== 0 ? product.highestStock : product.lowestStock;
      changes.push({ ...base, field: "numberOf", from, to: 0, reason: target.reason, option });
    } else if (target.inStock && product.highestStock <= 0) {
      changes.push({ ...base, field: "numberOf", from: product.highestStock, to: RESTOCK_QUANTITY, reason: target.reason, option });
    } else if (target.inStock && product.lowestStock <= 0) {
      warnings.push({ ...base, code: "stock-rows-differ", option, message: WARNING_MESSAGES["stock-rows-differ"] });
    }
  }
  return { changes, warnings };
};

const diffSupplierItem = (supplierItem, linkedProducts) => diffSupplierItemWithWarnings(supplierItem, linkedProducts).changes;

module.exports = { RESTOCK_QUANTITY, diffSupplierItem, diffSupplierItemWithWarnings, groupProducts, optionKey };
