"use strict";

const { createHash } = require("node:crypto");
const { readOrderReportConfig } = require("../../../order-report/settings");
const { kalyanchikDocuments } = require("../../../order-report/suppliers");
const { lineAmountsKop, packingKopOf } = require("./order-amounts");

const NO_PROMO_CATEGORIES = new Set(["pod"]);

const costTerms = (strapi, promo) => ({
  categoryIds: [...new Set(promo.categories
    .filter(({ name }) => !NO_PROMO_CATEGORIES.has(name))
    .map(({ documentId }) => documentId))].sort(),
  packingKop: readOrderReportConfig(strapi).packingFee * 100,
});

const purchaseKop = (product, rows, regular) => {
  const price = Number(product.purchasePrice);
  const kop = Math.round(price * 100);
  if (!Number.isSafeInteger(kop) || kop <= 0 || kop / 100 !== price) return null;
  if (kop * regular.quantity > lineAmountsKop(regular).totalKop) return null;
  const consistent = rows.every((row) => !row.publishedAt || row.compositeId !== product.compositeId || (
    row.documentId === product.documentId && row.odId === product.odId &&
    Number(row.price) === regular.price && (Number(row.discount) || 0) === regular.discount &&
    row.category?.documentId === product.category?.documentId && Number(row.purchasePrice) === price
  ));
  return consistent ? kop : null;
};

const costOrderItems = async (strapi, db, items, rows, regular, terms, supplied) => {
  const candidates = [];
  const order = items.map(({ product }, index) => {
    const line = regular[index];
    const eligible = !NO_PROMO_CATEGORIES.has(line.category) && terms.categoryIds.includes(product.category?.documentId);
    const kop = eligible ? purchaseKop(product, rows, line) : null;
    if (kop === null) {
      return { ...line, promoPricing: { status: eligible ? "fallback" : "regular", packingKop: 0 } };
    }
    candidates.push(product.documentId);
    return { ...line, price: kop / 100, discount: 0, promoPricing: { status: "cost", packingKop: 0 } };
  });
  if (terms.packingKop > 0 && candidates.length) {
    const shipped = supplied ?? await kalyanchikDocuments(strapi, db, candidates);
    for (const [index, line] of order.entries()) {
      if (line.promoPricing.status === "cost" && shipped.has(items[index].product.documentId)) {
        line.promoPricing.packingKop = terms.packingKop;
      }
    }
  }
  return order;
};

const costQuote = (promo, terms, items, regular, order) => {
  const lines = order.map((line) => {
    const { unitKop, totalKop } = lineAmountsKop(line);
    const { compositeId, quantity, promoPricing: { status } } = line;
    return { compositeId, quantity, unitKop, totalKop, status };
  });
  const regularKop = regular.reduce((sum, line) => sum + lineAmountsKop(line).totalKop, 0);
  const goodsKop = lines.reduce((sum, line) => sum + line.totalKop, 0);
  const packingKop = packingKopOf(order);
  const quote = { mode: "cost", name: promo.name, lines, goodsKop, packingKop, totalKop: goodsKop + packingKop, regularKop };
  const conditions = items.map(({ product }, index) => [
    product.documentId, regular[index].price, regular[index].discount, order[index].promoPricing.packingKop,
  ]);
  const quoteId = createHash("sha256").update(JSON.stringify([
    promo.documentId, promo.dateStart, promo.dateEnd, Number(promo.minAmount), terms, conditions, quote,
  ])).digest("hex");
  return { ...quote, quoteId };
};

module.exports = { NO_PROMO_CATEGORIES, costTerms, costOrderItems, costQuote };
