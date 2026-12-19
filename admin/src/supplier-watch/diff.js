"use strict";

const { DEFAULT_ROUNDING, rulePrice } = require("./price-rules");
const { floorPrice, marginAt, meetsMargin, roundedMargin } = require("./margin");

const RESTOCK_QUANTITY = 10;
const DEFAULT_PRIORITY = 100;
const LAST = Number.MAX_SAFE_INTEGER;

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

const latestDate = (values) => {
  const times = values.filter((value) => value !== null && value !== undefined).map((value) => new Date(value));
  const valid = times.filter((date) => !Number.isNaN(date.getTime()));
  return valid.length === 0 ? null : new Date(Math.max(...valid)).toISOString();
};

// Zeroing is due while any row has stock; a restock only when every row is empty.
const summarizeRows = (rows) => {
  const stocks = rows.map((row) => toNumber(row.numberOf) ?? 0);
  const purchasePrices = rows.map((row) => toNumber(row.purchasePrice));
  const knownCosts = purchasePrices.filter((price) => price !== null && price > 0);
  return {
    prices: rows.map((row) => toNumber(row.price)),
    discount: Math.max(0, ...rows.map((row) => toNumber(row.discount) ?? 0)),
    purchasePrices,
    purchasePrice: knownCosts.length === 0 ? null : Math.max(...knownCosts),
    lowestStock: Math.min(...stocks),
    highestStock: Math.max(...stocks),
    heldUntil: latestDate(rows.map((row) => row.restockHeldUntil)),
  };
};

// Items of a supplier without colour options are whole models, so a colour on their link means nothing.
const optionOf = (link) => (link.supplier?.hasOptions === false ? null : link.option ?? null);

const linkVerdict = (link) => {
  if (!link.fresh) return { state: "stale" };
  const item = link.item;
  if (item.state === "gone") return { state: "out", reason: "supplier-gone" };
  if (item.inStock !== true && item.inStock !== false) return { state: "unknown" };
  if (!item.inStock) return { state: "out", reason: "supplier-out-of-stock" };
  const option = optionOf(link);
  if (!option) return { state: "in", reason: "supplier-in-stock" };
  const available = optionNames(item.options);
  if (available.size === 0) return { state: "unknown", warning: "options-missing" };
  return available.has(optionKey(option)) ? { state: "in", reason: "option-in-stock" } : { state: "out", reason: "option-not-listed" };
};

const priorityOf = (supplier) => toNumber(supplier?.priority) ?? DEFAULT_PRIORITY;

// Lower priority number first, then the older supplier, then the older item.
const rankLinks = (links) =>
  [...links].sort(
    (a, b) =>
      priorityOf(a.supplier) - priorityOf(b.supplier) ||
      (a.supplier?.id ?? LAST) - (b.supplier?.id ?? LAST) ||
      (a.item?.id ?? LAST) - (b.item?.id ?? LAST)
  );

const sourceOf = ({ link, verdict }) => ({
  supplierDocumentId: link.supplier?.documentId ?? null,
  supplierName: link.supplier?.name ?? null,
  supplierItemDocumentId: link.item?.documentId ?? null,
  itemName: link.item?.name ?? null,
  itemUrl: link.item?.url ?? null,
  option: optionOf(link),
  verdict: verdict.state,
  reason: verdict.reason ?? link.staleReason ?? null,
});

const WARNING_MESSAGES = {
  "options-missing": "the supplier item lists no options, so the stock of this option is left unchanged",
  "stock-rows-differ": "some rows of the product are out of stock and some are not, so the stock is left unchanged",
  "broken-link": "a link of the product points to a supplier item or supplier that no longer exists, so the product is never zeroed; delete that link",
  "other-supplier-stale": "a linked item of another supplier has no fresh data, so the product is left unchanged where that item could decide",
  "restock-held": "the product was taken off sale by an order comment, so its stock is not restored until the hold ends",
  "price-missing": "the best-ranked supplier that has the product in stock shows no price, so the price is left unchanged",
  "price-rule-invalid": "the price rule of the product gives no valid price (zero or below, or too large) for the supplier price, so the price is left unchanged",
  "min-margin-fixed": "the fixed price of the product is below the minimum margin over its cost; a fixed price is never raised, so change it by hand",
  "cost-implausible": "the cost is at or above the supplier's retail price, so it is not used as the purchase price or for the minimum margin; check it",
};

const ruleSnapshot = (rule) => ({
  documentId: rule.documentId ?? null,
  target: rule.target ?? null,
  targetDocumentId: rule.targetDocumentId ?? null,
  targetName: rule.targetName ?? null,
  kind: rule.kind,
  markupPercent: rule.markupPercent ?? null,
  markupAmount: rule.markupAmount ?? null,
  fixedPrice: rule.fixedPrice ?? null,
  rounding: rule.rounding ?? DEFAULT_ROUNDING,
  valuesChangedAt: rule.valuesChangedAt ?? null,
});

const hasPrice = (entry) => positivePrice(entry.link.item?.price) !== null;

const costOf = (entry) => (entry ? positivePrice(entry.link.item?.costPrice) : null);

// The in-stock link of the best-ranked supplier sets the price; while nobody has the product, the
// best-ranked fresh link that is not gone and has a price does. An in-stock link without a price keeps it.
const priceSource = (ranked) => {
  const inStock = ranked.find((entry) => entry.verdict.state === "in");
  if (inStock) return hasPrice(inStock) ? { entry: inStock } : { missing: inStock };
  const known = ranked.find((entry) => entry.link.fresh && entry.link.item.state !== "gone" && hasPrice(entry));
  return known ? { entry: known } : {};
};

/**
 * Price and stock changes of one product from all its links. Each link carries `fresh` (its data may be
 * used now) and `own` (it belongs to the supplier being run). Stock: 10 when any fresh link is in stock;
 * 0 only when every link is fresh and out. Price: see `priceSource`, held back while a better-ranked link
 * is stale, then passed through the product's `priceRule`; a fixed price ignores the suppliers. With
 * `minMargin`, a price below that margin over the cost (the winner's costPrice, else our purchasePrice) is
 * raised to the floor; a fixed price only warns. The winner's cost becomes our purchasePrice. A cost at or above
 * the winner's retail price is never used.
 */
const diffProduct = ({ documentId, rows, priceRule = null }, links, { now = new Date(), minMargin = null } = {}) => {
  const product = summarizeRows(rows);
  const ranked = rankLinks(links).map((link) => ({ link, verdict: linkVerdict(link) }));
  const changes = [];
  const warnings = [];
  if (ranked.length === 0) return { changes, warnings };
  const main = ranked.find((entry) => entry.link.own) ?? ranked[0];
  const base = (entry) => ({
    productDocumentId: documentId,
    supplierItemDocumentId: entry.link.item?.documentId ?? null,
    itemName: entry.link.item?.name ?? null,
    itemUrl: entry.link.item?.url ?? null,
    option: optionOf(entry.link),
    linkCount: ranked.length,
  });
  const warn = (entry, code, extra = {}) => warnings.push({ ...base(entry), code, message: WARNING_MESSAGES[code], ...extra });

  for (const entry of ranked) if (entry.verdict.warning) warn(entry, entry.verdict.warning);
  if (ranked.some((entry) => entry.link.staleReason === "link-broken")) warn(main, "broken-link", { option: null });

  let priceHeldBy = [];
  const { entry: winner, missing } = priceSource(ranked);
  const differing = (to) => product.prices.find((price) => price === null || !samePrice(price, to));
  const staleAbove = (entry) => ranked.slice(0, ranked.indexOf(entry)).filter((other) => other.verdict.state === "stale");
  const rule = priceRule ? ruleSnapshot(priceRule) : null;
  const retail = winner ? positivePrice(winner.link.item.price) : null;
  const belowRetail = (value) => value !== null && (retail === null || value < retail);
  const offeredCost = costOf(winner);
  const winnerCost = belowRetail(offeredCost) ? offeredCost : null;
  const cost = winnerCost ?? (belowRetail(product.purchasePrice) ? product.purchasePrice : null);
  const marginFields = (price) => ({ cost, minMarginPercent: minMargin, marginPercent: roundedMargin(marginAt(price, product.discount, cost)) });
  if (rule?.kind === "fixed") {
    const to = rulePrice(rule, null);
    const current = to === null ? undefined : differing(to);
    if (current !== undefined) {
      const supplierPrice = winner ? positivePrice(winner.link.item.price) : null;
      const source = winner ?? main;
      changes.push({ ...base(source), option: null, field: "price", from: current, to, reason: "price-rule", supplierPrice, priceRule: rule, sources: winner ? [sourceOf(winner)] : [] });
    }
    if (to !== null && minMargin !== null && cost !== null && !meetsMargin(to, product.discount, cost, minMargin)) {
      const floor = floorPrice({ cost, discount: product.discount, minMargin });
      warn(winner ?? main, "min-margin-fixed", { option: null, fixedPrice: to, floorPrice: floor, ...marginFields(to) });
    }
  } else {
    if (offeredCost !== null && winnerCost === null) {
      warn(winner, "cost-implausible", { option: null, cost: offeredCost, costSource: "supplier", supplierPrice: retail });
    } else if (winnerCost === null && minMargin !== null && product.purchasePrice !== null && cost === null) {
      warn(winner, "cost-implausible", { option: null, cost: product.purchasePrice, costSource: "purchase-price", supplierPrice: retail });
    }
    if (missing) warn(missing, "price-missing", { option: null, supplierName: missing.link.supplier?.name ?? null });
    if (winner) {
      const supplierPrice = positivePrice(winner.link.item.price);
      const target = rule ? rulePrice(rule, supplierPrice) : supplierPrice;
      if (target === null) warn(winner, "price-rule-invalid", { option: null, supplierPrice, priceRule: rule });
      const raise = target !== null && minMargin !== null && cost !== null && !meetsMargin(target, product.discount, cost, minMargin);
      const floor = raise ? floorPrice({ cost, discount: product.discount, minMargin }) : null;
      const to = floor ?? target;
      const current = to === null ? undefined : differing(to);
      if (current !== undefined) {
        priceHeldBy = staleAbove(winner);
        if (priceHeldBy.length === 0) {
          const sourceChangedAt = winner.link.item.lastChangeAt ?? null;
          const ruled = rule ? { reason: "price-rule", supplierPrice, priceRule: rule, sourceChangedAt } : { reason: "price-changed" };
          const floorSourceChangedAt = latestDate([sourceChangedAt, winner.link.item.costChangedAt]);
          const floored = floor === null ? {} : { reason: "min-margin", supplierPrice, priceRule: rule, sourceChangedAt: floorSourceChangedAt, targetPrice: target, ...marginFields(floor) };
          changes.push({ ...base(winner), option: null, field: "price", from: current, to, ...ruled, ...floored, sources: [sourceOf(winner)] });
        }
      }
    }
  }
  if (winnerCost !== null && staleAbove(winner).length === 0) {
    const from = product.purchasePrices.find((price) => price === null || !samePrice(price, winnerCost));
    if (from !== undefined) {
      changes.push({ ...base(winner), option: null, field: "purchasePrice", from, to: winnerCost, reason: "supplier-cost", sources: [sourceOf(winner)] });
    }
  }

  const hasStock = product.highestStock !== 0 || product.lowestStock !== 0;
  let stockHeldBy = [];
  const inStock = ranked.find((entry) => entry.verdict.state === "in");
  if (inStock) {
    if (product.highestStock <= 0 && product.heldUntil !== null && new Date(product.heldUntil) > now) {
      warn(inStock, "restock-held", { option: null, until: product.heldUntil });
    } else if (product.highestStock <= 0) {
      changes.push({ ...base(inStock), field: "numberOf", from: product.highestStock, to: RESTOCK_QUANTITY, reason: inStock.verdict.reason, sources: [sourceOf(inStock)] });
    } else if (product.lowestStock <= 0) warn(inStock, "stock-rows-differ");
  } else if (ranked.every((entry) => entry.verdict.state === "out")) {
    if (hasStock) {
      const from = product.highestStock !== 0 ? product.highestStock : product.lowestStock;
      const reason = ranked.length === 1 ? main.verdict.reason : "all-suppliers-out";
      changes.push({ ...base(main), field: "numberOf", from, to: 0, reason, sources: ranked.map(sourceOf) });
    }
  } else if (hasStock && ranked.some((entry) => entry.verdict.state === "out")) {
    stockHeldBy = ranked.filter((entry) => entry.verdict.state === "stale");
  }

  const isOther = (entry) => !entry.link.own && entry.link.staleReason !== "link-broken";
  const held = { stock: stockHeldBy.some(isOther), price: priceHeldBy.some(isOther) };
  if (held.stock || held.price) {
    const stale = new Map([...stockHeldBy, ...priceHeldBy].filter(isOther).map((entry) => [entry.link.item.documentId, sourceOf(entry)]));
    warn(main, "other-supplier-stale", { held, staleSources: [...stale.values()] });
  }
  return { changes, warnings };
};

module.exports = { DEFAULT_PRIORITY, RESTOCK_QUANTITY, diffProduct, linkVerdict, optionKey, rankLinks, summarizeRows };
