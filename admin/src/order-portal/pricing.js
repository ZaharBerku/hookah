"use strict";

const { availableItems, buildOrderItems } = require("../api/order/utils/order-pricing");
const { costTerms, costOrderItems } = require("../api/order/utils/order-cost");
const { lineAmountsKop, packingKopOf } = require("../api/order/utils/order-amounts");
const { readProducts, isEligible } = require("../customer-account/eligibility");
const { purchaseOf, costIssue } = require("../customer-account/purchase");
const { withEligibilityAccess } = require("../customer-account/types");
const { readOrderReportConfig } = require("../order-report/settings");
const { kalyanchikDocuments } = require("../order-report/suppliers");
const { calculatePacking, atCost, measuredExpense } = require("./packing");
const { hash } = require("./types");

function freezePromo(strapi, promo) {
  if (!promo) return null;
  return {
    name: promo.name, documentId: promo.documentId, dateStart: promo.dateStart, dateEnd: promo.dateEnd,
    minAmount: Number(promo.minAmount || 0), discount: promo.usePurchasePrice ? 0 : Number(promo.discount) || 0,
    categories: promo.categories.map(({ documentId, name }) => ({ documentId, name }))
      .sort((a, b) => a.documentId.localeCompare(b.documentId)),
    terms: promo.usePurchasePrice ? costTerms(strapi, promo) : null,
  };
}

async function variants(strapi, items, rows, trx) {
  const ids = items.map(({ product }) => product.documentId);
  const reviews = await withEligibilityAccess(() => readProducts(strapi, ids, trx));
  return reviews.map(({ product, productDocumentId, eligibility }) => {
    const identity = product ?? rows.filter((row) => row.publishedAt && row.documentId === productDocumentId)
      .map((row) => [row.locale, row.name, row.compositeId, row.odId, row.category?.documentId]).sort();
    return { product, productDocumentId, eligibility, variantKey: hash(JSON.stringify(identity)) };
  });
}

async function restorationProblems(strapi, { trx, row, orders }, sale, requested, options) {
  const { productProblems, products, rows } = await availableItems(strapi, requested, row, orders, sale, options);
  if (productProblems) return productProblems;
  const current = await variants(strapi, products, rows, trx);
  return current.flatMap(({ productDocumentId, variantKey }, i) => {
    const { lineId, compositeId } = requested[i];
    const original = sale.privateTerms.lines[lineId - 1];
    return original?.lineId === lineId && original.compositeId === compositeId &&
      original.productDocumentId === productDocumentId && original.variantKey === variantKey
      ? [] : [{ compositeId, code: "changed" }];
  });
}

async function inputs(strapi, { trx, lock }, items, rows, rule, promo) {
  const reviews = await variants(strapi, items, rows, lock ? trx : undefined);
  const db = trx ?? strapi.db.connection;
  const supplied = (rule?.mode === "at_cost" || promo?.terms) &&
    await kalyanchikDocuments(strapi, db, items.map(({ product }) => product.documentId));
  const codes = promo?.terms && await costOrderItems(strapi, db, items, rows, buildOrderItems(items), promo.terms, supplied);
  const rate = supplied && readOrderReportConfig(strapi).packingFee * 100;
  return items.map(({ product }, i) => ({
    ...(supplied && { storePackingKop: supplied.has(product.documentId) ? rate : 0 }),
    ...purchaseOf(product, rows), eligible: isEligible(reviews[i].product, rule, reviews[i].eligibility),
    variantKey: reviews[i].variantKey, eligibilityVersion: reviews[i].eligibility?.version ?? null,
    code: codes?.[i] ?? null,
  }));
}

const priceOf = (line) => lineAmountsKop(line).totalKop;

function selectLine(regular, discounted, rule, state) {
  const { purchaseKop, code, eligible } = state;
  if (code?.promoPricing.status === "cost") return { line: code, source: "code" };
  const standard = discounted ?? regular;
  const fallback = {
    line: standard, source: discounted ? "promo" : regular.discount ? "product" : "base",
    notice: code?.promoPricing.status === "fallback" ? "ordinary" : null,
  };
  if (!rule || !eligible) return fallback;
  if (rule.mode === "at_cost") {
    const exception = costIssue(state, standard);
    if (exception) return { ...fallback, notice: "ordinary", exception };
    return { line: { ...standard, price: purchaseKop / 100, discount: 0 }, source: "at_cost", exact: true };
  }
  const best = priceOf(regular) < priceOf(standard)
    ? { ...fallback, line: regular, source: regular.discount ? "product" : "base" } : fallback;
  const personal = { ...regular, discount: rule.percent };
  const limited = purchaseKop && lineAmountsKop(personal).unitKop < purchaseKop;
  const unitKop = limited ? purchaseKop : lineAmountsKop(personal).unitKop;
  if (unitKop * regular.quantity >= priceOf(best.line)) return best;
  return {
    line: limited ? { ...regular, price: unitKop / 100, discount: 0 } : personal,
    exact: Boolean(limited), source: "personal", notice: limited ? "adjusted" : null,
    comparisonUnitKop: lineAmountsKop(best.line).unitKop,
  };
}

function priceLines(items, promo, rule, eligibility, offset = 0) {
  const regular = buildOrderItems(items);
  const costs = promo?.terms;
  const decisions = [];
  const order = regular.map((base, i) => {
    const { product } = items[i];
    const state = eligibility[i];
    const lineId = offset + i + 1;
    const applies = promo && !costs &&
      promo.categories.some(({ name, documentId }) => name === base.category && product.category?.documentId === documentId);
    const discounted = applies ? buildOrderItems([items[i]], { discount: promo.discount, categories: new Set([base.category]) })[0] : null;
    const selected = selectLine(base, discounted, rule, { ...state, code: costs ? state.code : null });
    const exact = Boolean(selected.exact || selected.source === "code");
    const unitKop = Math.round(selected.line.price * 100);
    const agreed = exact ? unitKop : lineAmountsKop(selected.line).unitKop;
    decisions.push({
      lineId, compositeId: base.compositeId, productDocumentId: product.documentId, variantKey: state.variantKey,
      category: { documentId: product.category?.documentId ?? null, name: base.category },
      purchaseKop: state.purchaseKop, eligible: state.eligible, eligibilityVersion: state.eligibilityVersion,
      exception: selected.exception ?? state.exception, source: selected.source,
      notice: selected.notice ?? null, comparisonUnitKop: selected.comparisonUnitKop ?? null,
      originalPrice: base.price, productDiscount: base.discount,
      ...(state.storePackingKop !== undefined && { storePackingKop: state.storePackingKop }),
      ...(rule?.mode === "at_cost" && {
        ordinary: { price: base.price, discount: (discounted ?? base).discount, source: discounted ? "promo" : base.discount ? "product" : "base" },
      }),
    });
    return {
      ...selected.line, lineId, salePricing: { exact, unitKop: agreed, baseKop: Math.round(base.price * 100) },
      ...(costs && { promoPricing: state.code.promoPricing }),
    };
  });
  if (promo) {
    const plain = priceLines(items, null, rule, eligibility, offset);
    for (const [i, decision] of decisions.entries()) {
      const money = ({ price, discount, salePricing, promoPricing }) =>
        ({ price, discount, salePricing, ...(promoPricing && { promoPricing }) });
      decision.withCode = money(order[i]);
      decision.withoutCode = { ...money(plain.order[i]), source: plain.decisions[i].source,
        notice: plain.decisions[i].notice, comparisonUnitKop: plain.decisions[i].comparisonUnitKop };
    }
  }
  return { order, decisions };
}

function summarize(order, decisions) {
  let goodsKop = 0, savingsKop = 0, personalSavingsKop = 0;
  const lines = order.map((item) => {
    const { lineId, compositeId, quantity } = item;
    const decision = decisions.find((entry) => entry.lineId === lineId);
    const { unitKop, totalKop: lineKop, grossKop } = lineAmountsKop(item);
    goodsKop += lineKop;
    savingsKop += grossKop - lineKop;
    if (decision.comparisonUnitKop != null) {
      const comparison = Math.floor((decision.comparisonUnitKop / 100) * quantity) * 100;
      personalSavingsKop += Math.max(0, comparison - lineKop);
    }
    return { lineId, compositeId, quantity, unitKop, lineKop, benefitLabel: decision.source, notice: decision.notice };
  });
  if (lines.some(atCost)) {
    const eligible = new Set(lines.filter(atCost).map(({ lineId }) => lineId));
    const estimate = decisions.find((line) => eligible.has(line.lineId) && line.storePackingKop)?.storePackingKop;
    return { lines, goodsKop, savingsKop, personalSavingsKop, ...calculatePacking(lines, undefined, estimate) };
  }
  const packingKop = packingKopOf(order);
  return {
    lines, goodsKop, savingsKop, personalSavingsKop,
    packingState: packingKop ? "fixed" : "none",
    packingKop, totalKop: goodsKop + packingKop,
  };
}

function selection(items, promo, rule, eligibility, requested) {
  const conflict = promo?.terms && rule?.mode === "at_cost";
  const choices = [...(rule ? ["personal"] : []), ...(promo?.terms ? ["code"] : []), "ordinary"];
  const choice = choices.includes(requested) ? requested : choices[0];
  const options = choices.map((kind) => {
    const appliedRule = kind === "personal" ? rule : null;
    const appliedPromo = promo?.terms && (kind === "ordinary" || (conflict && appliedRule)) ? null : promo;
    const { order, decisions } = priceLines(items, appliedPromo, appliedRule, eligibility);
    const value = { choice: kind, canSubmit: true, ...(conflict && appliedRule && { excludesCostCode: true }), ...summarize(order, decisions) };
    return { value, order, decisions, appliedPromo, appliedRule };
  });
  const { value, order, decisions, appliedPromo, appliedRule } = options.find((entry) => entry.value.choice === choice);
  const regular = priceLines(items, null, appliedRule, eligibility);
  const quote = {
    pricingVersion: 1, ...value, regularKop: summarize(regular.order, regular.decisions).totalKop,
    alternatives: options.filter((entry) => entry.value !== value).map((entry) => entry.value),
  };
  return { quote, order, privateTerms: { rule: appliedRule, promo: appliedPromo, lines: decisions } };
}

function ruleTerms(rule) {
  if (!rule) return null;
  const { version, ...terms } = rule;
  return terms;
}

function agreement({ quote, order, privateTerms }, frozenLines = 0) {
  return {
    quote,
    order: order.map((line) => {
      if (line.lineId <= frozenLines) return line;
      const { id, ...item } = line;
      return item;
    }),
    privateTerms: {
      ...privateTerms,
      rule: frozenLines ? privateTerms.rule : ruleTerms(privateTerms.rule),
      lines: privateTerms.lines.map((line) => {
        if (line.lineId <= frozenLines) return line;
        const { purchaseKop, eligibilityVersion, exception, ...terms } = line;
        return terms;
      }),
    },
  };
}

async function addedPricing(strapi, trx, products, rows, sale) {
  const { rule, promo, lines } = sale.privateTerms;
  const eligibility = await inputs(strapi, { trx, lock: true }, products, rows, rule, promo);
  const { order, decisions } = priceLines(products, promo, rule, eligibility, lines.length);
  return { items: order, decisions };
}

function revisedPricing(sale, nextLines, additions, reason) {
  const { quote, privateTerms: { parcels, declinedOrdinary, ...privateTerms } } = sale;
  const lines = privateTerms.lines.concat(additions);
  const applicable = nextLines.reduce((total, line) => {
    const terms = lines[line.lineId - 1];
    return total + Math.floor(terms.originalPrice * line.quantity);
  }, 0);
  const minimumLost = Boolean(privateTerms.promo && applicable < privateTerms.promo.minAmount &&
    (privateTerms.minimumLost || reason === "client_refused"));
  const order = nextLines.map(({ packingPending, ...line }) => {
    if (line.salePricing?.packingKop !== undefined) {
      const { packingKop, ...salePricing } = line.salePricing;
      line = { ...line, salePricing };
    }
    if (!privateTerms.promo) return line;
    const terms = lines[line.lineId - 1];
    const { price, discount, salePricing, promoPricing } = minimumLost ? terms.withoutCode : terms.withCode;
    const current = { ...line, price, discount, salePricing };
    if (promoPricing) current.promoPricing = promoPricing;
    else delete current.promoPricing;
    return current;
  });
  const prices = minimumLost ? lines.map((line) => ({ ...line, ...line.withoutCode })) : lines;
  const value = summarize(order, prices);
  const removedLastCostLine = quote.lines.some(atCost) && !value.lines.some(atCost);
  if (["estimated", "unknown"].includes(value.packingState)) {
    order[0].packingPending = true;
    if (parcels) privateTerms.previousPackingCostKop = measuredExpense(sale.privateTerms);
  } else delete privateTerms.previousPackingCostKop;
  return {
    order, quote: { pricingVersion: 1, choice: quote.choice, minimumLost, ...value,
      ...((parcels || quote.requiresCheck || removedLastCostLine) && { requiresCheck: true }) },
    privateTerms: { ...privateTerms, lines, minimumLost },
  };
}

function ordinaryPricing({ quote, order, privateTerms }) {
  const lines = privateTerms.lines.map((line) => {
    const price = ({ price, discount, source }) => {
      const { unitKop } = lineAmountsKop({ price, discount, quantity: 1 });
      return { price, discount, source, notice: null, comparisonUnitKop: null,
        salePricing: { exact: false, unitKop, baseKop: Math.round(price * 100) } };
    };
    const regular = price({ price: line.originalPrice, discount: line.productDiscount, source: line.productDiscount ? "product" : "base" });
    const standard = price(line.ordinary);
    return { ...line, source: standard.source, notice: null, withCode: standard, withoutCode: regular };
  });
  const prices = lines.map((line) => quote.minimumLost ? line.withoutCode : line.withCode);
  const items = order.map((line) => {
    const { price, discount, salePricing } = prices[line.lineId - 1];
    return { ...line, price, discount, salePricing };
  });
  const decisions = lines.map((line, i) => ({ ...line, ...prices[i] }));
  return {
    order: items, privateTerms: { ...privateTerms, rule: null, lines },
    quote: { pricingVersion: 1, choice: "ordinary", minimumLost: !!quote.minimumLost, requiresCheck: true, ...summarize(items, decisions) },
  };
}

module.exports = { inputs, restorationProblems, freezePromo, priceLines, summarize, selection, ruleTerms, agreement, addedPricing, revisedPricing, ordinaryPricing };
