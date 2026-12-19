"use strict";

const { DomUtils, parseDOM } = require("htmlparser2");
const { httpsGet } = require("../net/https-get");
const adapter = require("./adapters/kalyanchik-opt");
const { SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { ParseError, scrubCredentials, stripNonContent } = require("./html");
const { DEFAULTS, HttpError, createHttpClient } = require("./http");

const TIME_BUDGET_MS = 40_000;
const HTML_BYTES = 15 * 1024;
const FALLBACK_HTML_BYTES = 3 * 1024;
const OUTLINE_BYTES = 8 * 1024;
const MAX_SAMPLE_DEPTH = 40;
const MAX_PRICE_BLOCKS = 10;
const OMIT_TAGS = new Set(["script", "style", "form", "input", "noscript", "iframe", "object", "embed", "template", "svg"]);
const PRIVATE_TAGS = new Set(["header", "footer", "aside", "nav"]);
const PRIVATE_BLOCK = /account|user|profile|cabinet|customer|balance|phone|address|header|footer|menu|nav|sidebar/i;
const PRIVATE_ROLE = /^(?:banner|complementary|contentinfo|navigation)$/i;
const STRUCTURAL_TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i;
const STRUCK_STYLE = /(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bline-through\b/i;
const PRICE_TEXT = /^\s*(?:(?:ціна|цена|price|опт|роздріб|ррц)\s*:\s*)?((?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})|\d{1,6})(?:[.,]\d{1,2})?)(?:\s*(грн\.?|₴|UAH))?\s*$/iu;
const CURRENCY_TEXT = /^\s*(?:грн\.?|₴|UAH)\s*$/iu;
const SAMPLE_ATTRIBUTES = new Set(["itemprop", "role", "title", "aria-label"]);
const PRICE_ATTRIBUTE = /^(?:content|data-(?:[\w-]*-)?(?:price|cost|currency|amount))$/i;
const PRICE_CLASS = /price|cost|rrp/i;
const SENSITIVE = /^sid$|cookie|csrf|xsrf|sess(?:ion|id)|token|authorization|password|login|email|secret/i;
const EMAIL = /(?<![\w.+-])[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,63}/gi;
const TOKEN_ASSIGNMENT = /\b[\w-]{0,64}(?:cookie|csrf|xsrf|session|sessid|token|authorization|password|login|email|secret)[\w-]{0,64}\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s;,<>"']+)/gi;

class DealerSampleRefusal extends Error {}

const remember = (secrets, value) => {
  if (!value) return;
  secrets.add(value);
  secrets.add(encodeURIComponent(value));
  secrets.add(new URLSearchParams({ value }).toString().slice("value=".length));
};

const rememberSessionValue = (secrets, name, value) => {
  if (value.length >= 16 && SENSITIVE.test(name)) remember(secrets, value);
};

const scrubText = (value, secrets) => scrubCredentials(value, secrets)
  .replace(TOKEN_ASSIGNMENT, "[redacted]")
  .replace(EMAIL, "[redacted]")
  .replace(/\bBearer\s+[\w.~+/-]+=*/gi, "[redacted]");

const visibleElement = (node) => DomUtils.isTag(node) &&
  !OMIT_TAGS.has(node.name) && !PRIVATE_TAGS.has(node.name) &&
  !PRIVATE_BLOCK.test(node.attribs.class ?? "") && !PRIVATE_BLOCK.test(node.attribs.id ?? "") &&
  !PRIVATE_ROLE.test(node.attribs.role ?? "");

const structureAttributes = (node, secrets) => {
  const attribs = {};
  for (const name of ["class", "id"]) {
    const tokens = (node.attribs[name] ?? "").split(/\s+/).filter((value) =>
      STRUCTURAL_TOKEN.test(value) && !/\d{7}/.test(value) && scrubText(value, secrets) === value
    );
    if (tokens.length) attribs[name] = tokens.join(" ");
  }
  return attribs;
};

const sanitize = (node, secrets, pricesOnly, depth = MAX_SAMPLE_DEPTH) => {
  if (node.type === "text") {
    const safe = scrubText(node.data, secrets);
    if (!pricesOnly) return { ...node, data: safe };
    const price = PRICE_TEXT.exec(safe);
    const data = price ? [price[1], price[2]].filter(Boolean).join(" ") : CURRENCY_TEXT.test(safe) ? safe.trim() : "";
    return data ? { ...node, data } : null;
  }
  if (depth < 0 || !visibleElement(node)) return null;
  const attribs = structureAttributes(node, secrets);
  for (const [name, value] of Object.entries(node.attribs)) {
    if (SENSITIVE.test(name) || scrubText(value, secrets) !== value) continue;
    if (name === "style" && STRUCK_STYLE.test(value)) attribs.style = "text-decoration: line-through";
    else if (!pricesOnly && (SAMPLE_ATTRIBUTES.has(name) || (PRICE_ATTRIBUTE.test(name) && /^[\d\s.,+-]+$/.test(value)))) {
      attribs[name] = value;
    }
  }
  const children = node.children.map((child) => sanitize(child, secrets, pricesOnly, depth - 1)).filter(Boolean);
  return { ...node, attribs, children };
};

const boundedHtml = (node, secrets, limit = HTML_BYTES) => {
  // Keep the serializer's escaping for ASCII markup characters.
  const utf8 = DomUtils.getOuterHTML(node).replace(/&#x([0-9a-f]+);/gi, (entity, hex) => {
    const code = Number.parseInt(hex, 16);
    return code >= 0x80 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
  const html = scrubCredentials(utf8, secrets);
  const bytes = Buffer.from(html);
  return bytes.length <= limit
    ? html
    : new TextDecoder().decode(bytes.subarray(0, limit), { stream: true });
};

const hasClass = (node, name) => (node.attribs?.class ?? "").split(/\s+/).includes(name);

function* visibleElements(nodes, depth = MAX_SAMPLE_DEPTH) {
  if (depth < 0) return;
  for (const node of nodes) {
    if (!visibleElement(node)) continue;
    yield node;
    yield* visibleElements(node.children, depth - 1);
  }
}

const priceBlocks = (card, secrets, pricesOnly) => {
  const blocks = [];
  const priceClass = pricesOnly ? /price|cost|opt/i : PRICE_CLASS;
  for (const node of visibleElements(card.children)) {
    if (!priceClass.test(node.attribs.class ?? "") && (pricesOnly || node.attribs.itemprop !== "price")) continue;
    const sanitized = sanitize(node, secrets, pricesOnly);
    if (pricesOnly && !/\d/.test(DomUtils.textContent(sanitized))) continue;
    blocks.push(boundedHtml(sanitized, secrets, pricesOnly ? FALLBACK_HTML_BYTES : HTML_BYTES));
    if (blocks.length === MAX_PRICE_BLOCKS) break;
  }
  return blocks;
};

const catalogOutline = (main, secrets) => {
  const lines = [];
  let bytes = 0;
  const append = (node, depth) => {
    if (!visibleElement(node)) return true;
    const tag = DomUtils.getOuterHTML({ ...node, attribs: structureAttributes(node, secrets), children: [] });
    const line = scrubCredentials("  ".repeat(depth) + tag.slice(0, tag.indexOf(">") + 1), secrets);
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > OUTLINE_BYTES) return false;
    lines.push(line);
    return depth === 6 || node.children.every((child) => append(child, depth + 1));
  };
  append(main, 0);
  return lines.join("\n") || null;
};

const isProductLink = (node, pageUrl) => {
  if (node.name !== "a" || !node.attribs.href) return false;
  const url = adapter.dealerUrl(node.attribs.href, pageUrl);
  return url && (adapter.externalIdFromUrl(url.href) ||
    (["/", "/index.php"].includes(url.pathname) && url.searchParams.get("route") === "product/product" &&
      /^\d+$/.test(url.searchParams.get("product_id") ?? "")));
};

const fallbackCards = (main, pageUrl, maxCards, secrets) => {
  const cards = [];
  const inspect = (node, depth) => {
    if (node.type === "text") return { price: PRICE_TEXT.test(scrubText(node.data, secrets)) };
    if (depth < 0 || !visibleElement(node) || cards.length >= maxCards) return {};
    let link = isProductLink(node, pageUrl);
    let price = false;
    let matched = false;
    for (const child of node.children) {
      const evidence = inspect(child, depth - 1);
      link ||= evidence.link;
      price ||= evidence.price;
      matched ||= evidence.matched;
      if (cards.length === maxCards) break;
    }
    if (node !== main && link && price && !matched && cards.length < maxCards) {
      cards.push({
        html: boundedHtml(sanitize(node, secrets, true), secrets, FALLBACK_HTML_BYTES),
        priceBlocks: priceBlocks(node, secrets, true),
      });
      matched = true;
    }
    return { link, price, matched };
  };
  inspect(main, MAX_SAMPLE_DEPTH);
  return cards;
};

const sampleMarkup = (html, pageUrl, maxCards, secrets) => {
  const nodes = parseDOM(html);
  const catalog = visibleElements(nodes).find((node) => hasClass(node, "catalog-block__right"));
  const list = visibleElements(catalog?.children ?? nodes)
    .find((node) => node.name === "div" && node.attribs.id === adapter.CATALOG_LIST_ID);
  const cards = [];
  for (const node of visibleElements((list ?? catalog)?.children ?? [])) {
    if (node.name !== "div" || !hasClass(node, adapter.CARD_CLASS)) continue;
    cards.push({
      html: boundedHtml(sanitize(node, secrets, false), secrets),
      priceBlocks: priceBlocks(node, secrets, false),
    });
    if (cards.length === maxCards) break;
  }
  if (cards.length) return { cards, catalogHtml: null, priceBlocks: [] };

  const main = visibleElements(nodes).find((node) => node.name === "main");
  return main ? {
    cards: fallbackCards(main, pageUrl, maxCards, secrets),
    catalogHtml: catalogOutline(main, secrets),
    priceBlocks: priceBlocks(main, secrets, true),
  } : { cards, catalogHtml: null, priceBlocks: [] };
};

const safeUrl = (url, secrets) => {
  const target = adapter.dealerUrl(url);
  if (!target) return null;
  const page = target.searchParams.get("page");
  const route = target.searchParams.get("route");
  target.search = "";
  target.hash = "";
  if (page && /^\d{1,6}$/.test(page)) target.searchParams.set("page", page);
  if (route && /^(?:[a-z_]{1,32}\/){1,3}[a-z_]{1,32}$/i.test(route)) target.searchParams.set("route", route);
  return scrubText(target.href, secrets);
};

const sameListingPath = (target, finalUrl) => {
  const final = adapter.dealerUrl(finalUrl);
  return final
    && final.pathname.replace(/\/$/, "") === target.pathname.replace(/\/$/, "")
    && final.searchParams.getAll("route").length <= 1
    && final.searchParams.get("route") === target.searchParams.get("route");
};

const dealerListingUrl = (listingUrl) => {
  const target = adapter.dealerUrl(listingUrl);
  if (!target || !/^https:\/\//i.test(listingUrl)) {
    throw new DealerSampleRefusal("Use an HTTPS listing URL on opt.kalyanchik.ua without credentials.");
  }
  target.hash = "";
  return target;
};

const sampleDealerListing = async (strapi, { supplier: documentId, listingUrl, maxCards = 3 }, {
  env = process.env, request = httpsGet, now = Date.now, sleep,
} = {}) => {
  const supplier = await strapi.documents(SUPPLIER_UID).findOne({ documentId });
  if (supplier?.adapter !== adapter.name) throw new DealerSampleRefusal("Select a kalyanchik-opt supplier.");
  const requestedTarget = listingUrl === undefined ? null : dealerListingUrl(listingUrl);
  const filters = { supplier: { documentId }, enabled: true, ...(requestedTarget && { listingUrl }) };
  const [watch] = await strapi.documents(SUPPLIER_WATCH_UID).findMany({ filters, sort: "id:asc", limit: 1 });
  if (!watch?.listingUrl || (requestedTarget && watch.listingUrl !== listingUrl)) {
    throw new DealerSampleRefusal("Select a listing URL from an enabled watch for this supplier.");
  }
  const target = requestedTarget ?? dealerListingUrl(watch.listingUrl);

  const email = env.KALYANCHIK_DEALER_LOGIN;
  const password = env.KALYANCHIK_DEALER_PASSWORD;
  if (!email || !password) throw new DealerSampleRefusal("The Kalyanchik dealer login is not configured.");
  const delayMs = supplier.requestDelayMs ?? DEFAULTS.delayMs;
  if (2 * delayMs >= TIME_BUDGET_MS) throw new DealerSampleRefusal("The supplier request delay exceeds the sample time budget.");

  const secrets = new Set();
  remember(secrets, email);
  remember(secrets, password);
  const client = createHttpClient({
    cookies: true, delayMs, retries: 0, now, sleep,
    allowRedirect: (url) => Boolean(adapter.dealerUrl(url)),
    request: async (url, options) => {
      const response = await request(url, options);
      for (const cookie of [].concat(response.headers?.["set-cookie"] ?? [])) {
        const pair = String(cookie).split(";", 1)[0];
        const separator = pair.indexOf("=");
        if (separator > 0) rememberSessionValue(secrets, pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
      }
      return response;
    },
  });
  const deadline = now() + TIME_BUDGET_MS;
  let lastResponse;
  const fetchText = async (url, options) => {
    const timeoutMs = Math.min(12_000, deadline - now() - (lastResponse ? delayMs : 0));
    if (timeoutMs <= 0) throw new DealerSampleRefusal("The dealer sample timed out.");
    for (const [name, value] of Object.entries(options?.form ?? {})) {
      rememberSessionValue(secrets, name, value);
    }
    lastResponse = await client.fetchText(url, { ...options, timeoutMs });
    return lastResponse;
  };

  let loginAccepted = false;
  let response;
  let redirectError = null;
  try {
    loginAccepted = await adapter.loginDealer(fetchText, email, password);
    if (loginAccepted) response = await fetchText(target.href);
  } catch (error) {
    if (error instanceof DealerSampleRefusal) throw error;
    if (!(error instanceof HttpError)) throw new DealerSampleRefusal("The dealer sample request failed.");
    if (error.code === "REDIRECT_REFUSED") redirectError = "The dealer redirect was refused.";
    if (error.code === "REDIRECT_LIMIT") redirectError = "The dealer request exceeded the redirect limit.";
    response = { url: error.url, status: error.status, text: "" };
  }

  const { url, status, text = "" } = response ?? lastResponse ?? {};
  const loginVerified = loginAccepted && Boolean(text) && adapter.hasDealerSession(stripNonContent(text), url);
  let listing;
  let parseError = null;
  const canSample = loginVerified && sameListingPath(target, url);
  if (canSample) {
    try {
      listing = adapter.readDealerListing(text, url, target.href);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      parseError = error.url ? error.message.slice(0, -(error.url.length + 3)) : error.message;
    }
  }
  const knownSecrets = [...secrets].sort((left, right) => right.length - left.length);
  return {
    loginVerified,
    finalUrl: url ? safeUrl(url, knownSecrets) : null,
    status: status ?? null,
    costsCount: listing?.costs.length ?? 0,
    pricedCount: listing?.costs.filter(({ price }) => price !== null).length ?? 0,
    incomplete: listing?.incomplete ?? true,
    parseError: parseError ? scrubText(parseError, knownSecrets) : null,
    redirectError,
    ...(canSample ? sampleMarkup(text, url, maxCards, knownSecrets) : { cards: [], catalogHtml: null, priceBlocks: [] }),
  };
};

module.exports = { DealerSampleRefusal, sampleDealerListing };
