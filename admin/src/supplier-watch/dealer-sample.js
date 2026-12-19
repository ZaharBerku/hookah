"use strict";

const { DomUtils, parseDOM } = require("htmlparser2");
const { httpsGet } = require("../net/https-get");
const adapter = require("./adapters/kalyanchik-opt");
const { SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { ParseError, scrubCredentials, stripNonContent } = require("./html");
const { DEFAULTS, HttpError, createHttpClient } = require("./http");

const TIME_BUDGET_MS = 40_000;
const HTML_BYTES = 15 * 1024;
const OMIT_TAGS = new Set(["script", "style", "form", "input", "noscript", "iframe", "object", "embed", "template", "svg"]);
const SAMPLE_ATTRIBUTES = new Set(["class", "id", "itemprop", "role", "title", "aria-label"]);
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

const sanitize = (node, secrets) => {
  if (node.type === "text") {
    node.data = scrubText(node.data, secrets);
    return true;
  }
  if (!DomUtils.isTag(node) || OMIT_TAGS.has(node.name)) return false;
  node.attribs = Object.fromEntries(Object.entries(node.attribs).filter(([name, value]) =>
    (SAMPLE_ATTRIBUTES.has(name) || (PRICE_ATTRIBUTE.test(name) && /^[\d\s.,+-]+$/.test(value))) &&
    !SENSITIVE.test(name) && scrubText(value, secrets) === value
  ));
  node.children = node.children.filter((child) => sanitize(child, secrets));
  return true;
};

const boundedHtml = (node, secrets) => {
  // Keep the serializer's escaping for ASCII markup characters.
  const utf8 = DomUtils.getOuterHTML(node).replace(/&#x([0-9a-f]+);/gi, (entity, hex) => {
    const code = Number.parseInt(hex, 16);
    return code >= 0x80 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
  const html = scrubCredentials(utf8, secrets);
  const bytes = Buffer.from(html);
  return bytes.length <= HTML_BYTES
    ? html
    : new TextDecoder().decode(bytes.subarray(0, HTML_BYTES), { stream: true });
};

const hasClass = (node, name) => (node.attribs?.class ?? "").split(/\s+/).includes(name);

const sampleCards = (html, maxCards, secrets) => {
  const nodes = parseDOM(html).filter((node) => sanitize(node, secrets));
  const catalog = DomUtils.findOne((node) => hasClass(node, "catalog-block__right"), nodes);
  const list = DomUtils.findOne((node) => node.name === "div" && node.attribs.id === adapter.CATALOG_LIST_ID,
    catalog?.children ?? nodes);
  return DomUtils.find(
    (node) => node.name === "div" && hasClass(node, adapter.CARD_CLASS),
    (list ?? catalog)?.children ?? [], true, maxCards
  ).map((card) => ({
    html: boundedHtml(card, secrets),
    priceBlocks: DomUtils.find(
      (node) => PRICE_CLASS.test(node.attribs?.class ?? "") || node.attribs?.itemprop === "price",
      card.children, true, 10
    ).map((node) => boundedHtml(node, secrets)),
  }));
};

const safeUrl = (url, secrets) => {
  const target = adapter.dealerUrl(url);
  if (!target) return null;
  const page = target.searchParams.get("page");
  target.search = "";
  target.hash = "";
  if (page && /^\d{1,6}$/.test(page)) target.searchParams.set("page", page);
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
  let redirectsRemaining = DEFAULTS.maxRedirects;
  const client = createHttpClient({
    cookies: true, delayMs, retries: 0, now, sleep,
    allowRedirect: (url) => {
      if (redirectsRemaining === 0 || !adapter.dealerUrl(url)) return false;
      redirectsRemaining -= 1;
      return true;
    },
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
  try {
    loginAccepted = await adapter.loginDealer(fetchText, email, password);
    if (loginAccepted) response = await fetchText(target.href);
  } catch (error) {
    if (error instanceof DealerSampleRefusal) throw error;
    if (!(error instanceof HttpError)) throw new DealerSampleRefusal("The dealer sample request failed.");
    response = { url: error.url, status: error.status, text: "" };
  }

  const { url, status, text = "" } = response ?? lastResponse ?? {};
  const loginVerified = loginAccepted && Boolean(text) && adapter.hasDealerSession(stripNonContent(text), url);
  let listing;
  const canSample = loginVerified && sameListingPath(target, url);
  if (canSample) {
    try {
      listing = adapter.readDealerListing(text, url, target.href);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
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
    cards: canSample ? sampleCards(text, maxCards, knownSecrets) : [],
    catalogHtml: null,
  };
};

module.exports = { DealerSampleRefusal, sampleDealerListing };
