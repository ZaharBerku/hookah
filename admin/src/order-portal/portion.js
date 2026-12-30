"use strict";

const { finalPrice, kop } = require("./settlement");
const { expense, atCost } = require("./packing");

function parcelPortion(sale, received) {
  const ids = new Set(received.map(({ parcelId }) => parcelId));
  const selected = sale.privateTerms.parcels.filter(({ parcelId }) => ids.has(parcelId));
  if (ids.size !== selected.length) throw new Error("Unknown received parcel");
  const part = salePortion(sale, selected.flatMap(({ allocations }) => allocations));
  const chargeable = new Set(sale.quote.lines.filter(atCost).map(({ lineId }) => lineId));
  let storePackingKop = 0, packingKop = 0;
  for (const parcel of selected) {
    storePackingKop += expense(parcel);
    if (parcel.allocations.some(({ lineId }) => chargeable.has(lineId))) packingKop += expense(parcel);
  }
  return { ...part, packingKop, storePackingKop, totalKop: part.goodsKop + packingKop };
}

function salePortion({ quote, privateTerms }, received) {
  if (!finalPrice(quote)) return null;
  if (received?.[0]?.parcelId) return parcelPortion({ quote, privateTerms }, received);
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
  if (received == null) {
    packingKop = quote.packingKop;
    if (privateTerms.parcels) storePackingKop = privateTerms.parcels.reduce((sum, parcel) => sum + expense(parcel), 0);
  }
  return { lines, goodsKop, packingKop, totalKop: goodsKop + packingKop, storePackingKop };
}

module.exports = { salePortion, parcelPortion };
