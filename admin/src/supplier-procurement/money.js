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
const MAX_KOP = BigInt(Number.MAX_SAFE_INTEGER);

// A plan counts only offers priced here, each for the group it was priced for.
const pricedFor = new WeakMap();

const isKop = (value) => Number.isSafeInteger(value) && value >= 0;
const isCount = (value) => Number.isSafeInteger(value) && value > 0;
const safe = (value) => (Number.isSafeInteger(value) ? value : null);
const difference = (left, right) => (left === null || right === null ? null : safe(left - right));
const times = (unitKop, quantity) => (unitKop === null || !isCount(quantity) ? null : safe(unitKop * quantity));
const total = (values) => values.reduce((sum, value) => (sum === null || value === null ? null : safe(sum + value)), 0);
const worst = (...qualities) => QUALITY_ORDER[Math.max(...qualities.map((quality) => QUALITY_ORDER.indexOf(quality)))];
const outOfRange = () => ({ source: null, key: null, positions: [], reason: REASON.outOfRange });
const isRangeMark = (entry) => entry.reason === REASON.outOfRange && entry.key === null;

// Whole hundredths of an amount, taken from the digits of its shortest decimal form: hryvnias become kopecks
// here, once, with no float arithmetic. An amount with a finer fraction or outside safe integers has none.
const hundredthsOf = (amount) => {
  const digits = Number.isFinite(amount) ? /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount)) : null;
  if (!digits) return null;
  const count = BigInt(digits[1]) * 100n + BigInt((digits[2] ?? "").padEnd(2, "0"));
  return count <= MAX_KOP ? Number(count) : null;
};

// Share of the whole in percent with two decimals, rounded once at the end, a half away from zero.
// A share the number cannot carry to two decimals is not given.
const percentOf = (partKop, wholeKop) => {
  if (partKop === null || wholeKop === null || wholeKop <= 0) return null;
  const hundredths = Number(((BigInt(Math.abs(partKop)) * 20000n) / BigInt(wholeKop) + 1n) / 2n);
  const percent = hundredths / 100;
  if (hundredthsOf(percent) !== hundredths) return null;
  return partKop < 0 && hundredths !== 0 ? -percent : percent;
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
  const costKop = times(unit.unitCostKop, group.quantity);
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
      const amountKop = hundredthsOf(uah);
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
    const costKop = times(offer.unitCostKop, line.quantity);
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
      missing.push(...part.missing);
    } else {
      knownKop = knownKop === null ? null : safe(knownKop + part.kop);
      quality = worst(quality, part.quality);
    }
  }
  if (knownKop === null) missing.push(outOfRange());
  const complete = missing.length === 0;
  return { kop: complete ? knownKop : null, quality: complete ? quality : QUALITY.unknown, knownKop, missing };
};

// A sum that rests on one out of range is unknown as well; what is known of it stays.
const beyond = (sum) => ({
  kop: null,
  quality: QUALITY.unknown,
  knownKop: sum.knownKop,
  missing: sum.missing.some(isRangeMark) ? sum.missing : [...sum.missing, outOfRange()],
});

const subtract = (left, right) => {
  const knownKop = difference(left.knownKop, right.knownKop);
  const overflow = left.knownKop !== null && right.knownKop !== null && knownKop === null;
  const kop = overflow ? null : difference(left.kop, right.kop);
  const parts = [...left.missing, ...right.missing];
  const named = parts.filter((entry) => !isRangeMark(entry));
  return {
    kop,
    quality: kop === null ? QUALITY.unknown : worst(left.quality, right.quality),
    knownKop,
    missing: overflow || named.length < parts.length ? [...named, outOfRange()] : named,
  };
};

// What the margin of a row lacks: its revenue, its cost, or with both known a difference that does not fit.
const marginGaps = ({ revenueKop, offer }) => {
  const gaps = [...(revenueKop === null ? [REASON.outOfRange] : []), ...(offer.costKop === null ? [offer.reason] : [])];
  return gaps.length > 0 ? gaps : [REASON.outOfRange];
};

const goodsOf = (rows) => {
  const sumOf = (read) =>
    tally(
      rows.map((row) => {
        const [kop, quality, ...reasons] = read(row);
        const gap = (reason) => ({ source: row.offer.source, key: row.key, positions: row.lines.map((line) => line.position), reason });
        return { kop, quality, missing: [...new Set(reasons)].map(gap) };
      })
    );
  const revenue = sumOf((row) => [row.revenueKop, QUALITY.confirmed, REASON.outOfRange]);
  const purchase = sumOf(({ offer }) => [
    offer.purchaseKop,
    offer.source === SOURCE.own ? QUALITY.confirmed : offer.quality,
    offer.keepCost === true ? REASON.keptCostPayment : offer.reason,
  ]);
  const cost = sumOf(({ offer }) => [offer.costKop, offer.quality, offer.reason]);
  const margin = sumOf((row) => [row.marginKop, row.offer.quality, ...marginGaps(row)]);
  const fits = revenue.knownKop !== null && cost.knownKop !== null;
  return { revenue, purchase, cost, margin: fits ? margin : beyond(margin) };
};

const detailOf = ({ quality, knownKop, missing }) => ({ quality, knownKop, missing });

// Without revenue there is no percent and nothing is missing; a percent out of range is named as such.
const goodsTotals = ({ revenue, purchase, cost, margin }) => {
  const marginPercent = percentOf(margin.kop, revenue.kop);
  const share = margin.kop !== null && revenue.kop > 0 && marginPercent === null ? beyond(margin) : margin;
  return {
    sums: { revenueKop: revenue.kop, purchaseKop: purchase.kop, costKop: cost.kop, marginKop: margin.kop, marginPercent },
    details: {
      revenueKop: detailOf(revenue),
      purchaseKop: detailOf(purchase),
      costKop: detailOf(cost),
      marginKop: detailOf(margin),
      marginPercent: { quality: share.quality, missing: [...share.missing] },
    },
  };
};

// `assignments` are `{ group, offer }` with the offer priced by `priceOffer`; `manual` lines are only set apart.
// `buyerPackingKop`, paid by the buyer for the whole order, is added once after packing when no line is set apart.
const summarizePlan = (assignments, fees, manual, buyerPackingKop = 0) => {
  if (!isKop(buyerPackingKop)) throw new TypeError("The packing a buyer paid is whole kopecks from zero up");
  const counted = new Set();
  const count = ({ position }) => {
    if (counted.has(position)) throw new TypeError("An order line can be counted only once");
    counted.add(position);
  };
  const rowsBySource = new Map();
  for (const { group, offer } of assignments) {
    if (pricedFor.get(offer) !== group) throw new TypeError("An assignment takes an offer priced for its own group");
    group.lines.forEach(count);
    if (!rowsBySource.has(offer.source)) rowsBySource.set(offer.source, []);
    rowsBySource.get(offer.source).push(rowOf(group, offer));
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
      missing: [{ source, key: null, positions: [], reason: REASON.packingUnknown }],
    }))
  );
  const paid = manual.length === 0 && buyerPackingKop > 0;
  const received = { kop: buyerPackingKop, quality: QUALITY.confirmed, knownKop: buyerPackingKop, missing: [] };
  const afterPacking = subtract(goods.margin, paid ? subtract(packing, received) : packing);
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
