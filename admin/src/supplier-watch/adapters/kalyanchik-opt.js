"use strict";

const {
  ParseError,
  attribute,
  hasClass,
  openingTags,
  parsePrice,
  stripNonContent,
  textOf,
} = require("../html");

const NAME = "kalyanchik-opt";
const HOST = "opt.kalyanchik.ua";
const BASE_URL = `https://${HOST}/`;
const STOCK_LABELS = { Купить: true, Продано: false };
const VARIANT_LABEL = "Вид";
const MANUFACTURER_LABEL = "Производитель";
const BRAND_MENU_LABEL = "По брендам";
const PRICE_LABEL = "Цена РРЦ:";
const MODEL_LABEL = "Модель:";
const TITLE_SUFFIX = /\s+оптом(?:\s*-\s*\S*)?$/i;
const GENERIC_BRAND_SUFFIX = /\s(hookah|bowls)$/;
const MIN_ALIAS_LENGTH = 4;
const UKRAINIAN_PATH = /^\/uk(?:\/|$)/i;

const withoutCredentials = (raw) => String(raw).replace(/\/\/[^/?#\s]*@/, "//");

const normalizeUrl = (raw, base = BASE_URL) => {
  let url;
  try {
    url = new URL(String(raw).trim(), base);
  } catch {
    throw new ParseError(`invalid URL "${withoutCredentials(raw)}"`);
  }
  if (url.username || url.password) throw new ParseError("URLs with credentials are not accepted");
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:" || url.hostname !== HOST) throw new ParseError(`not a ${HOST} URL: ${withoutCredentials(raw)}`);
  if (UKRAINIAN_PATH.test(url.pathname)) {
    throw new ParseError(`the Ukrainian version of ${HOST} is not supported, use the URL without /uk/: ${url.origin}${url.pathname}`);
  }
  url.hash = "";
  url.port = "";
  url.pathname = url.pathname.replace(/\/{2,}/g, "/");
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key)) url.searchParams.delete(key);
  }
  if (["", "1"].includes(url.searchParams.get("page"))) url.searchParams.delete("page");
  url.searchParams.sort();
  return url.href;
};

const externalIdFromUrl = (raw) => {
  const match = /^\/(\d+)_[^/]*\/?$/.exec(new URL(raw, BASE_URL).pathname);
  return match ? match[1] : null;
};

const normalizeBrandText = (value) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const detectBrand = (productName, brands = []) => {
  const name = ` ${normalizeBrandText(productName ?? "")} `;
  let best = null;
  for (const brand of brands) {
    const label = (typeof brand === "string" ? brand : brand?.name ?? "").trim();
    const full = normalizeBrandText(label);
    if (!full) continue;
    const alias = full.replace(GENERIC_BRAND_SUFFIX, "");
    const candidates = [{ text: full, rank: 1 }];
    if (alias !== full && alias.length >= MIN_ALIAS_LENGTH) candidates.push({ text: alias, rank: 0 });
    for (const { text, rank } of candidates) {
      if (!name.includes(` ${text} `)) continue;
      const better = !best || rank > best.rank || (rank === best.rank && text.length > best.length);
      if (better) best = { name: label, rank, length: text.length };
    }
  }
  return best?.name ?? null;
};

const blockAfterLabel = (page, labelPattern, startPattern, endTag) => {
  const label = labelPattern.exec(page);
  if (!label) return null;
  const rest = page.slice(label.index);
  const start = startPattern.exec(rest);
  if (!start) return null;
  const end = rest.indexOf(endTag, start.index);
  return rest.slice(start.index, end === -1 ? undefined : end);
};

const manufacturerBrands = (page) => {
  const block = blockAfterLabel(page, new RegExp(`class="filter-name[^"]*">\\s*${MANUFACTURER_LABEL}(?=[\\s<])`), /<ul\b/, "</ul>");
  if (!block) return [];
  const brands = [];
  for (const [, item] of block.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)) {
    const input = openingTags(item, "input")[0]?.[0];
    const label = /<label\b[^>]*>([\s\S]*?)<\/label>/.exec(item);
    const name = label ? textOf(label[1]) : "";
    if (!name) continue;
    const href = input ? attribute(input, "value") : null;
    let url = null;
    try {
      url = href ? normalizeUrl(href) : null;
    } catch {
      url = null;
    }
    brands.push({ name, url });
  }
  return brands;
};

const menuBrands = (page) => {
  const block = blockAfterLabel(page, new RegExp(`>\\s*${BRAND_MENU_LABEL}\\s*<`), /<div class="dropmenu-3">/, "</ul>");
  if (!block) return [];
  return [...block.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map(([, name]) => ({ name: textOf(name), url: null }));
};

const sectionBetween = (page, startPattern, endMarkers) => {
  const start = startPattern.exec(page);
  if (!start) return null;
  const ends = endMarkers.map((marker) => page.indexOf(marker, start.index)).filter((index) => index !== -1);
  return page.slice(start.index, ends.length ? Math.min(...ends) : undefined);
};

const productLink = (card) =>
  openingTags(card, "a")
    .map(([tag]) => attribute(tag, "href"))
    .find((href) => href && !/^javascript:/i.test(href));

const stockFromCard = (card, url) => {
  const button = openingTags(card, "a").find(([tag]) => hasClass(tag, "btn-buy"));
  if (!button) throw new ParseError(`product card without a buy button`, url);
  const rest = card.slice(button.index + button[0].length);
  const label = textOf(rest.slice(0, rest.search(/<\/a>|$/)));
  if (!Object.hasOwn(STOCK_LABELS, label)) throw new ParseError(`unknown stock label "${label}"`, url);
  return STOCK_LABELS[label];
};

const parseCard = (card, pageUrl) => {
  const href = productLink(card);
  if (!href) throw new ParseError("product card without a link", pageUrl);
  const url = normalizeUrl(href, pageUrl);
  const nameMatch = /<span\b[^>]*class="prod-name"[^>]*>([\s\S]*?)<\/span>/.exec(card);
  const name = nameMatch ? textOf(nameMatch[1]) : "";
  if (!name) throw new ParseError("product card without a name", url);
  const priceMatch = /class="prod-price__opt"[^>]*>([\s\S]*?)<\//.exec(card);
  return {
    externalId: externalIdFromUrl(url),
    url,
    name,
    price: priceMatch ? parsePrice(textOf(priceMatch[1])) : null,
    inStock: stockFromCard(card, url),
  };
};

const parseListing = (html, pageUrl) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty listing page", pageUrl);
  const page = stripNonContent(html);
  if (!/class="catalog-block__right\b/.test(page)) throw new ParseError("not a listing page", pageUrl);
  const current = normalizeUrl(pageUrl);
  const region = sectionBetween(page, /<div\b[^>]*id="catalog-list"/, ['id="pagination"', 'class="pagination--wrap"', "</main>"]) ?? "";
  const starts = openingTags(region, "div").filter(([tag]) => hasClass(tag, "productions-slider__card"));
  if (starts.length === 0) throw new ParseError("listing page has no product cards", pageUrl);
  const items = starts.map((start, index) =>
    parseCard(region.slice(start.index, starts[index + 1]?.index ?? region.length), current)
  );
  const next = openingTags(page, "a").find(([tag]) => hasClass(tag, "next-pagination"));
  const nextHref = next ? attribute(next[0], "href") : null;
  const nextUrl = nextHref ? normalizeUrl(nextHref, current) : null;
  return { items, nextUrl: nextUrl === current ? null : nextUrl, brands: manufacturerBrands(page) };
};

const fieldValue = (info, label) => {
  const match = new RegExp(`${label}\\s*<\\/span>\\s*<span[^>]*>([\\s\\S]*?)<\\/span>`).exec(info);
  return match ? textOf(match[1]) : null;
};

const variantOptions = (info) => {
  const options = [];
  for (const block of info.split(/(?=<div class="one-card__color")/).slice(1)) {
    const label = /<span[^>]*>([\s\S]*?)<\/span>/.exec(block);
    if (!label || textOf(label[1]) !== VARIANT_LABEL) continue;
    const list = block.slice(0, block.indexOf("</ul>") === -1 ? undefined : block.indexOf("</ul>"));
    for (const [, item] of list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)) {
      const swatch = openingTags(item, "a")[0];
      const input = openingTags(item, "input").find(([tag]) => attribute(tag, "type") === "radio");
      const name = swatch ? (attribute(swatch[0], "title") ?? "").trim() : "";
      if (!name) throw new ParseError("variant without a name");
      options.push({ name, id: input ? attribute(input[0], "value") : null });
    }
  }
  return options;
};

const productImages = (page, baseUrl) => {
  const images = [];
  for (const [, inner] of page.matchAll(/<div class="big-image">\s*(<a\b[^>]*>)/g)) {
    const href = attribute(inner, "href");
    if (!href) continue;
    const absolute = new URL(href, baseUrl).href;
    if (!images.includes(absolute)) images.push(absolute);
  }
  return images;
};

const parseProduct = (html, pageUrl, { brands } = {}) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty product page", pageUrl);
  const page = stripNonContent(html);
  const info = sectionBetween(page, /<div class="one-card__info"/, ['class="one-card__tabs', "</main>"]);
  if (!info) throw new ParseError("not a product page", pageUrl);

  const idInput = openingTags(info, "input").find(([tag]) => attribute(tag, "name") === "product_id");
  const externalId = idInput ? attribute(idInput[0], "value") : null;
  if (!externalId || !/^\d+$/.test(externalId)) throw new ParseError("product page without a product id", pageUrl);

  const title = /<h1\b[^>]*class="one-card__title"[^>]*>([\s\S]*?)<\/h1>/.exec(info);
  const name = title ? textOf(title[1]).replace(TITLE_SUFFIX, "") : "";
  if (!name) throw new ParseError("product page without a name", pageUrl);

  const priceText = fieldValue(info, PRICE_LABEL);
  if (!priceText || !/\d/.test(priceText)) throw new ParseError("product page without a recommended retail price", pageUrl);
  const price = parsePrice(priceText);

  const available = openingTags(info, "span").map(([tag]) => tag);
  let inStock;
  if (available.some((tag) => hasClass(tag, "one-card__available"))) inStock = true;
  else if (available.some((tag) => hasClass(tag, "one-card__not-available"))) inStock = false;
  else throw new ParseError("product page without a stock status", pageUrl);

  const canonicalTag = openingTags(page, "link").find(([tag]) => attribute(tag, "rel") === "canonical");
  const canonical = canonicalTag ? attribute(canonicalTag[0], "href") : null;
  const url = normalizeUrl(canonical || pageUrl, pageUrl);
  const knownBrands = Array.isArray(brands) && brands.length > 0 ? brands : menuBrands(page);

  return {
    externalId,
    url,
    name,
    brand: detectBrand(name, knownBrands),
    model: fieldValue(info, MODEL_LABEL) || null,
    price,
    inStock,
    options: variantOptions(info),
    images: productImages(page, url),
  };
};

module.exports = {
  name: NAME,
  hasOptions: true,
  baseUrl: BASE_URL,
  normalizeUrl,
  externalIdFromUrl,
  detectBrand,
  parseListing,
  parseProduct,
};
