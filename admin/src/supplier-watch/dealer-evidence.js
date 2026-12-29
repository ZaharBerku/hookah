"use strict";

const { adapterHasOptions } = require("./adapters");
const { resolveVariants } = require("./adapters/kalyanchik-variants");
const { FRESH_RUN_STATUSES, toTime } = require("./freshness");

const isoTime = (value) => {
  const time = value instanceof Date ? value.getTime() : Date.parse(value ?? "");
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

// The time of a stored date; a check whose run date has none is refused by its reader.
const stampOf = (value) => (typeof value === "string" ? toTime(value) : null);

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
// `noChoiceBefore` carries it through the visits without a dealer view. A check its reader refuses carries nothing.
const knownNoChoice = (previous) =>
  stampOf(previous.runAt) !== null &&
  (previous.noChoiceBefore === true || (previous.choice === false && FRESH_RUN_STATUSES.has(previous.runStatus)));

// A visit stamps the cards it writes with the start of its own crawl, which the clock may put before the start
// of the run. A check that names that stamp belongs to the card that carries it, wherever the run start falls.
const stampedBy = (evidence, stamp) => {
  const visitAt = stampOf(evidence.visitAt);
  return visitAt !== null && toTime(stamp) === visitAt;
};

// An unconfirmed check holds a card that carries a stamp of its visit or was seen since its run began. A check
// written over it before the card is stamped again holds the card for the same stamps: `unconfirmedBefore`.
const holdsCard = (evidence, { lastSeenAt, lastPageAt }) =>
  evidence.unconfirmedBefore === true ||
  Math.max(toTime(lastSeenAt) ?? 0, toTime(lastPageAt) ?? 0) >= (stampOf(evidence.runAt) ?? 0) ||
  stampedBy(evidence, lastSeenAt) ||
  stampedBy(evidence, lastPageAt);

const isSameCard = (supplier, externalId, previous) =>
  previous !== null &&
  typeof previous === "object" &&
  !Array.isArray(previous) &&
  previous.supplierDocumentId === supplier.documentId &&
  previous.adapter === supplier.adapter &&
  previous.externalId === String(externalId);

// A stored check its reader refuses, of another card or without a run date, leaves the card unconfirmed, and so
// does an unconfirmed check that holds the card: only a run that ends usable confirms the check written over either.
const keepsHold = (previous, sameCard, stamps) => {
  if (previous === null || previous === undefined) return false;
  if (!sameCard || stampOf(previous.runAt) === null) return true;
  return !FRESH_RUN_STATUSES.has(previous.runStatus) && holdsCard(previous, stamps);
};

// What one visit confirmed for an item. `previous` is the item's stored check, `stamps` the times stored for the
// item and `checked` says the visit checked the item itself. `variants`: whole cards, `parts`: cut ones.
const buildDealerEvidence = ({
  supplier,
  runAt,
  visitAt = null,
  runOwner = null,
  checkedAt,
  externalId,
  cost,
  variants,
  options,
  stormSku,
  parts = null,
  previous = null,
  stamps = null,
  checked = false,
}) => {
  const readAt = isoTime(checkedAt);
  const visitedAt = isoTime(visitAt);
  const checkedCostKop = readAt === null ? null : kopOf(cost);
  const sharedCards = adapterHasOptions(supplier.adapter);
  const tables = sharedCards && readAt !== null && Array.isArray(variants) && variants.length > 0 ? variants : null;
  const cut = sharedCards && Array.isArray(parts) ? parts.filter(Boolean) : [];
  const resolved = sharedCards ? resolveVariants(tables ?? [], options, cut) : null;
  const sku = typeof stormSku === "string" ? stormSku.trim() : "";
  const listedChoice = resolved && resolved.colors.length > 0 ? true : null;
  const sameCard = isSameCard(supplier, externalId, previous);
  const known = sharedCards && sameCard && knownChoice(previous);
  // A card that was not read whole can show a choice, never the absence of one.
  const shown = cut.some((part) => part.choice === true);
  const choice = shown ? true : tables ? resolved.choice : listedChoice ?? (known ? true : null);
  const sameItem = checked && sameCard;
  const held = stamps !== null && keepsHold(previous, sameCard, stamps);
  const knownPlain = sameItem && sharedCards && !known && choice !== true && knownNoChoice(previous);
  return {
    supplierDocumentId: supplier.documentId,
    adapter: supplier.adapter,
    externalId: String(externalId),
    runAt: isoTime(runAt),
    // The stamp the visit leaves on the cards it writes: its crawl has a clock of its own beside `runAt`.
    ...(visitedAt === null ? {} : { visitAt: visitedAt }),
    priceCheckedAt: checkedCostKop === null ? null : readAt,
    checkedCostKop,
    priceScope: checkedCostKop === null ? "unknown" : resolved ? cardScope({ pricing: resolved.pricing, choice }) : "variant",
    tableCheckedAt: tables ? readAt : null,
    colors: resolved ? resolved.colors : [],
    stormSku: sku || null,
    choice,
    ...(known && choice === false ? { choiceBefore: true } : {}),
    ...(knownPlain ? { noChoiceBefore: true } : {}),
    ...(held ? { unconfirmedBefore: true } : {}),
    ...(sameItem && typeof previous.fullRunId === "string" ? { fullRunId: previous.fullRunId } : {}),
    ...(typeof runOwner === "string" && runOwner !== "" ? { runOwner } : {}),
    runStatus: null,
  };
};

module.exports = { buildDealerEvidence, holdsCard, stampOf, stampedBy };
