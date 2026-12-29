"use strict";

const { readPackingFee } = require("../order-report/settings");
const { SOURCE, WARNING } = require("./offers");

const QUALITY = { confirmed: "confirmed", estimated: "estimated", unknown: "unknown" };
const QUALITY_ORDER = [QUALITY.confirmed, QUALITY.estimated, QUALITY.unknown];
const ORIGIN = { input: "input", reportEstimate: "reportEstimate", unknown: "unknown" };
const REASON = {
  cardPrice: "card-price",
  accountingEstimate: "accounting-estimate",
  variantPrice: "variant-price-required",
  priceUnconfirmed: "price-unconfirmed",
  purchasePriceMissing: "purchase-price-missing",
  purchasePriceConflict: WARNING.purchasePrice,
  keptCostPayment: "kept-cost-payment-unknown",
  packingUnknown: "packing-unknown",
  outOfRange: "amount-out-of-range",
};
const UNCOVERED = "uncovered-lines";
const FEE_SOURCES = [SOURCE.own, SOURCE.storm, SOURCE.kalyanchik];

// A plan counts only offers priced here, each for the group it was priced for.
const pricedFor = new WeakMap();

const isKop = (value) => Number.isSafeInteger(value) && value >= 0;
const safe = (value) => (Number.isSafeInteger(value) ? value : null);
const difference = (left, right) => (left === null || right === null ? null : safe(left - right));
const total = (values) => values.reduce((sum, value) => (sum === null || value === null ? null : safe(sum + value)), 0);
const worst = (...qualities) => QUALITY_ORDER[Math.max(...qualities.map((quality) => QUALITY_ORDER.indexOf(quality)))];
const outOfRange = () => ({ source: null, key: null, positions: [], reason: REASON.outOfRange });

// Hryvnias become whole kopecks once, here; a sum that is not a whole number of kopecks is not taken.
const kopOfUah = (uah) => {
  if (!(uah >= 0)) return null;
  const kop = Math.round(uah * 100);
  return Number.isSafeInteger(kop) && kop / 100 === uah ? kop + 0 : null;
};

// Share of the whole in percent with two decimals, rounded once at the end, a half away from zero.
const percentOf = (partKop, wholeKop) => {
  if (partKop === null || wholeKop === null || wholeKop <= 0) return null;
  const hundredths = Number(((BigInt(Math.abs(partKop)) * 20000n) / BigInt(wholeKop) + 1n) / 2n);
  if (!Number.isSafeInteger(hundredths)) return null;
  return partKop < 0 && hundredths !== 0 ? -hundredths / 100 : hundredths / 100;
};

const accountingCost = (group, offer) => {
  if (isKop(offer.purchasePriceKop)) return { unitCostKop: offer.purchasePriceKop, reason: null };
  const conflict = group.warnings.includes(WARNING.purchasePrice);
  return { unitCostKop: null, reason: conflict ? REASON.purchasePriceConflict : REASON.purchasePriceMissing };
};

// The price of a card with a colour choice is shared by its colours, so it is an estimate for each of them.
const dealerPrice = (offer) => {
  const shared = offer.priceScope === "card";
  if ((shared || offer.priceScope === "variant") && isKop(offer.currentCostKop) && offer.currentCostKop > 0) {
    return {
      unitCostKop: offer.currentCostKop,
      quality: shared ? QUALITY.estimated : QUALITY.confirmed,
      reason: shared ? REASON.cardPrice : null,
    };
  }
  const reason = offer.priceScope === "variantRequired" ? REASON.variantPrice : REASON.priceUnconfirmed;
  return { unitCostKop: null, quality: QUALITY.unknown, reason };
};

// Own stock and kept-cost brands are costed by the accounting price; a kept-cost site price is never ours.
const unitCost = (group, offer) => {
  const own = offer.source === SOURCE.own;
  if (!own && offer.keepCost !== true) return dealerPrice(offer);
  const { unitCostKop, reason } = accountingCost(group, offer);
  if (unitCostKop === null) return { unitCostKop, quality: QUALITY.unknown, reason };
  return own
    ? { unitCostKop, quality: QUALITY.confirmed, reason: null }
    : { unitCostKop, quality: QUALITY.estimated, reason: REASON.accountingEstimate };
};

const priceOffer = (group, offer) => {
  if (!group.offers.includes(offer)) throw new TypeError("Only an offer the group may be bought from can be priced");
  const unit = unitCost(group, offer);
  const countable = Number.isSafeInteger(group.quantity) && group.quantity > 0;
  const costKop = unit.unitCostKop === null || !countable ? null : safe(unit.unitCostKop * group.quantity);
  const overflow = unit.unitCostKop !== null && costKop === null;
  const dealerPayment = offer.keepCost === true ? null : costKop;
  const priced = Object.freeze({
    ...offer,
    unitCostKop: unit.unitCostKop,
    purchaseKop: offer.source === SOURCE.own ? 0 : dealerPayment,
    costKop,
    quality: overflow ? QUALITY.unknown : unit.quality,
    reason: overflow ? REASON.outOfRange : unit.reason,
  });
  pricedFor.set(priced, group);
  return priced;
};

const packingFees = (strapi, packingUah) => {
  const input = packingUah ?? {};
  if (typeof input !== "object" || Array.isArray(input)) throw new TypeError("Packing amounts are given per source");
  if (Object.keys(input).some((source) => !FEE_SOURCES.includes(source))) throw new TypeError("Unknown packing source");
  const fees = {};
  for (const source of FEE_SOURCES) {
    const uah = input[source];
    if (uah !== null && uah !== undefined) {
      if (typeof uah !== "number") throw new TypeError("A packing amount is a number of hryvnias");
      const amountKop = kopOfUah(uah);
      if (amountKop === null) throw new RangeError("A packing amount is zero or more, in whole kopecks");
      fees[source] = { amountKop, origin: ORIGIN.input };
    } else if (source === SOURCE.kalyanchik) {
      fees[source] = { amountKop: readPackingFee(strapi) * 100, origin: ORIGIN.reportEstimate };
    } else {
      fees[source] = { amountKop: null, origin: ORIGIN.unknown };
    }
  }
  return fees;
};

const feeOf = (fees, source) => {
  const fee = fees !== null && typeof fees === "object" && Object.hasOwn(fees, source) ? fees[source] : null;
  const known = Boolean(fee) && isKop(fee.amountKop) && [ORIGIN.input, ORIGIN.reportEstimate].includes(fee.origin);
  return known ? { amountKop: fee.amountKop, origin: fee.origin } : { amountKop: null, origin: ORIGIN.unknown };
};

const firstPosition = (row) => Math.min(...row.lines.map((line) => line.position));

const rowOf = (group, offer) => {
  const lines = group.lines.map((line) => {
    const revenueKop = isKop(line.revenueKop) ? line.revenueKop : null;
    const costKop = offer.costKop === null ? null : safe(offer.unitCostKop * line.quantity);
    const marginKop = difference(revenueKop, costKop);
    return { position: line.position, quantity: line.quantity, revenueKop, costKop, marginKop, marginPercent: percentOf(marginKop, revenueKop) };
  });
  const revenueKop = total(lines.map((line) => line.revenueKop));
  const marginKop = difference(revenueKop, offer.costKop);
  return {
    key: group.key,
    name: group.name,
    quantity: group.quantity,
    revenueKop,
    marginKop,
    marginPercent: percentOf(marginKop, revenueKop),
    lines,
    offer,
  };
};

// A sum is known only when every part is; the known parts are still added up and the rest is named.
const tally = (parts) => {
  let knownKop = 0;
  let quality = QUALITY.confirmed;
  const missing = [];
  for (const part of parts) {
    if (part.kop === null) {
      missing.push(part.missing);
    } else {
      knownKop = knownKop === null ? null : safe(knownKop + part.kop);
      quality = worst(quality, part.quality);
    }
  }
  if (knownKop === null) missing.push(outOfRange());
  const complete = missing.length === 0;
  return { kop: complete ? knownKop : null, quality: complete ? quality : QUALITY.unknown, knownKop, missing };
};

const subtract = (left, right) => {
  const kop = difference(left.kop, right.kop);
  const overflow = left.kop !== null && right.kop !== null && kop === null;
  return {
    kop,
    quality: overflow ? QUALITY.unknown : worst(left.quality, right.quality),
    knownKop: difference(left.knownKop, right.knownKop),
    missing: [...left.missing, ...right.missing, ...(overflow ? [outOfRange()] : [])],
  };
};

const goodsOf = (rows) => {
  const sumOf = (read) =>
    tally(
      rows.map((row) => {
        const [kop, quality, reason] = read(row);
        const positions = row.lines.map((line) => line.position);
        return { kop, quality, missing: { source: row.offer.source, key: row.key, positions, reason } };
      })
    );
  return {
    revenue: sumOf((row) => [row.revenueKop, QUALITY.confirmed, REASON.outOfRange]),
    purchase: sumOf(({ offer }) => [
      offer.purchaseKop,
      offer.source === SOURCE.own ? QUALITY.confirmed : offer.quality,
      offer.keepCost === true ? REASON.keptCostPayment : offer.reason,
    ]),
    cost: sumOf(({ offer }) => [offer.costKop, offer.quality, offer.reason]),
    margin: sumOf((row) => [row.marginKop, row.offer.quality, row.offer.costKop === null ? row.offer.reason : REASON.outOfRange]),
  };
};

const detailOf = ({ quality, knownKop, missing }) => ({ quality, knownKop, missing });

const goodsTotals = ({ revenue, purchase, cost, margin }) => ({
  sums: {
    revenueKop: revenue.kop,
    purchaseKop: purchase.kop,
    costKop: cost.kop,
    marginKop: margin.kop,
    marginPercent: percentOf(margin.kop, revenue.kop),
  },
  details: {
    revenueKop: detailOf(revenue),
    purchaseKop: detailOf(purchase),
    costKop: detailOf(cost),
    marginKop: detailOf(margin),
    marginPercent: { quality: margin.quality, missing: [...margin.missing] },
  },
});

// `assignments` are `{ group, offer }` with the offer priced by `priceOffer`; `manual` lines are only set apart.
const summarizePlan = (assignments, fees, manual) => {
  const counted = new Set();
  const count = ({ position }) => {
    if (counted.has(position)) throw new TypeError("An order line can be counted only once");
    counted.add(position);
  };
  const rowsBySource = new Map();
  for (const { group, offer } of assignments) {
    if (pricedFor.get(offer) !== group) throw new TypeError("An assignment takes an offer priced for its own group");
    group.lines.forEach(count);
    rowsBySource.set(offer.source, [...(rowsBySource.get(offer.source) ?? []), rowOf(group, offer)]);
  }
  manual.forEach(count);

  const lists = [...rowsBySource]
    .map(([source, found]) => {
      const rows = found.sort((a, b) => firstPosition(a) - firstPosition(b));
      const { sums, details } = goodsTotals(goodsOf(rows));
      return { source, packing: feeOf(fees, source), rows, totals: { ...sums, details } };
    })
    .sort((a, b) => firstPosition(a.rows[0]) - firstPosition(b.rows[0]));

  const goods = goodsOf(lists.flatMap((list) => list.rows));
  const packing = tally(
    lists.map(({ source, packing: fee }) => ({
      kop: fee.amountKop,
      quality: fee.origin === ORIGIN.input ? QUALITY.confirmed : QUALITY.estimated,
      missing: { source, key: null, positions: [], reason: REASON.packingUnknown },
    }))
  );
  const afterPacking = subtract(goods.margin, packing);
  const { sums, details } = goodsTotals(goods);
  const flagged = [["revenue", goods.revenue], ["purchase", goods.purchase], ["cost", goods.cost], ["packing", packing]];

  return {
    dispatches: lists.length,
    lists,
    totals: {
      ...sums,
      packingKop: packing.kop,
      afterPackingKop: afterPacking.kop,
      uncoveredRevenueKop: total(manual.map((line) => (isKop(line.revenueKop) ? line.revenueKop : null))),
      details: { ...details, packingKop: detailOf(packing), afterPackingKop: detailOf(afterPacking) },
    },
    partial: manual.length > 0,
    warnings: [
      ...(manual.length > 0 ? [UNCOVERED] : []),
      ...flagged.filter(([, sum]) => sum.quality !== QUALITY.confirmed).map(([name, sum]) => `${name}-${sum.quality}`),
    ],
  };
};

module.exports = { ORIGIN, QUALITY, REASON, UNCOVERED, packingFees, priceOffer, summarizePlan };
