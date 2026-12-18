"use strict";

const { MAX_PRICE } = require("./price-rules");

const MAX_FLOOR_STEPS = 1000;
const TOLERANCE = 1e-9;

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** null for off: the setting must be a number above 0 and below 100. */
const minMarginOf = (settings) => {
  const value = toNumber(settings?.minMarginPercent);
  return value !== null && value > 0 && value < 100 ? value : null;
};

// The same sold price as the order report's marginPercent.
const soldPrice = (price, discount) => {
  const listed = Number(price) || 0;
  const cut = Number(discount) || 0;
  return cut ? Math.floor(listed - listed * (cut / 100)) : listed;
};

const marginAt = (price, discount, cost) => {
  const sold = soldPrice(price, discount);
  return sold > 0 ? ((sold - cost) / sold) * 100 : null;
};

const meetsMargin = (price, discount, cost, minMargin) => {
  const margin = marginAt(price, discount, cost);
  return margin !== null && margin >= minMargin - TOLERANCE;
};

/**
 * The smallest list price whose sold price (after our discount) has at least `minMargin` percent margin over
 * `cost`, rounded up to 10 UAH, or to 5 UAH while the sold price it needs is below 100. null when none exists.
 */
const floorPrice = ({ cost, discount, minMargin }) => {
  const cut = Number(discount) || 0;
  if (cost === null || cost <= 0 || minMargin === null || cut >= 100) return null;
  const neededSold = cost / (1 - minMargin / 100);
  const step = neededSold < 100 ? 5 : 10;
  const start = cut ? Math.ceil(neededSold - TOLERANCE) / (1 - cut / 100) : neededSold;
  let price = Math.ceil(start / step - TOLERANCE) * step;
  for (let index = 0; index < MAX_FLOOR_STEPS && !meetsMargin(price, cut, cost, minMargin); index += 1) price += step;
  return price <= MAX_PRICE && meetsMargin(price, cut, cost, minMargin) ? price : null;
};

const roundedMargin = (margin) => (margin === null ? null : Math.round(margin * 10) / 10);

module.exports = { floorPrice, marginAt, meetsMargin, minMarginOf, roundedMargin, soldPrice };
