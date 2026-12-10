"use strict";

const { ParseError, attribute, hasClass, openingTags, parsePrice, stripNonContent, textOf } = require("../html");
const { fieldValue, productImages, sectionBetween, variantOptions } = require("./kalyanchik-page");

const NAME = "kalyanchik-retail";
const HOST = "kalyanchik.ua";
const HOSTS = new Set([HOST, `www.${HOST}`]);
const BASE_URL = `https://${HOST}/`;
const UKRAINIAN_PATH = /^\/uk(?:\/|$)/i;
const PAGE_LANGUAGE = /^uk(?:-|$)/i;
const CURRENCY = "UAH";
const MODEL_LABEL = "Модель:";
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_PRICE_SPREAD = 2;
const PRODUCT_TYPE = /^https?:\/\/schema\.org\/Product$/i;
const PRICE_WITH_CURRENCY = /(\d[\d\s]*(?:[.,]\d+)?)\s*(?:грн|₴)/gi;
const OLD_PRICE_CLASS = /(?:^|[-_])(?:old|was|regular)(?:[-_]|$)/i;
const STRUCK_TAGS = /<(s|del|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi;
const CHALLENGE_MARKERS = [
  /<title>\s*Just a moment/i,
  /<title>[^<]*Attention Required[^<]*Cloudflare/i,
  /window\._cf_chl_opt/,
  /\bid\s*=\s*["']challenge-(?:form|error-text|running|stage)["']/i,
  /\bcf-browser-verification\b/i,
];

const withoutCredentials = (raw) => String(raw).replace(/\/\/[^/?#\s]*@/, "//");

// The Russian version has no language prefix and the same slugs, so every URL is read in Ukrainian.
const normalizeUrl = (raw, base = BASE_URL) => {
  let url;
  try {
    url = new URL(String(raw).trim(), base);
  } catch {
    throw new ParseError(`invalid URL "${withoutCredentials(raw)}"`);
  }
  if (url.username || url.password) throw new ParseError("URLs with credentials are not accepted");
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) throw new ParseError(`not a ${HOST} URL: ${withoutCredentials(raw)}`);
  url.hostname = HOST;
  url.hash = "";
  url.port = "";
  url.pathname = url.pathname.replace(/\/{2,}/g, "/");
  if (!UKRAINIAN_PATH.test(url.pathname)) url.pathname = `/uk${url.pathname}`;
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href;
};

const isChallengePage = (html) => CHALLENGE_MARKERS.some((marker) => marker.test(html));

const assertUkrainian = (page, pageUrl) => {
  const tag = openingTags(page, "html")[0]?.[0];
  const lang = tag ? attribute(tag, "lang") : null;
  if (lang && !PAGE_LANGUAGE.test(lang)) {
    throw new ParseError(`the Russian version of ${HOST} is not supported (page language "${lang}"), use the /uk/ URL`, pageUrl);
  }
};

// The page's own Product scope ends where the next Product starts (related products are nested in it).
const isProductScope = (tag) => /\sitemscope(?=[\s=/>])/i.test(tag) && PRODUCT_TYPE.test(attribute(tag, "itemtype") ?? "");

const mainProductScope = (page) => {
  const scopes = [...page.matchAll(/<[a-z]+\b[^>]*>/gi)].filter(([tag]) => isProductScope(tag));
  const main = scopes.find(([tag]) => attribute(tag, "itemprop") === null);
  if (!main) return null;
  const next = scopes.find((scope) => scope.index > main.index);
  return page.slice(main.index, next ? next.index : undefined);
};

const itemprop = (scope, name) => {
  for (const [tag] of scope.matchAll(/<(?:meta|link)\b[^>]*>/gi)) {
    if (attribute(tag, "itemprop") === name) return (attribute(tag, "content") ?? attribute(tag, "href") ?? "").trim() || null;
  }
  return null;
};

const metaProperty = (page, property) => {
  const tag = openingTags(page, "meta").find(([candidate]) => attribute(candidate, "property") === property);
  return tag ? (attribute(tag[0], "content") ?? "").trim() || null : null;
};

const brandOf = (scope, page) => {
  const brandTag = /<[a-z]+\b[^>]*\sitemprop\s*=\s*["']brand["'][^>]*>/i.exec(scope);
  const brand = brandTag ? itemprop(scope.slice(brandTag.index), "name") : null;
  return brand || itemprop(scope, "manufacturer") || metaProperty(page, "product:brand") || null;
};

const pricesIn = (text) => [...text.matchAll(PRICE_WITH_CURRENCY)].map(([, value]) => parsePrice(value)).filter((value) => value !== null);

// A discount shows the old price next to the new one, so the highest price of the block is the regular one.
const visiblePrices = (info) => {
  const block = sectionBetween(info, /<div class="card__price--flex"/, ['class="one-card__color"', 'name="product_id"', 'class="one-card__specif"']);
  if (!block) return [];
  const prices = block.split(/<[^>]*>/).flatMap((segment) => pricesIn(textOf(segment)));
  for (const [, , inner] of block.matchAll(STRUCK_TAGS)) {
    const value = parsePrice(textOf(inner));
    if (value !== null) prices.push(value);
  }
  for (const match of block.matchAll(/<(span|div|p|del|s)\b([^>]*)>([^<]*)</gi)) {
    const classes = (attribute(`<x ${match[2]}>`, "class") ?? "").split(/\s+/);
    if (!classes.some((name) => OLD_PRICE_CLASS.test(name))) continue;
    const value = parsePrice(textOf(match[3]));
    if (value !== null) prices.push(value);
  }
  return prices;
};

const regularPrice = (info, scope, page, pageUrl) => {
  const visible = visiblePrices(info);
  if (visible.length === 0) throw new ParseError("product page without a price", pageUrl);
  const currency = scope ? itemprop(scope, "priceCurrency") : null;
  if (currency && currency !== CURRENCY) throw new ParseError(`unexpected currency "${currency}"`, pageUrl);
  const declared = [scope ? itemprop(scope, "price") : null, metaProperty(page, "product:price:amount"), metaProperty(page, "product:original_price:amount")]
    .map((value) => parsePrice(value))
    .filter((value) => value !== null);
  const price = Math.max(...visible, ...declared);
  if (price > Math.min(...visible) * MAX_PRICE_SPREAD) {
    throw new ParseError(`prices on the page differ more than ${MAX_PRICE_SPREAD} times`, pageUrl);
  }
  return price;
};

const stockOf = (info, pageUrl) => {
  const spans = openingTags(info, "span").map(([tag]) => tag);
  if (spans.some((tag) => hasClass(tag, "one-card__available"))) return true;
  if (spans.some((tag) => hasClass(tag, "one-card__not-available"))) return false;
  throw new ParseError("product page without a stock status", pageUrl);
};

const parseProduct = (html, pageUrl) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty product page", pageUrl);
  const page = stripNonContent(html);
  const info = sectionBetween(page, /<div class="one-card__info"/, ['class="one-card__tabs', "</main>"]);
  if (!info) {
    throw new ParseError(isChallengePage(html) ? "Cloudflare challenge page instead of the product page" : "not a product page", pageUrl);
  }
  assertUkrainian(page, pageUrl);

  const idInput = openingTags(info, "input").find(([tag]) => attribute(tag, "name") === "product_id");
  const externalId = idInput ? attribute(idInput[0], "value") : null;
  if (!externalId || !/^\d+$/.test(externalId)) throw new ParseError("product page without a product id", pageUrl);

  const title = /<h1\b[^>]*class="one-card__title"[^>]*>([\s\S]*?)<\/h1>/.exec(info);
  const name = title ? textOf(title[1]) : "";
  if (!name) throw new ParseError("product page without a name", pageUrl);

  const scope = mainProductScope(page);
  const canonicalTag = openingTags(page, "link").find(([tag]) => attribute(tag, "rel") === "canonical");
  const canonical = canonicalTag ? attribute(canonicalTag[0], "href") : null;
  const url = normalizeUrl(canonical || pageUrl, pageUrl);

  return {
    externalId,
    url,
    name,
    brand: brandOf(scope ?? "", page),
    model: fieldValue(info, MODEL_LABEL) || (scope ? itemprop(scope, "sku") : null) || null,
    price: regularPrice(info, scope, page, pageUrl),
    inStock: stockOf(info, pageUrl),
    options: variantOptions(info),
    images: productImages(page, url),
  };
};

module.exports = {
  name: NAME,
  baseUrl: BASE_URL,
  hasOptions: true,
  productPageWatches: true,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
  normalizeUrl,
  isChallengePage,
  parseProduct,
};
