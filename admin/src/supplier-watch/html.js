"use strict";

class ParseError extends Error {
  constructor(message, url) {
    super(url ? `${message} (${url})` : message);
    this.name = "ParseError";
    this.code = "SUPPLIER_PARSE_ERROR";
    this.url = url ?? null;
  }
}

const scrubCredentials = (text, secrets = []) => {
  let safe = String(text).replace(/\/\/[^/?#\s@]*@/g, "//");
  for (const secret of secrets) safe = safe.replaceAll(secret, "[redacted]");
  return safe;
};

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  laquo: "«",
  raquo: "»",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  times: "×",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

const decodeEntities = (value) =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] === "#") {
      const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
  });

const stripNonContent = (html, replacement = "") =>
  html
    .replace(/<!--[\s\S]*?-->/g, replacement)
    .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, replacement);

const textOf = (fragment) =>
  decodeEntities(fragment.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

const attribute = (tag, name) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2]);
};

const hasClass = (tag, name) => (attribute(tag, "class") ?? "").split(/\s+/).includes(name);

const openingTags = (html, tagName) => [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, "gi"))];

const parsePrice = (text) => {
  const match = /(\d[\d\s]*(?:[.,]\d+)?)/.exec(text ?? "");
  if (!match) return null;
  const value = Number(match[1].replace(/\s+/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0 ? value : null;
};

module.exports = { ParseError, attribute, decodeEntities, hasClass, openingTags, parsePrice, scrubCredentials, stripNonContent, textOf };
