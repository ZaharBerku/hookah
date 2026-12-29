"use strict";

const { adapterHasOptions } = require("./adapters");
const { resolveVariants } = require("./adapters/kalyanchik-variants");

const isoTime = (value) => {
  const time = value instanceof Date ? value.getTime() : Date.parse(value ?? "");
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

const kopOf = (cost) => {
  const kop = typeof cost === "number" ? Math.round(cost * 100) : NaN;
  return Number.isSafeInteger(kop) && kop > 0 ? kop : null;
};

// A card with a colour choice shares one price, so that price is an estimate for each colour.
const cardScope = ({ pricing, choice }) => {
  if (pricing === "variant") return "variantRequired";
  if (pricing !== "card") return "unknown";
  return choice ? "card" : "variant";
};

// A choice the dealer card showed holds for that very card until a dealer read of the card finds none.
const keptChoice = (supplier, externalId, previous) => {
  if (previous === null || typeof previous !== "object" || Array.isArray(previous) || previous.choice !== true) return null;
  const sameCard =
    previous.supplierDocumentId === supplier.documentId &&
    previous.adapter === supplier.adapter &&
    previous.externalId === String(externalId);
  return sameCard ? true : null;
};

// What one visit confirmed for an item: `checkedAt` is the dealer read, null without one; `cost` the stored
// price that read confirmed; `variants` the item's dealer card tables. Of the check stored before (`previous`)
// only a known colour choice is kept, and only while this visit did not read the dealer card.
// `runStatus` stays null until the run that made the visit ends usable and still holds the supplier lock.
const buildDealerEvidence = ({ supplier, runAt, checkedAt, externalId, cost, variants, options, stormSku, previous = null }) => {
  const readAt = isoTime(checkedAt);
  const checkedCostKop = readAt === null ? null : kopOf(cost);
  const sharedCards = adapterHasOptions(supplier.adapter);
  const tables = sharedCards && readAt !== null && Array.isArray(variants) && variants.length > 0 ? variants : null;
  const resolved = sharedCards ? resolveVariants(tables ?? [], options) : null;
  const sku = typeof stormSku === "string" ? stormSku.trim() : "";
  const listedChoice = resolved && resolved.colors.length > 0 ? true : null;
  return {
    supplierDocumentId: supplier.documentId,
    adapter: supplier.adapter,
    externalId: String(externalId),
    runAt: isoTime(runAt),
    priceCheckedAt: checkedCostKop === null ? null : readAt,
    checkedCostKop,
    priceScope: checkedCostKop === null ? "unknown" : resolved ? cardScope(resolved) : "variant",
    tableCheckedAt: tables ? readAt : null,
    colors: resolved ? resolved.colors : [],
    stormSku: sku || null,
    choice: tables ? resolved.choice : listedChoice ?? (sharedCards ? keptChoice(supplier, externalId, previous) : null),
    runStatus: null,
  };
};

module.exports = { buildDealerEvidence };
