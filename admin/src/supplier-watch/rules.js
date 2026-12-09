"use strict";

const MAX_BRAND_WORDS = 4;

const words = (text) =>
  String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const brandKey = (text) => words(text).join("");

const HYPHENS = /[-\u2010-\u2015\u2212]/gu;

// Hyphenated words are read twice: joined ("Ya-Hya" as "yahya") and split ("Amy-Deluxe" as "amy deluxe").
const textTokenings = (text) => {
  const raw = String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}\-\u2010-\u2015\u2212]+/u);
  const joined = raw.map((token) => token.replace(HYPHENS, "")).filter(Boolean);
  const split = raw.flatMap((token) => token.split(HYPHENS)).filter(Boolean);
  return [joined, split];
};

const isUpper = (char) => char !== char.toLowerCase() && char === char.toUpperCase();
const isLower = (char) => char !== char.toUpperCase() && char === char.toLowerCase();

const brandBoundaries = (brand) => {
  const boundaries = new Set();
  let offset = 0;
  for (const word of String(brand ?? "").normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    for (let index = 1; index < word.length; index += 1) {
      const [previous, current, following] = [word[index - 1], word[index], word[index + 1]];
      const camel = (isLower(previous) && isUpper(current)) || (isUpper(previous) && isUpper(current) && following && isLower(following));
      if (camel) boundaries.add(offset + index);
    }
    if (offset > 0) boundaries.add(offset);
    offset += word.length;
  }
  return boundaries;
};

const toList = (value) => {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;\n]/) : [];
  return raw
    .map((entry) => (typeof entry === "string" ? entry : entry?.name))
    .filter((entry) => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim());
};

const tokensContain = (tokens, target, allowed) => {
  for (let start = 0; start < tokens.length; start += 1) {
    let joined = "";
    for (let end = start; end < Math.min(tokens.length, start + MAX_BRAND_WORDS); end += 1) {
      if (end > start && !allowed.has(joined.length)) break;
      joined += tokens[end];
      if (joined === target) return true;
      if (joined.length >= target.length) break;
    }
  }
  return false;
};

// Words of the text may join into the brand only where the brand itself has a word boundary,
// so "Hi Tech" matches "Hi-tech" but "A my" does not match "Amy".
const containsBrand = (text, brand) => {
  const target = brandKey(brand);
  if (!target) return false;
  const allowed = brandBoundaries(brand);
  return textTokenings(text).some((tokens) => tokensContain(tokens, target, allowed));
};

const findBrand = (texts, brands) => {
  for (const brand of toList(brands)) {
    if (texts.some((text) => containsBrand(text, brand))) return brand;
  }
  return null;
};

const urlParts = (raw) => {
  try {
    const url = new URL(String(raw).trim());
    const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/?$/, "/");
    return { host: url.hostname.toLowerCase().replace(/^www\./, ""), path: decodeURI(path).toLowerCase() };
  } catch {
    return null;
  }
};

const findBannedCategory = (url, bannedCategoryUrls) => {
  const target = urlParts(url);
  if (!target) return null;
  for (const banned of toList(bannedCategoryUrls)) {
    const prefix = urlParts(banned);
    if (prefix && prefix.host === target.host && target.path.startsWith(prefix.path)) return banned;
  }
  return null;
};

const ineligibilityReasons = (item, { watch = {}, settings = {} } = {}) => {
  const reasons = [];
  const texts = [item.brand, item.name].filter(Boolean);

  const banned = findBrand(texts, settings.bannedBrands);
  if (banned) reasons.push({ code: "banned-brand", value: banned });

  const stockOnly = findBrand(texts, settings.inStockOnlyBrands);
  if (stockOnly && item.inStock !== true) reasons.push({ code: "brand-in-stock-only", value: stockOnly });

  const category = findBannedCategory(watch.listingUrl, settings.bannedCategoryUrls);
  if (category) reasons.push({ code: "banned-category", value: category });

  const include = toList(watch.includeBrands);
  if (include.length > 0 && !findBrand(item.brand ? [item.brand] : texts, include)) {
    reasons.push({ code: "brand-not-included", value: item.brand ?? null });
  }

  const excluded = findBrand(texts, watch.excludeBrands);
  if (excluded) reasons.push({ code: "brand-excluded", value: excluded });

  if (watch.requireInStock && item.inStock !== true) reasons.push({ code: "out-of-stock", value: null });

  if (watch.trackNew === false) reasons.push({ code: "not-tracking-new", value: null });

  return reasons;
};

const isEligible = (item, context) => ineligibilityReasons(item, context).length === 0;

module.exports = {
  brandKey,
  containsBrand,
  findBannedCategory,
  findBrand,
  ineligibilityReasons,
  isEligible,
  toList,
};
