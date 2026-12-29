"use strict";

const { finalPrice, kop } = require("./settlement");

function salePortion({ quote, privateTerms }, received) {
  if (!finalPrice(quote)) return null;
  const quantities = new Map();
  for (const { lineId, quantity } of received ?? quote.lines) {
    if (!kop(quantity) || !quantity) throw new Error("Invalid collected quantity");
    quantities.set(lineId, (quantities.get(lineId) ?? 0) + quantity);
  }
  const terms = new Map(privateTerms.lines.map((line) => [line.lineId, line]));
  const lines = [];
  let storePackingKop = 0;
  let packingKop = 0;
  for (const line of quote.lines) {
    const quantity = quantities.get(line.lineId);
    if (quantity === undefined) continue;
    quantities.delete(line.lineId);
    if (quantity > line.quantity) throw new Error("Collected quantity exceeds the sale");
    const term = terms.get(line.lineId);
    if (!term || term.compositeId !== line.compositeId) throw new Error("Missing agreed order position");
    const lineKop = quantity === line.quantity ? line.lineKop : Math.floor(line.lineKop * quantity / line.quantity);
    lines.push({ ...line, quantity, lineKop, purchaseKop: term.purchaseKop });
    storePackingKop ||= term.storePackingKop ?? 0;
    if (line.benefitLabel === "code" && term.withCode?.promoPricing?.packingKop) packingKop = quote.packingKop;
  }
  if (quantities.size) throw new Error("Unknown collected position");
  const goodsKop = lines.reduce((sum, line) => sum + line.lineKop, 0);
  if (received == null && goodsKop !== quote.goodsKop) throw new Error("Invalid agreed order total");
  if (received == null) packingKop = quote.packingKop;
  return { lines, goodsKop, packingKop, totalKop: goodsKop + packingKop, storePackingKop };
}

module.exports = { salePortion };
