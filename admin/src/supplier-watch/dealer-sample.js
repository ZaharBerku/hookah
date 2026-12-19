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
const HTML_TAGS = new Set((
  "a abbr address area article aside audio b bdi bdo blockquote body br button caption cite code col colgroup " +
  "data datalist dd del details dfn dialog div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 " +
  "head header hgroup hr html i img ins kbd label legend li link main map mark menu meta meter nav ol optgroup " +
  "option p picture pre progress q rp rt ruby s samp section select slot small source span strike strong sub " +
  "summary sup table tbody td textarea tfoot th thead time title tr track u ul var video wbr"
).split(" "));
const STRONG_PRIVATE_TOKENS = new Set([
  "balance", "debt", "borg", "борг", "credit", "account", "order", "orders", "cart", "minicart", "basket",
  "checkout", "phone", "address", "email", "manager", "profile", "cabinet", "invoice",
  "долг", "баланс", "замовлення", "заказ", "рахунок", "счет", "счёт", "телефон",
  "адреса", "адрес", "менеджер", "кабінет", "кабинет",
]);
const ORDER_TOKENS = new Set(["order", "orders", "замовлення", "заказ"]);
const ORDER_WORD = String.raw`(?:orders?|замовлення|заказ)(?![\p{L}\p{N}])`;
const ORDER_NOUN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:` +
  String.raw`(?:your|my|recent|ваш[еаі]?|мой|моя|моє)\s+${ORDER_WORD}|` +
  String.raw`${ORDER_WORD}\s*(?:[:#№]|\d|(?:number|id|total|history|details|status|номер|сума|сумма|статус)(?![\p{L}\p{N}]))` +
  ")", "iu"
);
const STOCK_ORDER = /(?<![\p{L}\p{N}])(?:під\s+замовлення|под\s+заказ)(?![\p{L}\p{N}])/giu;
const CART_TEXT_TOKEN = /^(?:cart|basket|(?:кошик|корзин)\p{L}*)$/u;
const CART_WORD = String.raw`(?:cart|basket|(?:кошик|корзин)\p{L}*)(?![\p{L}\p{N}])`;
const CART_CONTEXT = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:` +
  String.raw`(?:your|my|our|in|ваш[аеиі]?|наш[аеиі]?|мій|моя|моє|мой|мои|[ув]|во)\s+${CART_WORD}|` +
  String.raw`${CART_WORD}\s*(?:[:#№]|\p{Nd})` +
  ")", "iu"
);
const CART_ACTION = /^(?:add\s+to\s+(?:cart|basket)|(?:додати\s+)?[ву]\s+кошик|(?:добавить\s+)?в\s+корзину)$/iu;
const LOCAL_PRIVATE_TEXT_TAGS = new Set(["li", "td", "th", "dd", "dt", "p", "span"]);
const VALUE_LABEL_TAGS = new Set(["th", "dt"]);
const TABLE_GROUP_TAGS = new Set(["thead", "tbody", "tfoot"]);
const WEAK_PRIVATE_TOKENS = new Set(["customer", "user", "client", "logged"]);
const LAYOUT_PRIVATE_TOKENS = new Set(["header", "footer", "aside", "menu", "nav", "sidebar"]);
const PRICE_TOKENS = new Set(["price", "cost", "opt"]);
const PRICE_CLASS = /(?:^|[-_])(?:price|cost)(?:$|[-_])|^opt(?:(?:__|--)[a-z0-9]+(?:-[a-z0-9]+)*){0,2}$/i;
const ALLOWED_IDS = new Set(["content", "main", "product-list", "products", "catalog"]);
const SECTION_TAGS = new Set(["article", "aside", "details", "section", "summary"]);
const LABEL_TAGS = new Set(["b", "em", "i", "label", "p", "small", "span", "strong", "h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCK_TAGS = new Set((
  "address article aside blockquote caption dd details dialog div dl dt fieldset figcaption figure footer form " +
  "h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul"
).split(" "));
const PRIVATE_ROLE = /^(?:banner|complementary|contentinfo|navigation)$/i;
const LAYOUT_TAGS = new Set(["header", "footer", "aside", "nav", "menu"]);
const CONTAINER_TAGS = new Set(["div", "article", "section", "ul", "ol", "table", "tbody"]);
const STRUCTURAL_TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i;
const UNIT = String.raw`(?:грн\.?|₴|uah|шт\.?)`;
const PRICE = String.raw`(?<![\p{L}\p{N}+−-])(?<!\d\s)(?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})|\d{1,6})(?:[.,]\d{1,2})?\s*${UNIT}(?![\p{L}\p{N}])`;
const WORDS = String.raw`(?<![\p{L}\p{N}])(?:ціна|цена|price|опт|оптова|оптовая|wholesale|ррц|роздріб|роздрібна|розничная|retail|для\s+вас|ваша|your|дилер|дилерська|дилерская|dealer|закуп|закупівельна|закупочная|стара|старая|нова|новая|знижка|скидка|пдв|ндс|від|${UNIT})(?![\p{L}\p{N}]):?`;
const PERCENT = String.raw`(?<![\p{L}\p{N}.,+−-])[+−-]?\d{1,3}(?:[.,]\d{1,2})?\s*%`;
const TEXT_PART = new RegExp(`${PRICE}|${WORDS}|%`, "giu");
const PRICE_PART = new RegExp(`${PRICE}|${WORDS}|${PERCENT}|%`, "giu");
const PRICE_TEXT = new RegExp(PRICE, "iu");
const BARE_AMOUNT = /^(?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})|\d{1,6})(?:[.,]\d{1,2})?$/u;
const UNIT_TEXT = new RegExp(`^${UNIT}$`, "iu");
const PRICE_KEY = /(?:^|[^\w$-])(?:(["'])(?:price|cost|opt)\1|(?:price|cost|opt))\s*[:=]/i;
const SENSITIVE = /^sid$|cookie|csrf|xsrf|sess(?:ion|id)|token|authorization|password|login|email|secret/i;
const EMAIL = /[\p{L}\p{N}_.+-]{1,64}@[\p{L}\p{N}_.-]{1,253}\.\p{L}{2,63}/gu;
const PHONE = /\+?(?:\p{Nd}[\s()./\p{Pd}]*){8,}\p{Nd}/gu;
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
  .replace(PHONE, "[redacted]")
  .replace(/\bBearer\s+[\w.~+/-]+=*/gi, "[redacted]");

const classesOf = (node) => (node.attribs?.class ?? "").split(/\s+/);
const hasClass = (node, name) => classesOf(node).includes(name);
const splitTokens = (value) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tokensOf = (node, inKnownCard = false) => {
  const classes = classesOf(node).filter((name) => !inKnownCard || name.toLowerCase() !== "add-to-cart");
  return splitTokens(`${classes.join(" ")} ${node.attribs.id ?? ""}`);
};
const isPriceBlock = (node) => node.attribs.itemprop === "price" ||
  classesOf(node).some((token) => PRICE_CLASS.test(token));
const isPageWrapper = (node) => ["html", "body", "main"].includes(node.name) ||
  ALLOWED_IDS.has(node.attribs.id) || hasClass(node, "page");
const isCatalogRoot = (node) => isPageWrapper(node) ||
  hasClass(node, "catalog-block__right") || node.attribs.id === adapter.CATALOG_LIST_ID;

const allowsCartText = (node) => {
  for (let parent = node; DomUtils.isTag(parent); parent = parent.parent) {
    if (/^h[1-6]$/.test(parent.name) || parent.name === "a" ||
      classesOf(parent).some((name) => /(?:^|[-_])breadcrumbs?(?:$|[-_])|^(?:prod-name|product-title)$/.test(name))) return false;
  }
  return true;
};

const privateTextTokens = (value, inKnownCard, allowCart) => {
  const text = value.replace(STOCK_ORDER, " ");
  return splitTokens(text).filter((token) => {
    if (CART_TEXT_TOKEN.test(token)) return allowCart && CART_CONTEXT.test(text) && !CART_ACTION.test(text.trim());
    return STRONG_PRIVATE_TOKENS.has(token) &&
      (!inKnownCard || !ORDER_TOKENS.has(token) || ORDER_NOUN.test(text));
  });
};

const ownedPrivateText = (node, inKnownCard, keepPrivateValues, depth = MAX_SAMPLE_DEPTH) => {
  const tokens = [];
  const sources = [];
  let hasDigits = false;
  for (const child of node.children) {
    if (child.type === "text") {
      const matches = privateTextTokens(child.data, inKnownCard, allowsCartText(node));
      if (matches.length) {
        tokens.push(...matches);
        sources.push(child);
      }
      hasDigits ||= /\p{Nd}/u.test(child.data);
    } else if (depth && LABEL_TAGS.has(child.name)) {
      const nested = ownedPrivateText(child, inKnownCard, keepPrivateValues, depth - 1);
      // Let nested labels with their own values be masked independently.
      if (!keepPrivateValues && LOCAL_PRIVATE_TEXT_TAGS.has(child.name) && nested.hasDigits && nested.tokens.length) continue;
      tokens.push(...nested.tokens);
      if (nested.tokens.length) sources.push(child);
      hasDigits ||= nested.hasDigits;
    }
  }
  return { tokens, sources, hasDigits };
};

const linkUrl = (node, pageUrl) =>
  node.name === "a" && node.attribs.href ? adapter.dealerUrl(node.attribs.href, pageUrl) : null;

const openCartProductId = (url) => {
  if (url?.pathname !== "/index.php") return null;
  const routes = url.searchParams.getAll("route");
  const ids = url.searchParams.getAll("product_id");
  return routes.length === 1 && routes[0] === "product/product" && ids.length === 1 && /^\d+$/.test(ids[0])
    ? ids[0] : null;
};

const openCartProductPath = (id) => `/index.php?route=product/product&product_id=${id}`;

const privateTokens = (node, url = null, inKnownCard = false) => {
  const tokens = tokensOf(node, inKnownCard);
  if (node.name === "address") tokens.push("address");
  const hrefTokens = url ? splitTokens(url.pathname + " " + (url.searchParams.get("route") ?? "")) : [];
  const structural = [...tokens, ...hrefTokens].filter((token) => STRONG_PRIVATE_TOKENS.has(token));
  if (structural.length) return { strong: true, tokens: structural };

  const privateText = !isPageWrapper(node) &&
    (CONTAINER_TAGS.has(node.name) || SECTION_TAGS.has(node.name) || LOCAL_PRIVATE_TEXT_TAGS.has(node.name) || isPriceBlock(node))
    ? ownedPrivateText(node, inKnownCard, VALUE_LABEL_TAGS.has(node.name)) : null;
  if (privateText?.tokens.length) {
    return { strong: true, textOnly: true, tokens: privateText.tokens, sources: privateText.sources };
  }

  const cardHeader = hasClass(node, "card-header");
  if (LAYOUT_TAGS.has(node.name)) tokens.push(node.name);
  if (PRIVATE_ROLE.test(node.attribs.role ?? "")) tokens.push("nav");
  return {
    strong: false,
    tokens: tokens.filter((token) =>
      LAYOUT_PRIVATE_TOKENS.has(token) && !(token === "header" && cardHeader) ||
      WEAK_PRIVATE_TOKENS.has(token) && !isPriceBlock(node)
    ),
  };
};

const maskDigits = (value) => value.replace(/\d+/g, "#");
const structureAttributes = (node, secrets) => {
  const classes = classesOf(node)
    .filter((token) => STRUCTURAL_TOKEN.test(token) && scrubText(token, secrets) === token)
    .map(maskDigits);
  const attribs = {};
  if (classes.length) attribs.class = classes.join(" ");
  const { id } = node.attribs;
  if (ALLOWED_IDS.has(id) && scrubText(id, secrets) === id) attribs.id = id;
  return attribs;
};

const safeHref = (product, secrets) => {
  if (!product) return null;
  const url = new URL(product.url);
  const id = openCartProductId(url);
  const path = id ? openCartProductPath(id) : url.pathname;
  if (scrubCredentials(path, secrets) !== path) return null;
  if (id) return path;
  if (!/^\/(?!\/)[a-z0-9_./~-]*$/i.test(path)) return null;
  const prefix = product.externalId ? `/${product.externalId}` : "";
  return prefix + maskDigits(path.slice(prefix.length));
};

const privateTableValues = (rows, labels, values) => {
  const columns = [];
  let group;
  let occupiedUntil = [];
  let privateRowUntil = 0;
  let rowTokens;
  rows.forEach((row, rowIndex) => {
    if (group !== row.parent) {
      group = row.parent;
      occupiedUntil = [];
      privateRowUntil = rowIndex;
    }
    const cells = row.children.filter((node) => node.name === "th" || node.name === "td");
    const headerRow = group.name === "thead" || cells.every((node) => node.name === "th");
    const isColumnHeader = (cell) => /^(?:col|colgroup)$/i.test(cell.attribs.scope ?? "") ||
      (headerRow && !/^(?:row|rowgroup)$/i.test(cell.attribs.scope ?? ""));
    for (const cell of cells) {
      if (!labels.has(cell) || isColumnHeader(cell)) continue;
      const end = rowIndex + rowSpan(cell, rows.length);
      if (end <= privateRowUntil) continue;
      privateRowUntil = end;
      rowTokens = labels.get(cell);
    }
    let column = 0;
    for (const cell of cells) {
      while (occupiedUntil[column] > rowIndex) column += 1;
      const width = Math.max(1, Math.min(1000, Number.parseInt(cell.attribs.colspan, 10) || 1));
      const height = rowSpan(cell, rows.length);
      const tokens = isColumnHeader(cell) ? labels.get(cell) : null;
      if (cell.name === "td") {
        const paired = (rowIndex < privateRowUntil ? rowTokens : null) ??
          columns.slice(column, column + width).find((header) => header && header.rowIndex < rowIndex)?.tokens;
        if (paired) values.set(cell, paired);
      }
      for (const end = column + width; column < end; column += 1) {
        occupiedUntil[column] = rowIndex + height;
        if (tokens) columns[column] = { tokens, rowIndex };
      }
    }
  });
};

const rowSpan = (cell, rowCount) => cell.attribs.rowspan === "0"
  ? rowCount : Math.max(1, Number.parseInt(cell.attribs.rowspan, 10) || 1);

const tableRows = (table) => table.children.flatMap((node) => TABLE_GROUP_TAGS.has(node.name) ? node.children : [node])
  .filter((node) => node.name === "tr");

const privateLabelValues = (node, inKnownCard, values) => {
  if (node.name === "table") {
    const labels = new Map();
    const rows = tableRows(node);
    for (const row of rows) {
      for (const label of row.children.filter((cell) => cell.name === "th")) {
        const { strong, tokens } = privateTokens(label, null, inKnownCard);
        if (strong) labels.set(label, tokens);
      }
    }
    if (labels.size) privateTableValues(rows, labels, values);
  } else if (node.name === "dl") {
    let tokens;
    let hasValues = false;
    const entries = node.children.flatMap((child) => child.name === "div" ? child.children : [child]);
    for (const entry of entries) {
      if (entry.name === "dt") {
        if (hasValues) tokens = null;
        hasValues = false;
        const label = privateTokens(entry, null, inKnownCard);
        if (label.strong) tokens = label.tokens;
      } else if (entry.name === "dd") {
        hasValues = true;
        if (tokens) values.set(entry, tokens);
      }
    }
  }
};

const omitPrivateLabelSiblings = (node, sources, tokens, index) => {
  const labels = new Set(sources);
  let omitSiblings = false;
  for (const child of node.children) {
    const isTag = DomUtils.isTag(child);
    if (labels.has(child)) omitSiblings = true;
    else if (isTag && (BLOCK_TAGS.has(child.name) || isPriceBlock(child))) omitSiblings = false;
    if (omitSiblings && (isTag || child.type === "text" && child.data.trim())) {
      index.set(child, { omitted: tokens });
    }
  }
};

const indexMarkup = (nodes, html, pageUrl, secrets) => {
  let listingLinks = [];
  try {
    listingLinks = adapter.listingProductLinks(html, pageUrl);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
  }
  const linksByOffset = new Map(listingLinks.map((link) => [link.offset, link]));
  const cardOffsets = new Set(listingLinks.map(({ cardOffset }) => cardOffset));
  const index = new Map();
  const pairedValues = new Map();
  const indexNode = (node, depth, inKnownCard = false) => {
    if (depth < 0 || index.get(node)?.omitted || !DomUtils.isTag(node) || !HTML_TAGS.has(node.name)) return null;
    const knownCard = cardOffsets.has(node.startIndex);
    const confirmed = inKnownCard || knownCard;
    let product = linksByOffset.get(node.startIndex) ?? null;
    const url = product ? new URL(product.url) : linkUrl(node, pageUrl);
    if (node.name === "a" && !product && !confirmed) {
      const end = html.indexOf(">", node.startIndex);
      const link = adapter.readProductLink(html.slice(node.startIndex, end + 1), pageUrl);
      if (link?.externalId) product = link;
      const id = openCartProductId(url);
      if (id) product = { url: new URL(openCartProductPath(id), url).href, externalId: id };
    }
    const pairedTokens = pairedValues.get(node);
    const { strong, textOnly, tokens, sources } = privateTokens(node, url, confirmed);
    const omit = (omitted) => {
      const info = { omitted };
      index.set(node, info);
      return info;
    };
    if (pairedTokens) return omit(pairedTokens);
    if (strong && !textOnly) {
      if (VALUE_LABEL_TAGS.has(node.name)) return omit(tokens);
      return { privateSection: SECTION_TAGS.has(node.name) || CONTAINER_TAGS.has(node.name) && !isPriceBlock(node) };
    }
    privateLabelValues(node, confirmed, pairedValues);
    if (textOnly) omitPrivateLabelSiblings(node, sources, tokens, index);
    let links = Number(Boolean(product));
    let catalog = knownCard || isCatalogRoot(node);
    let scope = catalog || Boolean(product) || isPriceBlock(node);
    let privateSection = false;
    for (const child of node.children) {
      const info = indexNode(child, depth - 1, confirmed);
      if (!info) continue;
      links += info.links ?? 0;
      catalog ||= info.catalog;
      scope ||= info.scope;
      privateSection ||= info.privateSection;
    }
    const info = { product, links, scope, catalog, knownCard, privateSection, wrapper: !strong && tokens.length > 0 };
    if (!strong && tokens.length && !scope && node.name !== "body") return null;
    index.set(node, info);
    if (textOnly) {
      if (!catalog && links < 2 && !(links === 1 && findCards(node, index, 1, secrets).length)) {
        if (LOCAL_PRIVATE_TEXT_TAGS.has(node.name)) return omit(tokens);
        index.delete(node);
        return {
          privateSection: SECTION_TAGS.has(node.name) || CONTAINER_TAGS.has(node.name) && !isPriceBlock(node) &&
            node.children.some((child) => DomUtils.isTag(child) && !LABEL_TAGS.has(child.name)),
        };
      }
    }
    return info;
  };
  for (const node of nodes) indexNode(node, MAX_SAMPLE_DEPTH);
  return index;
};

const markupChildren = (node, index) => {
  const info = index.get(node);
  if (info?.omitted) return [];
  return info?.wrapper ? node.children.filter((child) => index.get(child)?.scope) : node.children;
};

function* elements(nodes, index) {
  for (const node of nodes) {
    if (!DomUtils.isTag(node) || !index.has(node)) continue;
    yield node;
    yield* elements(markupChildren(node, index), index);
  }
}

const singleTextNode = (node) => {
  const texts = node.children.filter((child) => child.type === "text" && child.data.trim());
  return texts.length === 1 ? texts[0] : null;
};

const titleTextNode = (link, index) => {
  const isHeading = (node) => /^h[1-6]$/.test(node?.name ?? "");
  const descendants = [...elements(markupChildren(link, index), index)];
  const title = descendants.find((node) => hasClass(node, "prod-name")) ?? descendants.find(isHeading);
  if (title) return singleTextNode(title);
  if (descendants.some((node) => singleTextNode(node))) return null;
  return singleTextNode(link);
};

const normalizeLabel = (text) => text.toLowerCase().replace(/\buah\b/g, "UAH").replace(/\s+/g, " ");
const priceEvidence = (text) => PRICE_TEXT.test(text);

const sanitizeText = (value, priceBlock = false) => {
  const text = value.trim();
  if (!text) return value;
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(priceBlock ? PRICE_PART : TEXT_PART)) {
    const remaining = text.slice(end, match.index);
    if (remaining.trim()) parts.push("[text]");
    parts.push(normalizeLabel(match[0]));
    end = match.index + match[0].length;
  }
  if (text.slice(end).trim()) parts.push("[text]");
  return (value.trimStart() === value ? "" : " ") + parts.join(" ") + (value.trimEnd() === value ? "" : " ");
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

const splitPrice = (children, index, secrets, markup) => {
  const node = children[index];
  if (markup.get(node)?.omitted) return false;
  const amount = node.type === "text" ? node : markup.has(node) && node.children.length === 1 && node.children[0];
  if (amount?.type !== "text" || markup.get(amount)?.omitted || !BARE_AMOUNT.test(scrubText(amount.data, secrets).trim())) return false;
  for (let next = index + 1; next < children.length; next += 1) {
    const sibling = children[next];
    if (sibling.type === "comment" || sibling.type === "text" && !sibling.data.trim()) continue;
    if (markup.get(sibling)?.omitted) return false;
    const unit = sibling.type === "text" ? sibling :
      markup.has(sibling) && !sibling.attribs.href && sibling.children.length === 1 && sibling.children[0];
    return unit?.type === "text" && !markup.get(unit)?.omitted && UNIT_TEXT.test(scrubText(unit.data, secrets).trim());
  }
  return false;
};

const hasOtherText = (node, secrets, depth = MAX_SAMPLE_DEPTH) => node.children.some((child) => {
  if (child.type !== "text") {
    return depth > 0 && LABEL_TAGS.has(child.name) && !isPriceBlock(child) && hasOtherText(child, secrets, depth - 1);
  }
  const text = scrubText(child.data, secrets).trim();
  return !BARE_AMOUNT.test(text) && sanitizeText(text).includes("[text]");
});

const priceContext = (node, secrets, context) => {
  const ownPriceBlock = isPriceBlock(node);
  const priceBlock = context.priceBlock || ownPriceBlock;
  const mixed = context.mixed || priceBlock && hasOtherText(node, secrets);
  const tokens = tokensOf(node);
  const weakPrice = context.weakPrice || ownPriceBlock && tokens.some((token) => WEAK_PRIVATE_TOKENS.has(token));
  return {
    priceBlock,
    mixed,
    weakPrice,
    bare: ownPriceBlock && !tokens.includes("id"),
    allowPrice: context.allowPrice && (node.name !== "a" || Boolean(context.product)),
  };
};

const safePriceText = (value, secrets, { mixed, bare, allowPrice, priceBlock, weakPrice }, hasUnit) => {
  const safe = scrubText(value, secrets);
  const amount = BARE_AMOUNT.test(safe.trim());
  const barePrice = amount && (bare || hasUnit);
  const text = barePrice ? normalizeLabel(safe) : sanitizeText(safe, priceBlock);
  const maskBare = amount && (mixed || weakPrice) && !hasUnit;
  if (!allowPrice || maskBare) {
    return { data: maskBare ? "#" : maskDigits(text), price: false };
  }
  return { data: text, price: barePrice || priceEvidence(safe) };
};

const INITIAL_PRICE_CONTEXT = { priceBlock: false, mixed: false, allowPrice: true };

const sampleCard = (card, markup, secrets, limit) => {
  const sanitize = (node, title = null, context = INITIAL_PRICE_CONTEXT, hasUnit = false) => {
    const info = markup.get(node);
    if (info?.omitted) return { node: { type: "text", data: "[omitted]" }, price: false, blocks: [] };
    if (node.type === "text") {
      const { data, price } = node === title
        ? { data: scrubText(node.data, secrets).replace(/\s+/g, " ").slice(0, 240), price: false }
        : safePriceText(node.data, secrets, context, hasUnit);
      return { node: { ...node, data }, price, blocks: [] };
    }
    if (!info) return null;
    const attribs = structureAttributes(node, secrets);
    const href = safeHref(info.product, secrets);
    if (href) attribs.href = href;
    if (info.product) title = titleTextNode(node, markup);
    const priceContainer = isPriceBlock(node);
    const localContext = priceContext(node, secrets, { ...context, product: info.product });
    const source = markupChildren(node, markup);
    const children = [];
    const blocks = [];
    let price = false;
    let directPrice = false;
    for (let index = 0; index < source.length; index += 1) {
      const child = source[index];
      const paired = !info.wrapper && splitPrice(source, index, secrets, markup);
      const sample = sanitize(child, title, localContext, hasUnit || paired);
      if (!sample) continue;
      children.push(sample.node);
      if (blocks.length < MAX_PRICE_BLOCKS) blocks.push(...sample.blocks);
      price ||= sample.price;
      directPrice ||= sample.price && (paired || child.type === "text");
    }
    const safe = { ...node, attribs, children };
    const priceBlock = price && (node === card ? directPrice : priceContainer || node.name === "td" || directPrice);
    return { node: safe, price, blocks: priceBlock ? [safe] : blocks.slice(0, MAX_PRICE_BLOCKS) };
  };
  const sample = sanitize(card);
  return {
    html: boundedHtml(sample.node, secrets, limit),
    priceBlocks: sample.blocks.map((node) => boundedHtml(node, secrets, limit)),
  };
};

const catalogOutline = (root, markup, pageUrl, secrets) => {
  const lines = [];
  let bytes = 0;
  const append = (node, depth) => {
    if (!DomUtils.isTag(node) || OMIT_TAGS.has(node.name)) return true;
    const known = HTML_TAGS.has(node.name);
    const info = markup.get(node);
    const { tokens } = known && !info ? privateTokens(node, linkUrl(node, pageUrl)) : { tokens: [] };
    const omitted = info?.omitted ?? tokens;
    let entry = "[tag]";
    if (omitted.length) {
      entry = `[omitted .${[...new Set(omitted)].join(".")}]`;
    } else if (known) {
      const attribs = structureAttributes(node, secrets);
      const tag = DomUtils.getOuterHTML({ ...node, attribs, children: [] });
      entry = tag.slice(0, tag.indexOf(">") + 1);
    }
    const line = "  ".repeat(depth) + entry;
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > OUTLINE_BYTES) return false;
    lines.push(line);
    return !known || omitted.length || depth === OUTLINE_DEPTH ||
      markupChildren(node, markup).every((child) => append(child, depth + 1));
  };
  append(root, 0);
  return lines.join("\n") || null;
};

const findCards = (root, markup, maxCards, secrets) => {
  const cards = [];
  const inspect = (node, title = null, context = INITIAL_PRICE_CONTEXT, hasUnit = false) => {
    const info = markup.get(node);
    if (info?.omitted) return {};
    if (node.type === "text") {
      return { price: node !== title && safePriceText(node.data, secrets, context, hasUnit).price };
    }
    if (!info || cards.length >= maxCards) return {};
    if (info.knownCard) {
      cards.push(node);
      return { matched: true };
    }
    if (info.product) title = titleTextNode(node, markup);
    let link = info.product?.url;
    let multipleLinks = false;
    let price = false;
    let matched = false;
    const children = markupChildren(node, markup);
    const localContext = priceContext(node, secrets, { ...context, product: info.product });
    for (let index = 0; index < children.length; index += 1) {
      const paired = !info.wrapper && splitPrice(children, index, secrets, markup);
      const evidence = inspect(children[index], title, localContext, hasUnit || paired);
      multipleLinks ||= evidence.multipleLinks || Boolean(link && evidence.link && link !== evidence.link);
      link ??= evidence.link;
      price ||= evidence.price;
      matched ||= evidence.matched;
    }
    if (link && price && !multipleLinks && !matched && !info.wrapper) {
      const pageWrapper = node === root || isPageWrapper(node) ||
        children.filter((child) => SECTION_TAGS.has(child.name)).length > 1;
      if (!pageWrapper && !info.privateSection) cards.push(node);
      matched = true;
    }
    return { link, multipleLinks, price, matched };
  };
  inspect(root);
  return cards;
};

const hintCounts = (nodes, markup) => {
  const counts = { scripts: 0, dataAttributes: 0 };
  const pending = [...nodes];
  while (pending.length) {
    const node = pending.pop();
    if (node.name === "script" && !privateTokens(node).tokens.length) {
      if (node.children.some((child) => PRICE_KEY.test(child.data ?? ""))) counts.scripts += 1;
      continue;
    }
    const info = markup.get(node);
    if (!info || info.omitted) continue;
    if (!info.wrapper) {
      for (const [name, value] of Object.entries(node.attribs)) {
        if (name.startsWith("data-") && (splitTokens(name.slice(5)).some((token) => PRICE_TOKENS.has(token)) || PRICE_KEY.test(value))) {
          counts.dataAttributes += 1;
        }
      }
    }
    for (const child of markupChildren(node, markup)) pending.push(child);
  }
  return counts;
};

const sampleMarkup = (html, pageUrl, maxCards, secrets) => {
  const nodes = parseDOM(html, { withStartIndices: true });
  const markup = indexMarkup(nodes, html, pageUrl, secrets);
  const roots = [...elements(nodes, markup)];
  let container;
  for (const node of roots) {
    if (CONTAINER_TAGS.has(node.name) && markup.get(node).links > (markup.get(container)?.links ?? 0)) container = node;
  }
  const root = roots.find((node) => node.name === "main") ??
    roots.find((node) => node.attribs.id === "content") ?? container ??
    roots.find((node) => node.name === "body");
  const priceHints = hintCounts(nodes, markup);
  if (!root) return { cards: [], catalogHtml: null, priceBlocks: [], priceHints };

  const matched = findCards(root, markup, maxCards, secrets);
  const known = matched.length > 0 && matched.every((node) => markup.get(node).knownCard);
  const cards = matched.map((node) =>
    sampleCard(node, markup, secrets, markup.get(node).knownCard ? HTML_BYTES : FALLBACK_HTML_BYTES)
  );
  return {
    cards,
    catalogHtml: known ? null : catalogOutline(root, markup, pageUrl, secrets),
    priceBlocks: known ? [] : cards.flatMap(({ priceBlocks }) => priceBlocks).slice(0, MAX_PRICE_BLOCKS),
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

  const release = acquireDealerSampleLock(supplier, now());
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
