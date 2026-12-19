"use strict";

const { DomUtils, parseDOM } = require("htmlparser2");
const { httpsGet } = require("../net/https-get");
const adapter = require("./adapters/kalyanchik-opt");
const { SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("./content-types");
const { acquireDealerSampleLock } = require("./crawl");
const { ParseError, scrubCredentials, stripNonContent } = require("./html");
const { DEFAULTS, HttpError, createHttpClient } = require("./http");

const TIME_BUDGET_MS = 40_000;
const HTML_BYTES = 15 * 1024;
const FALLBACK_HTML_BYTES = 3 * 1024;
const OUTLINE_BYTES = 8 * 1024;
const MAX_SAMPLE_DEPTH = 40;
const MAX_PRICE_BLOCKS = 10;
const SAMPLE_COOLDOWN_MS = 60_000;
const OUTLINE_DEPTH = 9;
const nextSampleAt = new WeakMap();
const OMIT_TAGS = new Set(["script", "style", "form", "input", "noscript", "iframe", "object", "embed", "template", "svg"]);
const PRIVATE_TAGS = new Set(["header", "footer", "aside", "nav", "address"]);
const PRIVATE_TOKENS = new Set(["account", "user", "profile", "cabinet", "customer", "balance", "phone", "address", "header", "footer", "menu", "nav", "sidebar"]);
const CART_TOKENS = new Set(["cart", "minicart", "order", "orders", "basket", "checkout"]);
const PRICE_TOKENS = new Set(["price", "cost", "opt"]);
const NON_PRODUCT_PATH_TOKENS = new Set([...PRIVATE_TOKENS, ...CART_TOKENS, "login", "logout", "page", "search", "category", "contact"]);
const PRIVATE_ROLE = /^(?:banner|complementary|contentinfo|navigation)$/i;
const STRUCTURAL_TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i;
const UNIT = String.raw`(?:грн\.?|₴|uah|шт\.?)`;
const PRICE = String.raw`(?<![\p{L}\p{N}+−-])(?<!\d\s)(?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})|\d{1,6})(?:[.,]\d{1,2})?\s*${UNIT}(?![\p{L}\p{N}])`;
const WORDS = String.raw`(?<![\p{L}\p{N}])(?:ціна|цена|price|опт|wholesale|ррц|роздріб|retail|ваша|your|дилер|dealer|закуп|пдв|ндс|від|${UNIT})(?![\p{L}\p{N}]):?`;
const TEXT_PART = new RegExp(`${PRICE}|${WORDS}`, "giu");
const PRICE_TEXT = new RegExp(PRICE, "iu");
const BARE_AMOUNT = /^(?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})|\d{1,6})(?:[.,]\d{1,2})?$/u;
const UNIT_TEXT = new RegExp(`^${UNIT}$`, "iu");
const PRICE_KEY = /(?:^|[^\w$-])(?:(["'])(?:price|cost|opt)\1|(?:price|cost|opt))\s*[:=]/i;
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

const hasClass = (node, name) => (node.attribs?.class ?? "").split(/\s+/).includes(name);
const splitTokens = (value) => value.toLowerCase().split(/[\s_-]+/).filter(Boolean);
const tokensOf = (node) => splitTokens(`${node.attribs.class ?? ""} ${node.attribs.id ?? ""}`);
const isCart = (node) => tokensOf(node).some((token) => CART_TOKENS.has(token));
const isPrice = (node) => tokensOf(node).some((token) => PRICE_TOKENS.has(token));
const isPriceBlock = (node) => isPrice(node) || node.attribs.itemprop === "price" || tokensOf(node).includes("rrp");
const isPrivate = (node) => {
  if (isPrice(node)) return false;
  const cardHeader = hasClass(node, "card-header");
  return (PRIVATE_TAGS.has(node.name) && !(node.name === "header" && cardHeader)) ||
    PRIVATE_ROLE.test(node.attribs.role ?? "") ||
    tokensOf(node).some((token) => PRIVATE_TOKENS.has(token) && !(token === "header" && cardHeader));
};
const isElement = (node) => DomUtils.isTag(node) && !OMIT_TAGS.has(node.name) && !isCart(node);
const visibleElement = (node) => isElement(node) && !isPrivate(node);

const maskDigits = (value) => value.replace(/\d{4,}/g, "#");
const structureTokens = (value, secrets) => (value ?? "").split(/\s+/)
  .filter((token) => STRUCTURAL_TOKEN.test(token) && scrubText(token, secrets) === token)
  .map(maskDigits);
const structureAttributes = (node, secrets, names) => {
  const attribs = {};
  for (const name of names) {
    const tokens = structureTokens(node.attribs[name], secrets);
    if (tokens.length) attribs[name] = tokens.join(" ");
  }
  return attribs;
};

const productUrl = (node, pageUrl) => {
  if (node.name !== "a" || !node.attribs.href) return null;
  const url = adapter.dealerUrl(node.attribs.href, pageUrl);
  if (!url) return null;
  if (["/", "/index.php"].includes(url.pathname) && url.searchParams.get("route") === "product/product" &&
    /^\d+$/.test(url.searchParams.get("product_id") ?? "")) return url;
  if (url.searchParams.has("route")) return null;
  const listingPath = new URL(pageUrl).pathname.replace(/\/$/, "");
  const path = url.pathname.replace(/\/$/, "");
  const slug = path.split("/").at(-1);
  if (path === listingPath || splitTokens(slug).some((token) => NON_PRODUCT_PATH_TOKENS.has(token))) return null;
  if (adapter.externalIdFromUrl(url.href)) return url;
  const seoSlug = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i.test(slug);
  const inListing = listingPath && path === `${listingPath}/${slug}`;
  const rootProduct = path === `/${slug}` && /[-_]/.test(slug);
  if (seoSlug && (inListing || rootProduct)) return url;
  return null;
};

const normalizeLabel = (text) => text.toLowerCase().replace(/\buah\b/g, "UAH").replace(/\s+/g, " ");
const priceEvidence = (text) => PRICE_TEXT.test(text);

const sanitizeText = (value) => {
  const text = value.trim();
  if (!text) return value;
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(TEXT_PART)) {
    const remaining = text.slice(end, match.index);
    if (remaining.trim()) parts.push("[text]");
    parts.push(normalizeLabel(match[0]));
    end = match.index + match[0].length;
  }
  if (text.slice(end).trim()) parts.push("[text]");
  return parts.join(" ");
};

const boundedHtml = (node, secrets, limit = HTML_BYTES) => {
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

function* elements(nodes, depth = MAX_SAMPLE_DEPTH) {
  if (depth < 0) return;
  for (const node of nodes) {
    if (!visibleElement(node)) continue;
    yield node;
    yield* elements(node.children, depth - 1);
  }
}

function* catalogElements(nodes, depth = MAX_SAMPLE_DEPTH) {
  if (depth < 0) return;
  for (const node of nodes) {
    if (!isElement(node)) continue;
    yield node;
    const pageWrapper = hasClass(node, "customer-logged") &&
      !PRIVATE_TAGS.has(node.name) && !PRIVATE_ROLE.test(node.attribs.role ?? "") &&
      !tokensOf(node).some((token) => token !== "customer" && PRIVATE_TOKENS.has(token));
    if (!isPrivate(node) || pageWrapper) yield* catalogElements(node.children, depth - 1);
  }
}

const splitPrice = (children, index, secrets) => {
  const node = children[index];
  const amount = node.type === "text" ? node : visibleElement(node) && node.children.length === 1 && node.children[0];
  if (amount?.type !== "text" || !BARE_AMOUNT.test(scrubText(amount.data, secrets).trim())) return false;
  for (let next = index + 1; next < children.length; next += 1) {
    const sibling = children[next];
    if (sibling.type === "comment" || sibling.type === "text" && !sibling.data.trim()) continue;
    return (sibling.type === "text" || visibleElement(sibling) && !sibling.attribs.href) &&
      UNIT_TEXT.test(scrubText(DomUtils.textContent(sibling), secrets).trim());
  }
  return false;
};

const sampleCard = (card, pageUrl, secrets, limit) => {
  const sanitize = (node, depth, { inProductLink = false, hasUnit = false } = {}) => {
    if (node.type === "text") {
      const safe = scrubText(node.data, secrets);
      const price = !inProductLink && priceEvidence(safe);
      const data = inProductLink ? safe.replace(/\s+/g, " ").slice(0, 240) : hasUnit ? normalizeLabel(safe) : sanitizeText(safe);
      return { node: { ...node, data }, price, blocks: [] };
    }
    if (depth < 0 || !visibleElement(node)) return null;
    const attribs = structureAttributes(node, secrets, ["class"]);
    const link = productUrl(node, pageUrl);
    if (link && scrubText(link.pathname, secrets) === link.pathname) attribs.href = link.pathname;
    const children = [];
    const blocks = [];
    let price = false;
    let directPrice = false;
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      const paired = !link && !inProductLink && splitPrice(node.children, index, secrets);
      const sample = sanitize(child, depth - 1, { inProductLink: inProductLink || Boolean(link), hasUnit: hasUnit || paired });
      if (!sample) continue;
      children.push(sample.node);
      if (blocks.length < MAX_PRICE_BLOCKS) blocks.push(...sample.blocks);
      price ||= sample.price || paired;
      directPrice ||= paired || sample.price && child.type === "text";
    }
    const safe = { ...node, attribs, children };
    const priceBlock = price && (node === card ? directPrice : isPriceBlock(node) || node.name === "td" || directPrice);
    return { node: safe, price, blocks: priceBlock ? [safe] : blocks.slice(0, MAX_PRICE_BLOCKS) };
  };
  const sample = sanitize(card, MAX_SAMPLE_DEPTH);
  return {
    html: boundedHtml(sample.node, secrets, limit),
    priceBlocks: sample.blocks.map((node) => boundedHtml(node, secrets, limit)),
  };
};

const catalogOutline = (root, secrets) => {
  const lines = [];
  let bytes = 0;
  const append = (node, depth) => {
    if (!isElement(node)) return true;
    const omitted = isPrivate(node);
    const attribs = structureAttributes(node, secrets, ["class", "id"]);
    const tokens = [...new Set(splitTokens(`${attribs.class ?? ""} ${attribs.id ?? ""}`).filter((token) => token !== "#"))];
    const tag = DomUtils.getOuterHTML({ ...node, attribs, children: [] });
    const entry = omitted
      ? `[omitted ${tokens.length ? "." + tokens.join(".") : node.name}]`
      : tag.slice(0, tag.indexOf(">") + 1);
    const line = "  ".repeat(depth) + entry;
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > OUTLINE_BYTES) return false;
    lines.push(line);
    return omitted || depth === OUTLINE_DEPTH || node.children.every((child) => append(child, depth + 1));
  };
  append(root, 0);
  return lines.join("\n") || null;
};

const fallbackCards = (root, pageUrl, maxCards, secrets) => {
  const cards = [];
  const inspect = (node, depth) => {
    if (node.type === "text") return { price: priceEvidence(scrubText(node.data, secrets)) };
    if (depth < 0 || !visibleElement(node) || cards.length >= maxCards) return {};
    const product = productUrl(node, pageUrl);
    if (product) {
      const exactId = product.searchParams.get("product_id");
      return { link: product.pathname.replace(/\/$/, "") + (exactId ? `?product_id=${exactId}` : "") };
    }
    if (node !== root && hasClass(node, "product-thumb") && elements(node.children).some((child) => productUrl(child, pageUrl))) {
      cards.push(sampleCard(node, pageUrl, secrets, FALLBACK_HTML_BYTES));
      return { matched: true };
    }
    let link;
    let multipleLinks = false;
    let price = false;
    let matched = false;
    for (let index = 0; index < node.children.length; index += 1) {
      const evidence = inspect(node.children[index], depth - 1);
      multipleLinks ||= evidence.multipleLinks || Boolean(link && evidence.link && link !== evidence.link);
      link ??= evidence.link;
      price ||= evidence.price || splitPrice(node.children, index, secrets);
      matched ||= evidence.matched;
      if (cards.length === maxCards) break;
    }
    if (node !== root && link && !multipleLinks && price && !matched && cards.length < maxCards) {
      const sample = sampleCard(node, pageUrl, secrets, FALLBACK_HTML_BYTES);
      if (sample.priceBlocks.length) {
        cards.push(sample);
        matched = true;
      }
    }
    return { link, multipleLinks, price, matched };
  };
  inspect(root, MAX_SAMPLE_DEPTH);
  return cards;
};

const hintCounts = (nodes) => {
  const counts = { scripts: 0, dataAttributes: 0 };
  const pending = [...nodes];
  while (pending.length) {
    const node = pending.pop();
    if (!DomUtils.isTag(node)) continue;
    if (node.name === "script" && node.children.some((child) => PRICE_KEY.test(child.data ?? ""))) counts.scripts += 1;
    for (const [name, value] of Object.entries(node.attribs)) {
      if (name.startsWith("data-") && (splitTokens(name.slice(5)).some((token) => PRICE_TOKENS.has(token)) || PRICE_KEY.test(value))) {
        counts.dataAttributes += 1;
      }
    }
    for (const child of node.children) pending.push(child);
  }
  return counts;
};

const sampleMarkup = (html, pageUrl, maxCards, secrets) => {
  const nodes = parseDOM(html);
  const roots = [...catalogElements(nodes)];
  const root = roots.find((node) => node.name === "main") ??
    roots.find((node) => node.attribs.id === "content") ??
    roots.find((node) => hasClass(node, "container")) ??
    roots.find((node) => node.name === "body");
  const catalog = (root ? elements([root]) : roots.values())
    .find((node) => visibleElement(node) && hasClass(node, "catalog-block__right"));
  const list = (catalog || root ? elements([catalog ?? root]) : roots.values())
    .find((node) => visibleElement(node) && node.name === "div" && node.attribs.id === adapter.CATALOG_LIST_ID);
  const cards = [];
  const priceHints = hintCounts(nodes);
  for (const node of elements((list ?? catalog)?.children ?? [])) {
    if (node.name !== "div" || !hasClass(node, adapter.CARD_CLASS) ||
      !elements(node.children).some((child) => productUrl(child, pageUrl))) continue;
    cards.push(sampleCard(node, pageUrl, secrets, HTML_BYTES));
    if (cards.length === maxCards) break;
  }
  if (cards.length || !root) return { cards, catalogHtml: null, priceBlocks: [], priceHints };

  const fallback = fallbackCards(root, pageUrl, maxCards, secrets);
  return {
    cards: fallback,
    catalogHtml: catalogOutline(root, secrets),
    priceBlocks: fallback.flatMap(({ priceBlocks }) => priceBlocks).slice(0, MAX_PRICE_BLOCKS),
    priceHints,
  };
};

const sameListingPath = (target, final) =>
  final.pathname.replace(/\/$/, "") === target.pathname.replace(/\/$/, "") &&
  final.searchParams.getAll("route").length <= 1 &&
  final.searchParams.get("route") === target.searchParams.get("route");

const safeUrl = (target, pathMismatch, secrets) => {
  const page = target.searchParams.get("page");
  const route = target.searchParams.get("route");
  const query = new URLSearchParams();
  if (page && /^\d{1,6}$/.test(page)) query.set("page", page);
  if (route && /^(?:[a-z_]{1,32}\/){1,3}[a-z_]{1,32}$/i.test(route)) query.set("route", route);
  return scrubText(target.origin + (pathMismatch ? "" : target.pathname) + (query.size ? `?${query}` : ""), secrets);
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

  const release = acquireDealerSampleLock(supplier);
  if (!release) throw new DealerSampleRefusal("A supplier watch run or dealer sample is in progress.");
  try {
    if (now() < (nextSampleAt.get(strapi) ?? -Infinity)) {
      throw new DealerSampleRefusal("Wait 60 seconds between dealer samples.");
    }
    try {
      return await readDealerSample({ target, email, password, delayMs, request, now, sleep, maxCards });
    } finally {
      nextSampleAt.set(strapi, now() + SAMPLE_COOLDOWN_MS);
    }
  } finally {
    release();
  }
};

const readDealerSample = async ({ target, email, password, delayMs, request, now, sleep, maxCards }) => {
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
  const final = url ? adapter.dealerUrl(url) : null;
  const pathMismatch = Boolean(final && !sameListingPath(target, final));
  let parseError = loginVerified && pathMismatch ? "Final URL does not match the requested listing path or route." : null;
  const canSample = loginVerified && final && !pathMismatch;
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
    finalUrl: final ? safeUrl(final, pathMismatch, knownSecrets) : null,
    pathMismatch,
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
