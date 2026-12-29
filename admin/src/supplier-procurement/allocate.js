"use strict";

const { ORIGIN, QUALITY, REASON, priceOffer, summarizePlan } = require("./money");
const { SOURCE, sourceDemand } = require("./offers");

const BASIS = { goodsAndPacking: "goodsAndPacking", goodsOnly: "goodsOnly", partial: "partial", unavailable: "unavailable" };
const NOTE = {
  primaryIncomplete: "primary-price-incomplete",
  keptCostMoved: "kept-cost-source-changed",
  packingEstimate: "packing-estimate",
  splitLoses: "split-loses-after-packing",
};
const MAX_KOP = BigInt(Number.MAX_SAFE_INTEGER);
const nothing = () => ({ primary: null, alternative: null, comparison: null });

const sum = (left, right) => {
  if (left === null || right === null) return null;
  const result = left + right;
  return Number.isSafeInteger(result) ? result : null;
};
const total = (values) => values.reduce(sum, 0);
const firstPosition = (group) => Math.min(...group.lines.map((line) => line.position));

// The units of a group, summed exactly from its lines: `group.quantity` may already be rounded.
const unitsOf = (group) => group.lines.reduce((units, line) => units + BigInt(line.quantity), 0n);

// What a variant is ranked by, exactly: the payment to the dealer, nothing for own stock, and the accounting
// estimate of a kept-cost brand, which every card of its product shares. Only an unread price has no amount.
const rankedKop = (units, offer) => {
  if (offer.source === SOURCE.own) return 0n;
  return offer.unitCostKop === null ? null : BigInt(offer.unitCostKop) * units;
};
const readable = (amount) => (amount !== null && amount <= MAX_KOP ? Number(amount) : null);
const byAmount = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const byPlace = (a, b) => a.place - b.place;

// A group with one offer is bought from it in every variant, so an amount it lacks is the same unknown in all of
// them and is left out of the ranking, like a fee every variant pays. The sums of a variant still lack it.
const rankedAmounts = (units, offers) => {
  const amounts = offers.map((offer) => rankedKop(units, offer));
  return offers.length === 1 && amounts[0] === null ? [0n] : amounts;
};

// Per set of sources used so far: the cheapest fully priced path and the one the supplier priority prefers.
// Paths are extended in the order of that priority, so the first to reach a set is preferred and `place` ranks them.
const advance = (paths, group, offers, bitOf) => {
  const reached = new Map();
  const amounts = rankedAmounts(unitsOf(group), offers);
  let place = 0;
  for (const previous of paths) {
    for (const [index, offer] of offers.entries()) {
      const used = previous.used | bitOf(offer.source);
      const amount = amounts[index];
      const ranked = previous.ranked === null || amount === null ? null : previous.ranked + amount;
      const step = { previous, group, offer, used, ranked, place };
      const kept = reached.get(used) ?? { priced: null, preferred: step };
      if (ranked !== null && (kept.priced === null || ranked < kept.priced.ranked)) kept.priced = step;
      reached.set(used, kept);
      place += 1;
    }
  }
  return reached;
};

const pathsOf = (reached) => {
  const kept = [...reached.values()].flatMap(({ priced, preferred }) => [priced ?? preferred, preferred]);
  return [...new Set(kept)].sort(byPlace);
};

const variantOf = (step, fees, manual, buyerPackingKop) => {
  const assignments = [];
  for (let at = step; at.previous; at = at.previous) assignments.push({ group: at.group, offer: at.offer });
  assignments.reverse();
  const plan = summarizePlan(assignments, fees, manual, buyerPackingKop);
  const packing = new Map(plan.lists.map((list) => [list.source, list.packing]));
  return { assignments, plan, packing, ranked: step.ranked, goodsKop: readable(step.ranked), place: step.place };
};

// Variants are weighed on one basis: goods with packing when every fee that differs among them is known,
// goods alone otherwise. Without a priced variant the supplier priority decides.
const cheapestOf = (variants) => {
  const priced = variants.filter((variant) => variant.ranked !== null);
  if (priced.length === 0) return [...variants].sort(byPlace)[0];
  const everywhere = (source) => priced.every((variant) => variant.packing.has(source));
  const packed = priced.map((variant) => {
    const differing = [...variant.packing].filter(([source]) => !everywhere(source)).map(([, fee]) => fee.amountKop);
    return differing.includes(null) ? null : differing.reduce((amount, feeKop) => amount + BigInt(feeKop), variant.ranked);
  });
  const withPacking = packed.every((amount) => amount !== null);
  return priced
    .map((variant, index) => ({ variant, amount: withPacking ? packed[index] : variant.ranked }))
    .sort((a, b) => byAmount(a.amount, b.amount) || a.variant.plan.dispatches - b.variant.plan.dispatches || byPlace(a.variant, b.variant))[0]
    .variant;
};

// Only what differs between the variants is compared: a row bought from the same offer and a fee paid in
// both drop out, known or not. A row that moves without a known payment on both sides leaves no saving.
const compare = (primary, split) => {
  const reasons = new Set(primary.goodsKop === null ? [NOTE.primaryIncomplete] : []);
  const qualities = [];
  const paid = [];
  const taken = [];
  let open = primary.goodsKop === null;
  primary.assignments.forEach(({ offer: from }, index) => {
    const to = split.assignments[index].offer;
    if (from === to) return;
    const sides = [from, to];
    const unknown = sides.filter((side) => side.purchaseKop === null);
    if (unknown.length > 0) {
      open = true;
      for (const side of unknown) reasons.add(side.keepCost === true ? NOTE.keptCostMoved : side.reason);
      return;
    }
    paid.push(from.purchaseKop);
    taken.push(to.purchaseKop);
    for (const side of sides) {
      qualities.push(side.quality);
      if (side.quality === QUALITY.estimated) reasons.add(side.reason);
    }
  });

  const feesOnlyIn = (one, other) => [...one.packing].filter(([source]) => !other.packing.has(source)).map(([, fee]) => fee);
  const [dropped, added] = [feesOnlyIn(primary, split), feesOnlyIn(split, primary)];
  const addedKop = total(added.map((fee) => fee.amountKop));
  const packingDeltaKop = sum(total(dropped.map((fee) => fee.amountKop)), addedKop === null ? null : -addedKop);
  for (const fee of [...dropped, ...added]) {
    if (fee.amountKop === null) reasons.add(REASON.packingUnknown);
    else if (fee.origin === ORIGIN.reportEstimate && packingDeltaKop !== null) {
      qualities.push(QUALITY.estimated);
      reasons.add(NOTE.packingEstimate);
    }
  }

  const takenKop = total(taken);
  const knownKop = paid.length > 0 || !open ? sum(total(paid), takenKop === null ? null : -takenKop) : null;
  const savingsKop = open ? null : sum(knownKop, packingDeltaKop);
  const partial = knownKop === null ? BASIS.unavailable : BASIS.partial;
  const complete = savingsKop === null ? BASIS.goodsOnly : BASIS.goodsAndPacking;
  const basis = open ? partial : complete;
  const estimated = qualities.includes(QUALITY.estimated) ? QUALITY.estimated : QUALITY.confirmed;
  return {
    basis,
    goodsDeltaKop: knownKop,
    packingDeltaKop,
    savingsKop,
    extraDispatches: split.plan.dispatches - primary.plan.dispatches,
    quality: basis === BASIS.unavailable ? QUALITY.unknown : estimated,
    reasons: [...reasons],
  };
};

// A split is offered when it is cheaper, or priced where the primary variant is not. A tie is not
// mentioned; a split that is cheaper for the goods and loses after packing is only explained.
const weigh = (primary, split) => {
  const comparison = compare(primary, split);
  if (primary.goodsKop === null) return { alternative: split, comparison };
  if (!(comparison.goodsDeltaKop > 0) || comparison.savingsKop === 0) return { alternative: null, comparison: null };
  if (comparison.savingsKop < 0) {
    return { alternative: null, comparison: { ...comparison, reasons: [...comparison.reasons, NOTE.splitLoses] } };
  }
  return { alternative: split, comparison };
};

// The other dealer's offers, only when that dealer alone could ship everything the primary one ships:
// a variant with one dealer beside the primary one means the primary variant has one dealer as well.
const backupsOf = (primary, variants) => {
  const dealers = ({ packing }) => [...packing.keys()].filter((source) => source !== SOURCE.own);
  const rival = variants.find((variant) => variant !== primary && dealers(variant).length === 1);
  const bought = (rival?.assignments ?? []).filter(({ offer }) => offer.source !== SOURCE.own);
  return new Map(bought.map(({ group, offer }) => [group.key, offer]));
};

// `demand` counts the units of the chosen offers only; `backupOffer` and `referenceOffers` are shown
// beside a row and are in no sum.
const present = (variant, backups) => {
  const demand = sourceDemand(variant.assignments);
  const groups = new Map(variant.assignments.map(({ group }) => [group.key, group]));
  return {
    ...variant.plan,
    lists: variant.plan.lists.map((list) => ({
      ...list,
      rows: list.rows.map((row) => ({
        ...row,
        backupOffer: backups.get(row.key) ?? null,
        referenceOffers: groups.get(row.key).referenceOffers,
      })),
      demand: demand.filter((entry) => entry.source === list.source),
    })),
  };
};

// `groups` and `manual` come from `resolveOffers` for one order, `fees` from `packingFees`. `buyerPackingKop` is what
// the buyer paid for packing of that order: it is in the sums after packing and in no choice between the variants.
const allocate = ({ groups, manual, buyerPackingKop = 0 }, fees) => {
  if (groups.length === 0) return nothing();
  const bits = new Map();
  const bitOf = (source) => bits.get(source) ?? bits.set(source, 1 << bits.size).get(source);
  let paths = [{ previous: null, used: 0, ranked: 0n }];
  let reached = null;
  for (const group of [...groups].sort((a, b) => firstPosition(a) - firstPosition(b))) {
    if (group.offers.length === 0) throw new TypeError("A group is allocated among its own offers");
    reached = advance(paths, group, group.offers.map((offer) => priceOffer(group, offer)), bitOf);
    paths = pathsOf(reached);
  }
  const variants = [...reached.values()].map(({ priced, preferred }) => variantOf(priced ?? preferred, fees, manual, buyerPackingKop));

  const fewest = Math.min(...variants.map((variant) => variant.plan.dispatches));
  const primary = cheapestOf(variants.filter((variant) => variant.plan.dispatches === fewest));
  const wider = variants.filter((variant) => variant.goodsKop !== null && variant.plan.dispatches > fewest);
  const { alternative, comparison } = wider.length > 0 ? weigh(primary, cheapestOf(wider)) : nothing();
  return {
    primary: present(primary, backupsOf(primary, variants)),
    alternative: alternative && present(alternative, new Map()),
    comparison,
  };
};

module.exports = { BASIS, NOTE, allocate };
