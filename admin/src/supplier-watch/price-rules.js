"use strict";

const TARGETS = ["product", "brand", "type"];
const KINDS = ["markup", "fixed"];
const ROUNDINGS = ["none", "whole", "up5", "up10"];
const DEFAULT_ROUNDING = "whole";
const MIN_PERCENT = -100;
const MAX_PERCENT = 1000;
const MAX_AMOUNT = 1_000_000;
// The largest value of the product's decimal(10,2) price column.
const MAX_PRICE = 99_999_999.99;

class PriceRuleRefusal extends Error {}

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

// Rounds half away from zero on the decimal digits, as Postgres stores a decimal(10,2).
const cents = (value) => {
  const digits = String(Math.abs(value));
  if (digits.includes("e")) return Math.round(value * 100) / 100;
  return Math.sign(value) * (Math.round(Number(`${digits}e2`)) / 100);
};

const STEPS = { up5: 5, up10: 10 };

const rounded = (value, rounding) => {
  const exact = cents(value);
  if (rounding === "none") return exact;
  const step = STEPS[rounding];
  return step ? Math.ceil(exact / step - 1e-9) * step : Math.round(exact);
};

// null when the rule gives no price: no supplier price for a markup, or not a valid product price.
const rulePrice = (rule, supplierPrice) => {
  if (rule.kind === "fixed") {
    const price = toNumber(rule.fixedPrice);
    return price !== null && price > 0 && price <= MAX_PRICE ? cents(price) : null;
  }
  const base = toNumber(supplierPrice);
  if (base === null || base <= 0) return null;
  const percent = toNumber(rule.markupPercent) ?? 0;
  const amount = toNumber(rule.markupAmount) ?? 0;
  const price = rounded(base * (1 + percent / 100) + amount, rule.rounding ?? DEFAULT_ROUNDING);
  return price > 0 && price <= MAX_PRICE ? price : null;
};

const ruleKey = (target, documentId) => `${target}:${documentId}`;

const winningRule = (rules, { product, brand, type }) => {
  for (const [target, documentId] of [["product", product], ["brand", brand], ["type", type]]) {
    const rule = documentId ? rules.get(ruleKey(target, documentId)) : undefined;
    if (rule) return rule;
  }
  return null;
};

const numberField = (input, field, refuse) => {
  const value = input[field];
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (typeof value === "boolean" || !Number.isFinite(number)) refuse(`${field} must be a number`);
  return number;
};

/** The stored fields of a rule from what a person sent; `refuse` is called with the reason it is refused. */
const cleanRule = (input, refuse) => {
  if (!input || typeof input !== "object") refuse("A price rule needs kind and its values");
  const kind = input.kind;
  if (!KINDS.includes(kind)) refuse('kind must be "markup" or "fixed"');
  const rounding = input.rounding === undefined || input.rounding === null || input.rounding === "" ? DEFAULT_ROUNDING : input.rounding;
  if (!ROUNDINGS.includes(rounding)) refuse(`rounding must be one of ${ROUNDINGS.join(", ")}`);
  if (kind === "fixed") {
    const fixedPrice = numberField(input, "fixedPrice", refuse);
    if (fixedPrice === null || fixedPrice <= 0 || fixedPrice > MAX_AMOUNT) refuse(`fixedPrice must be a positive number of hryvnias up to ${MAX_AMOUNT}`);
    return { kind, markupPercent: null, markupAmount: null, fixedPrice: cents(fixedPrice), rounding };
  }
  const percent = numberField(input, "markupPercent", refuse);
  const amount = numberField(input, "markupAmount", refuse);
  const markupPercent = percent === null ? null : cents(percent);
  const markupAmount = amount === null ? null : cents(amount);
  if (markupPercent === null && markupAmount === null) refuse("A markup needs markupPercent, markupAmount or both");
  if (markupPercent !== null && (markupPercent <= MIN_PERCENT || markupPercent > MAX_PERCENT)) {
    refuse(`markupPercent must be a number above ${MIN_PERCENT} and at most ${MAX_PERCENT}`);
  }
  if (markupAmount !== null && Math.abs(markupAmount) > MAX_AMOUNT) refuse(`markupAmount must be between -${MAX_AMOUNT} and ${MAX_AMOUNT}`);
  return { kind, markupPercent, markupAmount, fixedPrice: null, rounding };
};

module.exports = { DEFAULT_ROUNDING, KINDS, MAX_PRICE, PriceRuleRefusal, ROUNDINGS, TARGETS, cents, cleanRule, rulePrice, ruleKey, toNumber, winningRule };
