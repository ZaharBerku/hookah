"use strict";

const { ParseError, attribute, hasClass, openingTags, parsePrice, stripNonContent, textOf } = require("../html");

const NAME = "stormhookah";
const HOST = "www.stormhookah.com.ua";
const HOSTS = new Set([HOST, "stormhookah.com.ua"]);
const BASE_URL = `https://${HOST}/`;
const LOGIN_URL = `${BASE_URL}index.php?route=account/login`;
const ACCOUNT_ROUTE = "account/account";
const LOGOUT_LINK = /href="[^"]*route=account\/logout/;
const DEALER_LISTING_LIMIT = "1000";
const MAX_DEALER_PAGES = 50;
const RUSSIAN_PATH = /^\/ru(?:\/|$)/i;
const PAGE_LANGUAGE = /^uk(?:-|$)/i;
const CURRENCY = "UAH";
const CARD_STOCK_LABELS = {
  "До кошика": true,
  "Немає в наявності": false,
  Очікується: false,
  Передзамовлення: false,
  "Під замовлення": false,
};
const AVAILABILITY = {
  InStock: true,
  LimitedAvailability: true,
  OutOfStock: false,
  SoldOut: false,
  Discontinued: false,
  PreOrder: false,
  PreSale: false,
  BackOrder: false,
  MadeToOrder: false,
};
const CARD_REGION_END = ['class="d-flex justify-content-center oct-load-more"', '<ul class="pagination"', 'class="us-category-description"', "<footer"];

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
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) throw new ParseError(`not a ${HOST} URL: ${withoutCredentials(raw)}`);
  if (RUSSIAN_PATH.test(url.pathname)) {
    throw new ParseError(`the Russian version of ${HOST} is not supported, use the Ukrainian URL: ${url.origin}${url.pathname}`);
  }
  url.hostname = HOST;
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

const assertUkrainian = (page, pageUrl) => {
  const tag = openingTags(page, "html")[0]?.[0];
  const lang = tag ? attribute(tag, "lang") : null;
  if (lang && !PAGE_LANGUAGE.test(lang)) {
    throw new ParseError(`the Russian version of ${HOST} is not supported (page language "${lang}"), use the Ukrainian URL`, pageUrl);
  }
};

const linkHref = (page, rel) => {
  const tag = openingTags(page, "link").find(([candidate]) => attribute(candidate, "rel") === rel);
  return tag ? attribute(tag[0], "href") : null;
};

const sectionBetween = (page, startPattern, endMarkers) => {
  const start = startPattern.exec(page);
  if (!start) return null;
  const ends = endMarkers.map((marker) => page.indexOf(marker, start.index)).filter((index) => index !== -1);
  return page.slice(start.index, ends.length ? Math.min(...ends) : undefined);
};

const cardStock = (card, url) => {
  const button = /<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  for (const [, , attributes, inner] of card.matchAll(button)) {
    if (!hasClass(`<x ${attributes}>`, "us-module-cart-btn")) continue;
    const label = textOf(inner);
    if (!Object.hasOwn(CARD_STOCK_LABELS, label)) throw new ParseError(`unknown stock label "${label}"`, url);
    return CARD_STOCK_LABELS[label];
  }
  throw new ParseError("product card without a cart button", url);
};

const parseCard = (startTag, card, pageUrl) => {
  const title = /<div class="us-module-title">\s*<a\b([^>]*)>([\s\S]*?)<\/a>/.exec(card);
  const href = title ? attribute(`<a ${title[1]}>`, "href") : null;
  if (!href) throw new ParseError("product card without a link", pageUrl);
  const url = normalizeUrl(href, pageUrl);
  const name = textOf(title[2]);
  if (!name) throw new ParseError("product card without a name", url);
  const pid = attribute(startTag, "data-pid");
  const price =
    /<span class="us-module-price-actual">([\s\S]*?)<\/span>/.exec(card) ??
    /<span class="us-module-price-old">([\s\S]*?)<\/span>/.exec(card);
  return {
    externalId: pid && /^\d+$/.test(pid) ? pid : null,
    url,
    name,
    price: price ? parsePrice(textOf(price[1])) : null,
    inStock: cardStock(card, url),
  };
};

// The site's rel="next" link drops sort/order/limit, so carry them over from the current page.
const withListingParams = (nextUrl, currentUrl) => {
  const next = new URL(nextUrl);
  for (const [key, value] of new URL(currentUrl).searchParams) {
    if (key !== "page" && !next.searchParams.has(key)) next.searchParams.set(key, value);
  }
  return normalizeUrl(next.toString());
};

const readListing = (html, pageUrl) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty listing page", pageUrl);
  const page = stripNonContent(html);
  assertUkrainian(page, pageUrl);
  if (!/class="us-category-content"/.test(page)) throw new ParseError("not a listing page", pageUrl);
  const current = normalizeUrl(pageUrl);
  const region = sectionBetween(page, /<div class="row us-category-products">/, CARD_REGION_END) ?? "";
  const starts = openingTags(region, "div").filter(([tag]) => hasClass(tag, "product-layout"));
  if (starts.length === 0) throw new ParseError("listing page has no product cards", pageUrl);
  const cards = starts.map((start, index) => ({
    startTag: start[0],
    card: region.slice(start.index, starts[index + 1]?.index ?? region.length),
  }));
  const nextHref = linkHref(page, "next");
  const nextUrl = nextHref ? withListingParams(normalizeUrl(nextHref, current), current) : null;
  return { page, current, cards, nextUrl: nextUrl === current ? null : nextUrl };
};

const parseListing = (html, pageUrl) => {
  const { current, cards, nextUrl } = readListing(html, pageUrl);
  return { items: cards.map(({ startTag, card }) => parseCard(startTag, card, current)), nextUrl };
};

const spanPrice = (card, name) => {
  const span = new RegExp(`<span class="${name}">([\\s\\S]*?)<\\/span>`).exec(card);
  return span ? parsePrice(textOf(span[1])) : null;
};

// A logged-in listing shows the dealer price: the promo price while a promo runs, else the regular one.
const parseDealerListing = (html, pageUrl) => {
  const { page, current, cards, nextUrl } = readListing(html, pageUrl);
  if (!LOGOUT_LINK.test(page)) throw new ParseError("the dealer listing is not logged in", current);
  const costs = [];
  for (const { startTag, card } of cards) {
    const pid = attribute(startTag, "data-pid");
    if (!pid || !/^\d+$/.test(pid)) continue;
    const costPrice = spanPrice(card, "us-module-price-new") ?? spanPrice(card, "us-module-price-actual");
    if (costPrice !== null) costs.push({ externalId: pid, costPrice });
  }
  return { costs, nextUrl };
};

const dealerListingUrl = (raw) => {
  const url = new URL(normalizeUrl(raw));
  url.searchParams.set("limit", DEALER_LISTING_LIMIT);
  return normalizeUrl(url.href);
};

const isLoggedIn = (response) => {
  let route = null;
  try {
    route = new URL(response.url).searchParams.get("route");
  } catch {
    route = null;
  }
  return route === ACCOUNT_ROUTE && LOGOUT_LINK.test(String(response.text ?? ""));
};

const failure = (code, message, detail = null) => ({ costs: null, warning: { code, message, detail } });
const errorDetail = (error) => (error?.status ? `HTTP ${error.status}` : error?.code ?? null);

/**
 * Logs into the dealer account with STORM_DEALER_EMAIL / STORM_DEALER_PASSWORD and reads the dealer price
 * of every card in the given listings. `fetchText` must keep a cookie session. Returns the costs by product
 * id, or null with a warning when the account cannot be used; a listing that fails adds a warning only.
 */
const loadCosts = async ({ fetchText, listingUrls, env = process.env }) => {
  const email = env.STORM_DEALER_EMAIL;
  const password = env.STORM_DEALER_PASSWORD;
  if (!email || !password) {
    return failure("dealer-credentials-missing", "STORM_DEALER_EMAIL or STORM_DEALER_PASSWORD is not set, dealer prices were not read");
  }
  let response;
  try {
    response = await fetchText(LOGIN_URL, { form: { email, password } });
  } catch (error) {
    const detail = errorDetail(error);
    return failure("dealer-login-failed", `the dealer login request failed: ${detail ?? "network error"}`, detail ?? "network error");
  }
  if (!isLoggedIn(response)) return failure("dealer-login-failed", "the dealer account did not accept the login");

  const costs = new Map();
  const warnings = [];
  const failedUrls = [];
  for (const listingUrl of [...new Set(listingUrls.map(dealerListingUrl))]) {
    const visited = new Set();
    let url = listingUrl;
    try {
      while (url) {
        if (visited.has(url) || visited.size >= MAX_DEALER_PAGES) throw new ParseError("the dealer listing does not end", url);
        visited.add(url);
        const page = await fetchText(url);
        const listing = parseDealerListing(page.text, page.url ?? url);
        for (const { externalId, costPrice } of listing.costs) costs.set(externalId, costPrice);
        url = listing.nextUrl;
      }
    } catch (error) {
      const why = error instanceof ParseError ? error.message : errorDetail(error) ?? "network error";
      warnings.push(`${listingUrl}: ${why}`);
      failedUrls.push(listingUrl);
    }
  }
  if (warnings.length === 0) return { costs, warning: null };
  return {
    costs,
    warning: { code: "dealer-listing-failed", message: `dealer prices were not read from ${warnings.join("; ")}`, detail: failedUrls.join(", ") },
  };
};

const structuredData = (html, pageUrl) => {
  const nodes = [];
  const scripts = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const [, body] of html.matchAll(scripts)) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new ParseError("invalid JSON-LD on the product page", pageUrl);
    }
    const queue = [data];
    while (queue.length > 0) {
      const node = queue.shift();
      if (Array.isArray(node)) queue.push(...node);
      else if (node && typeof node === "object") {
        nodes.push(node);
        if (Array.isArray(node["@graph"])) queue.push(...node["@graph"]);
      }
    }
  }
  return nodes;
};

const isType = (node, type) => [].concat(node["@type"] ?? []).includes(type);

const cleanText = (value) => (typeof value === "string" ? textOf(value) : "");

const sameUrl = (a, b) => {
  try {
    return normalizeUrl(a) === normalizeUrl(b);
  } catch {
    return false;
  }
};

const productName = (nodes, product, url) => {
  const crumbs = nodes.find((node) => isType(node, "BreadcrumbList"))?.itemListElement;
  const last = Array.isArray(crumbs) ? crumbs.at(-1) : null;
  const target = typeof last?.item === "string" ? last.item : last?.item?.["@id"];
  const crumbName = cleanText(last?.item?.name ?? last?.name);
  if (crumbName && target && sameUrl(target, url)) return crumbName;
  return cleanText(product.name);
};

const brandOf = (product) => {
  const brand = product.brand;
  const name = cleanText(typeof brand === "string" ? brand : brand?.name) || cleanText(product.manufacturer);
  return name || null;
};

const skuOf = (product) => {
  const sku = typeof product.sku === "number" ? String(product.sku) : cleanText(product.sku);
  return sku || null;
};

const priceOf = (offer, pageUrl) => {
  const raw = offer.price;
  const value = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/\s+/g, "").replace(",", "."));
  if (raw === undefined || raw === null || raw === "" || !Number.isFinite(value)) {
    throw new ParseError("product page without a price", pageUrl);
  }
  return value > 0 ? value : null;
};

const elementBody = (page, start) => {
  const tags = /<(\/?)div\b[^>]*>/gi;
  tags.lastIndex = start.index + start[0].length;
  let depth = 1;
  for (const tag of page.matchAll(tags)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return page.slice(start.index + start[0].length, tag.index);
  }
  return page.slice(start.index + start[0].length);
};

const regularPrice = (page, pageUrl) => {
  const start = openingTags(page, "div").find(([tag]) => attribute(tag, "id") === "storm-price");
  if (!start) return undefined;
  const elements = [...elementBody(page, start).matchAll(/<(span|del)\b([^>]*)>([\s\S]*?)<\/\1>/gi)];
  const byClass = (name) => elements.find(([, , attributes]) => hasClass(`<x ${attributes}>`, name));
  const price = byClass("us-price-actual") ?? byClass("us-price-old");
  if (!price) throw new ParseError("product page price block without a regular price", pageUrl);
  return parsePrice(textOf(price[3]));
};

const stockOf = (offer, pageUrl) => {
  const raw = typeof offer.availability === "string" ? offer.availability.trim() : "";
  if (!raw) throw new ParseError("product page without a stock status", pageUrl);
  const value = raw.replace(/^https?:\/\/schema\.org\//i, "");
  if (!Object.hasOwn(AVAILABILITY, value)) throw new ParseError(`unknown availability "${raw}"`, pageUrl);
  return AVAILABILITY[value];
};

const productImages = (page, product, baseUrl) => {
  const images = [];
  const add = (href) => {
    if (!href) return;
    const absolute = new URL(href, baseUrl).href;
    if (!images.includes(absolute)) images.push(absolute);
  };
  for (const [tag] of openingTags(page, "a")) if (hasClass(tag, "oct-gallery")) add(attribute(tag, "href"));
  if (images.length === 0) for (const image of [].concat(product.image ?? [])) add(typeof image === "string" ? image : image?.url);
  return images;
};

const parseProduct = (html, pageUrl) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty product page", pageUrl);
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const page = stripNonContent(withoutComments);
  assertUkrainian(page, pageUrl);
  const nodes = structuredData(withoutComments, pageUrl);
  const product = nodes.find((node) => isType(node, "Product"));
  if (!product) throw new ParseError("not a product page", pageUrl);

  const externalId = product.productID === undefined || product.productID === null ? "" : String(product.productID).trim();
  if (!/^\d+$/.test(externalId)) throw new ParseError("product page without a product id", pageUrl);

  const url = normalizeUrl(linkHref(page, "canonical") || product.url || pageUrl, pageUrl);
  const name = productName(nodes, product, url);
  if (!name) throw new ParseError("product page without a name", pageUrl);

  const offer = [].concat(product.offers ?? [])[0];
  if (!offer || typeof offer !== "object") throw new ParseError("product page without an offer", pageUrl);
  if (offer.priceCurrency !== CURRENCY) throw new ParseError(`unexpected currency "${offer.priceCurrency ?? ""}"`, pageUrl);

  if (/\sname\s*=\s*["']option\[/i.test(page)) {
    throw new ParseError("product options are not supported by the stormhookah adapter", pageUrl);
  }

  const model = cleanText(String(product.sku ?? product.model ?? ""));
  const regular = regularPrice(page, pageUrl);
  return {
    externalId,
    url,
    name,
    brand: brandOf(product),
    model: model || null,
    sku: skuOf(product),
    price: regular === undefined ? priceOf(offer, pageUrl) : regular,
    inStock: stockOf(offer, pageUrl),
    options: [],
    images: productImages(page, product, url),
  };
};

module.exports = {
  name: NAME,
  baseUrl: BASE_URL,
  hasOptions: false,
  normalizeUrl,
  parseListing,
  parseDealerListing,
  parseProduct,
  loadCosts,
};
