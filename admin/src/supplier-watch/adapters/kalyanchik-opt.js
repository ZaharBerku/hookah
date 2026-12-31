"use strict";

const { DomUtils, Parser, parseDOM } = require("htmlparser2");
const { ParseError, attribute, hasClass, openingTags, stripNonContent, textOf } = require("../html");
const { fieldValue, productImages, sectionBetween, variantOptions } = require("./kalyanchik-page");
const { readVariantTable } = require("./kalyanchik-variants");

const NAME = "kalyanchik-opt";
const HOST = "opt.kalyanchik.ua";
const BASE_URL = `https://${HOST}/`;
const STOCK_LABELS = { Купить: true, Продано: false };
const MANUFACTURER_LABEL = "Производитель";
const BRAND_MENU_LABEL = "По брендам";
const PRICE_LABEL = "Цена РРЦ:";
const MODEL_LABEL = "Модель:";
const TITLE_SUFFIX = /\s+оптом(?:\s*-\s*\S*)?$/i;
const GENERIC_BRAND_SUFFIX = /\s(hookah|bowls)$/;
const MIN_ALIAS_LENGTH = 4;
const UKRAINIAN_PATH = /^\/uk(?:\/|$)/i;
const DEALER_LOGIN_URL = new URL("login/", BASE_URL).href;
const DEALER_LOGIN_PATH = /^\/(?:simple)?login\/?$/i;
const DEALER_LOGIN_ROUTE = /^account\/(?:simple)?login$/i;
const DEALER_LOGOUT_PATH = /^\/logout\/?$/i;
const CATALOG_LIST_ID = "catalog-list";
const CARD_CLASS = "productions-slider__card";
const CARD_PRICE_CLASS = "prod-price__opt";
const DEALER_PRICE_CLASS = "opt-price--close";
const CARD_OPTIONS_CLASS = "options-category";
const DEALER_EMAIL_FIELD = /^(email|login|username)$/i;
const GUEST_BUY_CLASS = "modal-login";
const STRUCK_CLASS = /(?:^|[\s_-])(?:old|strike|strikethrough|through|line-through|crossed)(?=$|[\s_-])/i;
const PRICE_NUMBER = /[+−-]?(?:\d{1,2}(?:[ \u00a0\u2009\u202f]\d{3}(?!\d))+|\d+)(?:[.,]\d+)?/g;
const DEALER_PRICE = new RegExp(`^Ваша\\s+ц[еі]на(?:\\s*:\\s*|\\s+)${PRICE_NUMBER.source}\\s*грн\\.?$`, "iu");
const CARD_RRP_PRICE = new RegExp(`^Р[\\s\\u200b]*Р[\\s\\u200b]*Ц[\\s\\u200b]*:?[\\s\\u200b]*(${PRICE_NUMBER.source})\\s*грн\\.?$`, "iu");
const STRUCK_PRICE = new RegExp(`^${PRICE_NUMBER.source}(?:\\s*грн\\.?)?$`, "iu");
const CLOSING_TAG_END = /^[ \t\n\f\r]*>/;
const MAX_PRICE = 200000;
const MAX_DEALER_PAGES = 500;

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

const supportedUrl = (raw, base) => {
  try {
    return normalizeUrl(raw, base);
  } catch {
    return null;
  }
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

const productLink = (card) => {
  for (const tag of openingTags(card, "a")) {
    const href = attribute(tag[0], "href");
    if (href && !/^javascript:/i.test(href)) return { href, offset: tag.index };
  }
  return null;
};

const readProductLink = (markup, pageUrl) => {
  const link = productLink(markup);
  const url = link && supportedUrl(link.href, pageUrl);
  return url ? { url, externalId: externalIdFromUrl(url), offset: link.offset } : null;
};

const stockFromCard = (card, url) => {
  const button = openingTags(card, "a").find(([tag]) => hasClass(tag, "btn-buy"));
  if (!button) throw new ParseError(`product card without a buy button`, url);
  const rest = card.slice(button.index + button[0].length);
  const label = textOf(rest.slice(0, rest.search(/<\/a>|$/)));
  if (!Object.hasOwn(STOCK_LABELS, label)) throw new ParseError(`unknown stock label "${label}"`, url);
  return STOCK_LABELS[label];
};

const parseCard = (card, pageUrl) => {
  const href = productLink(card)?.href;
  if (!href) throw new ParseError("product card without a link", pageUrl);
  const url = normalizeUrl(href, pageUrl);
  const nameMatch = /<span\b[^>]*class="prod-name"[^>]*>([\s\S]*?)<\/span>/.exec(card);
  const name = nameMatch ? textOf(nameMatch[1]) : "";
  if (!name) throw new ParseError("product card without a name", url);
  const { price, invalid } = cardPrice(card);
  return {
    externalId: externalIdFromUrl(url),
    url,
    name,
    price,
    ...(invalid ? { priceInvalid: true } : {}),
  };
};

const readListing = (html, pageUrl, stripReplacement = "\n") => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty listing page", pageUrl);
  const page = stripNonContent(html, stripReplacement);
  if (!/class="catalog-block__right\b/.test(page)) throw new ParseError("not a listing page", pageUrl);
  const current = normalizeUrl(pageUrl);
  const region = sectionBetween(page, new RegExp(`<div\\b[^>]*id="${CATALOG_LIST_ID}"`), ['id="pagination"', 'class="pagination--wrap"', "</main>"]) ?? "";
  const starts = openingTags(region, "div").filter(([tag]) => hasClass(tag, CARD_CLASS));
  if (starts.length === 0) throw new ParseError("listing page has no product cards", pageUrl);
  const cards = starts.map((start, index) => region.slice(start.index, starts[index + 1]?.index ?? region.length));
  const next = openingTags(page, "a").find(([tag]) => hasClass(tag, "next-pagination"));
  const nextHref = next ? attribute(next[0], "href") : null;
  const nextUrl = nextHref ? supportedUrl(nextHref, current) : null;
  const paginationError = next && (!nextUrl || nextUrl === current)
    ? new ParseError("invalid next listing page", current)
    : null;
  return { page, current, cards, region, starts, nextUrl: paginationError ? null : nextUrl, paginationError };
};

const listingProductLinks = (html, pageUrl) => {
  // Preserve offsets so the diagnostic can identify the original anchors.
  const { page, current, cards, region, starts } = readListing(html, pageUrl, (match) => " ".repeat(match.length));
  const regionOffset = page.indexOf(region);
  return cards.flatMap((card, index) => {
    const link = readProductLink(card, current);
    const cardOffset = regionOffset + starts[index].index;
    return link ? [{ ...link, cardOffset, offset: cardOffset + link.offset }] : [];
  });
};

const parseListing = (html, pageUrl) => {
  const { page, current, cards, nextUrl, paginationError } = readListing(html, pageUrl);
  const items = [];
  const errors = [];
  const retailOnly = [];
  for (const card of cards) {
    let parsed;
    try {
      parsed = parseCard(card, current);
      items.push({ ...parsed, inStock: stockFromCard(card, parsed.url) });
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      if (parsed) retailOnly.push(parsed);
      errors.push(error);
    }
  }
  if (paginationError) errors.push(paginationError);
  return { items, nextUrl, brands: manufacturerBrands(page), errors, retailOnly };
};

const dealerUrl = (raw, base = BASE_URL) => {
  try {
    const url = new URL(raw, base);
    return url.origin === `https://${HOST}` && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
};

const findLoginForm = (page) => {
  for (const [, tag, body] of page.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form\s*>/gi)) {
    const inputs = openingTags(body, "input")
      .map(([input]) => ({
        type: (attribute(input, "type") ?? "text").toLowerCase(),
        name: attribute(input, "name"),
        value: attribute(input, "value") ?? "",
      }))
      .filter((input) => input.name);
    const password = inputs.find((input) => input.type === "password");
    const email = inputs.find((input) => input.type === "email" || (input.type === "text" && DEALER_EMAIL_FIELD.test(input.name)));
    if (password && email) return { tag, inputs, email: email.name, password: password.name };
  }
  return null;
};

const dealerWarning = (code, message, detail) => ({ code, message, ...(detail ? { detail } : {}) });

const loginDealer = async (fetchText, email, password) => {
  const login = await fetchText(DEALER_LOGIN_URL);
  const page = stripNonContent(login.text);
  const form = findLoginForm(page);
  const pageUrl = dealerUrl(login.url ?? DEALER_LOGIN_URL);
  if (!form || !pageUrl || attribute(form.tag, "method")?.toLowerCase() !== "post") return false;
  const baseTag = openingTags(page, "base")[0]?.[0];
  const baseHref = baseTag ? attribute(baseTag, "href") : null;
  const base = new URL(baseHref || pageUrl, pageUrl);
  const action = attribute(form.tag, "action")?.trim();
  const target = action ? dealerUrl(action, base) : pageUrl;
  if (!target) return false;
  const loginRoute = ["/", "/index.php"].includes(target.pathname) && DEALER_LOGIN_ROUTE.test(target.searchParams.get("route") ?? "");
  if (!loginRoute && !DEALER_LOGIN_PATH.test(target.pathname)) return false;
  const hidden = Object.fromEntries(form.inputs.filter((input) => input.type === "hidden").map(({ name, value }) => [name, value]));
  const response = await fetchText(target.href, { form: { ...hidden, [form.email]: email, [form.password]: password }, retries: 0 });
  return Boolean(dealerUrl(response.url ?? target.href) && !findLoginForm(stripNonContent(response.text)));
};

const hasDealerSession = (page, current) =>
  openingTags(page, "a").some(([tag]) => {
    const href = attribute(tag, "href");
    const url = href && dealerUrl(href, current);
    return url && (DEALER_LOGOUT_PATH.test(url.pathname) || url.searchParams.get("route") === "account/logout");
  });

const isStruck = (node) =>
  ["s", "del", "strike"].includes(node.name) ||
  STRUCK_CLASS.test(node.attribs?.class ?? "") ||
  /text-decoration(?:-line)?\s*:[^;]*\bline-through\b/i.test(node.attribs?.style ?? "");

const nodeHasClass = (node, className) => node.attribs?.class?.split(/\s+/).includes(className);

const priceBlocks = (nodes) => nodes.flatMap((node) => {
  if (isStruck(node)) return [];
  if (nodeHasClass(node, CARD_PRICE_CLASS)) return [node];
  return priceBlocks(node.children ?? []);
});

const priceTextOf = (node, options = {}) => {
  if (!options.includeStruck && isStruck(node)) return "";
  if (node.type === "text") return node.data;
  return (node.children ?? []).map((child) => priceTextOf(child, options)).join("\n");
};

const singlePrice = (priceText) => {
  const [number, extra] = priceText.matchAll(PRICE_NUMBER);
  if (!number || extra) return null;
  const prefix = priceText.slice(0, number.index).trimEnd();
  const suffix = priceText.slice(number.index + number[0].length).trimStart();
  if (/[+−-]$/.test(prefix) || suffix.startsWith("%")) return null;
  const value = Number(number[0].replace(/\s/g, "").replace(",", "."));
  return value > 0 && value <= MAX_PRICE ? value : null;
};

const dealerCardAmounts = (root) => {
  const invalid = { price: null, rrp: null, rrpInvalid: true };
  const options = DomUtils.findAll((node) => nodeHasClass(node, CARD_OPTIONS_CLASS), root.children ?? []);
  for (const node of options) DomUtils.removeElement(node);

  const blocks = priceBlocks([root]);
  if (blocks.length !== 1) return invalid;
  const [block] = blocks;

  const spans = DomUtils.findAll((node) => node.name === "span" && nodeHasClass(node, DEALER_PRICE_CLASS), block.children ?? []);
  if (spans.length > 1) return invalid;
  const [span] = spans;
  const isControl = (node) =>
    node.name === "button" ||
    ["btn-buy", "btn-opt", "btn--wrap", GUEST_BUY_CLASS].some((className) => nodeHasClass(node, className));
  const controlsInSpan = new Set(DomUtils.findAll(isControl, span?.children ?? []));
  for (const node of DomUtils.findAll(isControl, block.children ?? [])) {
    if (!controlsInSpan.has(node)) DomUtils.removeElement(node);
  }

  const struck = DomUtils.findAll(isStruck, block.children ?? []);
  if (struck.some((node) => !STRUCK_PRICE.test(priceTextOf(node, { includeStruck: true }).trim()))) return invalid;
  for (const node of struck) DomUtils.removeElement(node);

  let price = null;
  if (span) {
    if (!DomUtils.findOne((node) => node === span, block.children ?? [])) return invalid;
    if (!DEALER_PRICE.test(DomUtils.textContent(span).trim())) return invalid;
    price = singlePrice(priceTextOf(span));
    if (price === null) return invalid;
    DomUtils.removeElement(span);
  }
  const amount = CARD_RRP_PRICE.exec(priceTextOf(block).trim())?.[1];
  const rrp = amount ? singlePrice(amount) : null;
  if (rrp === null) return invalid;
  return { price, rrp };
};

const dealerCardPrice = (root, openRow) => {
  const variants = readVariantTable(root, openRow);
  return { ...dealerCardAmounts(root), variants };
};

const cardPrice = (card, { dealer = false, openRow = null } = {}) => {
  // Rewriting </p> closes the guest price span but would cut off the nested dealer price.
  const markup = dealer ? card : card.replace(
    /(<span\b[^>]*>)([^<]*)<\/p\s*>/gi,
    (match, tag, value) => hasClass(tag, CARD_PRICE_CLASS) ? `${tag}${value}</span>` : match
  );
  const [root] = parseDOM(markup);
  if (!root) return { price: null, ...(dealer ? { rrp: null, variants: readVariantTable(null) } : {}) };
  if (dealer) return dealerCardPrice(root, openRow);
  const blocks = priceBlocks([root]);
  const price = blocks.length === 1 ? singlePrice(priceTextOf(blocks[0])) : null;
  const hasPrice = DomUtils.findOne((node) => nodeHasClass(node, CARD_PRICE_CLASS), [root]);
  return { price, invalid: price === null && Boolean(hasPrice) };
};

// The parser closes what is still open when its input ends and reports a closing tag at the space after its name, so a card
// is whole, and a cell of the table row left open counts in `openRow`, only when its own closing tag was written up to its bracket.
const cardExtent = (card) => {
  const open = [];
  let whole = null;
  const parser = new Parser({
    onopentag: (name) => {
      open.push({ name, closed: 0 });
    },
    onclosetag: () => {
      const ended = open.pop();
      const row = open[open.length - 1];
      if (!row) whole ??= CLOSING_TAG_END.test(card.slice(parser.endIndex));
      if (row?.name !== "tr" || row.closed === null || !["td", "th"].includes(ended?.name)) return;
      const own = card.startsWith("</", card.lastIndexOf("<", parser.endIndex)) && CLOSING_TAG_END.test(card.slice(parser.endIndex));
      row.closed = own ? row.closed + 1 : null;
    },
  });
  parser.write(card);
  const row = whole === null ? open.find(({ name }) => name === "tr") : null;
  return { whole: whole === true, openRow: row ? { closed: row.closed } : null };
};

const readDealerListing = (html, pageUrl, listingUrl) => {
  const page = stripNonContent(html, "\n");
  if (!hasDealerSession(page, pageUrl)) return null;
  const { cards, current, nextUrl, paginationError } = readListing(page, pageUrl);
  const costs = [];
  let incomplete = Boolean(paginationError);
  for (const card of cards) {
    const { whole, openRow } = cardExtent(card);
    const { price, rrp, rrpInvalid, variants } = cardPrice(card, { dealer: true, openRow });
    const product = readProductLink(card, current);
    const guestCard = openingTags(card, "a").some(([tag]) => hasClass(tag, GUEST_BUY_CLASS));
    const cost = guestCard ? null : price;
    if (!product || cost === null) incomplete = true;
    if (product) costs.push({
      externalId: product.externalId,
      url: product.url,
      price: cost,
      rrp,
      listingUrl,
      ...(guestCard ? {} : { variants }),
      ...(whole ? {} : { truncated: true }),
      ...(rrpInvalid ? { rrpInvalid } : {}),
    });
  }
  return { costs, nextUrl, incomplete };
};

const loadCosts = async ({ fetchText, listingUrls, env = process.env }) => {
  const email = env.KALYANCHIK_DEALER_LOGIN;
  const password = env.KALYANCHIK_DEALER_PASSWORD;
  if (!email || !password) return { costs: null, warning: null };

  const loginFailed = (detail) => ({
    costs: null,
    warning: dealerWarning("dealer-login-failed", "the Kalyanchik dealer login could not be verified", detail),
  });
  try {
    if (!(await loginDealer(fetchText, email, password))) return loginFailed();
  } catch (error) {
    return loginFailed(Number.isInteger(error?.status) ? `HTTP ${error.status}` : null);
  }

  const costs = [];
  const incompleteUrls = new Set();
  let authenticated = false;
  let sessionMissing = false;
  for (const listingUrl of new Set(listingUrls)) {
    const visited = new Set();
    try {
      let url = normalizeUrl(listingUrl);
      while (url) {
        if (visited.has(url) || visited.size >= MAX_DEALER_PAGES) {
          incompleteUrls.add(withoutCredentials(listingUrl));
          break;
        }
        visited.add(url);
        const response = await fetchText(url);
        const listing = readDealerListing(response.text, response.url ?? url, withoutCredentials(listingUrl));
        if (!listing) {
          sessionMissing = true;
          incompleteUrls.add(withoutCredentials(listingUrl));
          break;
        }
        authenticated = true;
        if (listing.incomplete) incompleteUrls.add(withoutCredentials(listingUrl));
        for (const cost of listing.costs) costs.push(cost);
        url = listing.nextUrl;
      }
    } catch {
      incompleteUrls.add(withoutCredentials(listingUrl));
    }
  }
  if (sessionMissing && !authenticated) return loginFailed();
  return {
    costs,
    warning: null,
    incompleteUrls,
  };
};

const parseProduct = (html, pageUrl, { brands, requestUrl } = {}) => {
  if (typeof html !== "string" || html.trim() === "") throw new ParseError("empty product page", pageUrl);
  const page = stripNonContent(html, "\n");
  const info = sectionBetween(page, /<div class="one-card__info"/, ['class="one-card__tabs', "</main>"]);
  if (!info) throw new ParseError("not a product page", pageUrl);

  const idInput = openingTags(info, "input").find(([tag]) => attribute(tag, "name") === "product_id");
  const externalId = idInput ? attribute(idInput[0], "value") : null;
  if (!externalId || !/^\d+$/.test(externalId)) throw new ParseError("product page without a product id", pageUrl);

  const title = /<h1\b[^>]*class="one-card__title"[^>]*>([\s\S]*?)<\/h1>/.exec(info);
  const name = title ? textOf(title[1]).replace(TITLE_SUFFIX, "") : "";
  if (!name) throw new ParseError("product page without a name", pageUrl);

  const nodes = parseDOM(info);
  const isRetailLabel = (node) => node.name === "span" && DomUtils.textContent(node).trim() === PRICE_LABEL;
  if (!DomUtils.findOne(isRetailLabel, nodes)) throw new ParseError("product page without a recommended retail price", pageUrl);
  for (const struck of DomUtils.findAll(isStruck, nodes)) DomUtils.removeElement(struck);

  const labels = DomUtils.findAll(isRetailLabel, nodes);
  let price = null;
  if (labels.length === 1) {
    const [label] = labels;
    const siblings = label.parent.children;
    const values = siblings.slice(siblings.indexOf(label) + 1);
    if (values.some((node) => node.name === "span")) price = singlePrice(values.map(priceTextOf).join("\n"));
  }

  const available = openingTags(info, "span").map(([tag]) => tag);
  let inStock;
  if (available.some((tag) => hasClass(tag, "one-card__available"))) inStock = true;
  else if (available.some((tag) => hasClass(tag, "one-card__not-available"))) inStock = false;
  else throw new ParseError("product page without a stock status", pageUrl);

  const canonicalTag = openingTags(page, "link").find(([tag]) => attribute(tag, "rel") === "canonical");
  const canonical = canonicalTag ? attribute(canonicalTag[0], "href") : null;
  const responseUrl = requestUrl ? supportedUrl(pageUrl) : null;
  const url = requestUrl
    ? (canonical && supportedUrl(canonical, pageUrl)) || responseUrl || requestUrl
    : normalizeUrl(canonical || pageUrl, pageUrl);
  const knownBrands = Array.isArray(brands) && brands.length > 0 ? brands : menuBrands(page);

  return {
    externalId,
    url,
    ...(requestUrl ? { responseUrl } : {}),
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
  CARD_CLASS,
  CATALOG_LIST_ID,
  name: NAME,
  hasOptions: true,
  baseUrl: BASE_URL,
  normalizeUrl,
  externalIdFromUrl,
  detectBrand,
  parseListing,
  listingProductLinks,
  readProductLink,
  parseProduct,
  dealerUrl,
  hasDealerSession,
  loginDealer,
  readDealerListing,
  loadCosts,
};
