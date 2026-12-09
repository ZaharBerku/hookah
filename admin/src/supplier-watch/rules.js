"use strict";

const MAX_BRAND_WORDS = 4;

const words = (text) =>
  String(text ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const brandKey = (text) => words(text).join("");

/** Accepts a JSON list or a comma, semicolon or newline separated string, as admins type them. */
const toList = (value) => {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;\n]/) : [];
  return raw
    .map((entry) => (typeof entry === "string" ? entry : entry?.name))
    .filter((entry) => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim());
};

/** True when `brand` appears in `text` as whole words, ignoring case, spaces and punctuation. */
const containsBrand = (text, brand) => {
  const target = brandKey(brand);
  if (!target) return false;
  const tokens = words(text);
  for (let start = 0; start < tokens.length; start += 1) {
    let joined = "";
    for (let end = start; end < Math.min(tokens.length, start + MAX_BRAND_WORDS); end += 1) {
      joined += tokens[end];
      if (joined === target) return true;
      if (joined.length >= target.length) break;
    }
  }
  return false;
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

/** The banned category URL that contains `url` (same host, path prefix), or null. */
const findBannedCategory = (url, bannedCategoryUrls) => {
  const target = urlParts(url);
  if (!target) return null;
  for (const banned of toList(bannedCategoryUrls)) {
    const prefix = urlParts(banned);
    if (prefix && prefix.host === target.host && target.path.startsWith(prefix.path)) return banned;
  }
  return null;
};

/**
 * Why an item may not be offered as a new product: an empty list means it is eligible.
 * `item` needs `name`, `brand`, `inStock`; `watch` and `settings` are the stored records.
 */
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
