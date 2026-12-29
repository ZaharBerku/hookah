"use strict";

const { adapterHasOptions } = require("./adapters");
const { resolveVariants } = require("./adapters/kalyanchik-variants");
const { FRESH_RUN_STATUSES } = require("./freshness");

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

// A choice the dealer card showed holds for that very card until a dealer read of the card finds none in a run
// that ends usable: `choiceBefore` on a read that found none keeps the choice in force until then.
const knownChoice = (previous) =>
  previous.choice === true || (previous.choiceBefore === true && !FRESH_RUN_STATUSES.has(previous.runStatus));

// A dealer read of the card that found no choice in a run that ended usable is the proof that the card has none:
// `noChoiceBefore` carries it through the visits that had no dealer view of the card.
const knownNoChoice = (previous) =>
  previous.noChoiceBefore === true || (previous.choice === false && FRESH_RUN_STATUSES.has(previous.runStatus));

const isSameCard = (supplier, externalId, previous) =>
  previous !== null &&
  typeof previous === "object" &&
  !Array.isArray(previous) &&
  previous.supplierDocumentId === supplier.documentId &&
  previous.adapter === supplier.adapter &&
  previous.externalId === String(externalId);

// What one visit confirmed for an item; of the same card's check stored before (`previous`) a known colour choice is kept, and
// for a visit that `checked` the item the full run it counted for and a confirmed read without a choice.
// `runOwner` names the visiting run, and `runStatus` stays null, until that run ends usable.
const buildDealerEvidence = ({
  supplier,
  runAt,
  runOwner = null,
  checkedAt,
  externalId,
  cost,
  variants,
  options,
  stormSku,
  previous = null,
  checked = false,
}) => {
  const readAt = isoTime(checkedAt);
  const checkedCostKop = readAt === null ? null : kopOf(cost);
  const sharedCards = adapterHasOptions(supplier.adapter);
  const tables = sharedCards && readAt !== null && Array.isArray(variants) && variants.length > 0 ? variants : null;
  const resolved = sharedCards ? resolveVariants(tables ?? [], options) : null;
  const sku = typeof stormSku === "string" ? stormSku.trim() : "";
  const listedChoice = resolved && resolved.colors.length > 0 ? true : null;
  const sameCard = isSameCard(supplier, externalId, previous);
  const known = sharedCards && sameCard && knownChoice(previous);
  const choice = tables ? resolved.choice : listedChoice ?? (known ? true : null);
  const sameItem = checked && sameCard;
  const knownPlain = sameItem && sharedCards && !known && choice !== true && knownNoChoice(previous);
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
    choice,
    ...(known && choice === false ? { choiceBefore: true } : {}),
    ...(knownPlain ? { noChoiceBefore: true } : {}),
    ...(sameItem && typeof previous.fullRunId === "string" ? { fullRunId: previous.fullRunId } : {}),
    ...(typeof runOwner === "string" && runOwner !== "" ? { runOwner } : {}),
    runStatus: null,
  };
};

module.exports = { buildDealerEvidence };
