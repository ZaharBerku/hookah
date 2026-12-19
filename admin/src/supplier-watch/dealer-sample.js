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
const SENSITIVE = /cookie|csrf|xsrf|sess(?:ion|id)|token|authorization|password|login|email|secret/i;
const EMAIL = /(?<![\w.+-])[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,63}/gi;
const TOKEN_ASSIGNMENT = /\b[\w-]{0,64}(?:cookie|csrf|xsrf|session|sessid|token|authorization|password|login|email|secret)[\w-]{0,64}\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s;,<>"']+)/gi;

class DealerSampleRefusal extends Error {}

const remember = (secrets, value) => {
  if (!value) return;
  secrets.add(value);
  secrets.add(encodeURIComponent(value));
  secrets.add(new URLSearchParams({ value }).toString().slice("value=".length));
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

const boundedHtml = (node, secrets) =>
  Buffer.from(scrubCredentials(DomUtils.getOuterHTML(node), secrets)).subarray(0, HTML_BYTES).toString("utf8");

const hasClass = (node, name) => (node.attribs?.class ?? "").split(/\s+/).includes(name);

const pageSample = (html, maxCards, secrets) => {
  const nodes = parseDOM(html).filter((node) => sanitize(node, secrets));
  const find = (predicate) => DomUtils.findOne(predicate, nodes);
  const list = find((node) => node.name === "div" && node.attribs.id === adapter.CATALOG_LIST_ID);
  const catalog = find((node) => hasClass(node, "catalog-block__right")) ?? find((node) => node.name === "main") ?? list;
  const cards = DomUtils.find(
    (node) => node.name === "div" && hasClass(node, adapter.CARD_CLASS),
    (list ?? catalog)?.children ?? [], true, maxCards
  );
  return {
    cards: cards.map((card) => ({
      html: boundedHtml(card, secrets),
      priceBlocks: DomUtils.find(
        (node) => PRICE_CLASS.test(node.attribs?.class ?? "") || node.attribs?.itemprop === "price",
        card.children, true, 10
      ).map((node) => boundedHtml(node, secrets)),
    })),
    catalogHtml: cards.length === 0 && catalog ? boundedHtml(catalog, secrets) : null,
  };
};

const safeUrl = (url, secrets) => {
  const target = adapter.dealerUrl(url);
  if (!target) return null;
  for (const [key, value] of [...target.searchParams]) {
    if (SENSITIVE.test(key) || scrubText(value, secrets) !== value) target.searchParams.delete(key);
  }
  target.hash = "";
  return scrubText(target.href, secrets);
};

const sampleDealerListing = async (strapi, { supplier: documentId, listingUrl, maxCards = 3 }, {
  env = process.env, request = httpsGet, now = Date.now, sleep,
} = {}) => {
  const supplier = await strapi.documents(SUPPLIER_UID).findOne({ documentId });
  if (supplier?.adapter !== adapter.name) throw new DealerSampleRefusal("Select a kalyanchik-opt supplier.");
  if (listingUrl === undefined) {
    const [watch] = await strapi.documents(SUPPLIER_WATCH_UID).findMany({
      filters: { supplier: { documentId }, enabled: true },
      sort: "id:asc",
      limit: 1,
    });
    listingUrl = watch?.listingUrl;
    if (!listingUrl) throw new DealerSampleRefusal("This supplier has no enabled watch with a listing URL.");
  }
  const target = adapter.dealerUrl(listingUrl);
  if (!target || !/^https:\/\//i.test(listingUrl)) {
    throw new DealerSampleRefusal("Use an HTTPS listing URL on opt.kalyanchik.ua without credentials.");
  }
  target.hash = "";

  const email = env.KALYANCHIK_DEALER_LOGIN;
  const password = env.KALYANCHIK_DEALER_PASSWORD;
  if (!email || !password) throw new DealerSampleRefusal("The Kalyanchik dealer login is not configured.");
  const delayMs = supplier.requestDelayMs ?? DEFAULTS.delayMs;
  if (2 * delayMs >= TIME_BUDGET_MS) throw new DealerSampleRefusal("The supplier request delay exceeds the sample time budget.");

  const secrets = new Set();
  remember(secrets, email);
  remember(secrets, password);
  const client = createHttpClient({
    cookies: true, delayMs, retries: 0, followRedirects: false, now, sleep,
    request: async (url, options) => {
      const response = await request(url, options);
      for (const cookie of [].concat(response.headers?.["set-cookie"] ?? [])) {
        const pair = cookie.split(";", 1)[0];
        const separator = pair.indexOf("=");
        if (separator > 0) remember(secrets, pair.slice(separator + 1).trim());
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
      if (SENSITIVE.test(name) || value.length >= 8) remember(secrets, value);
    }
    lastResponse = await client.fetchText(url, { ...options, timeoutMs });
    return lastResponse;
  };

  let submitted = false;
  let response;
  try {
    submitted = await adapter.loginDealer(fetchText, email, password);
    if (submitted) response = await fetchText(target.href);
  } catch (error) {
    if (error instanceof DealerSampleRefusal) throw error;
    if (!(error instanceof HttpError)) throw new DealerSampleRefusal("The dealer sample request failed.");
    response = { url: error.url, status: error.status, text: "" };
  }

  const { url, status, text = "" } = response ?? lastResponse ?? {};
  const loginVerified = submitted && Boolean(text) && adapter.hasDealerSession(stripNonContent(text), url);
  let listing;
  if (loginVerified) {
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
    ...pageSample(submitted ? text : "", maxCards, knownSecrets),
  };
};

module.exports = { DealerSampleRefusal, sampleDealerListing };
