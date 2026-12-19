"use strict";

const { REASON, STATUS, STATUS_BY_EMOJI } = require("./texts");

const REMOVE_CLIENT = "➖";
const RESTORE = "➕";
const REMOVE_SUPPLIER = "🚫";
const VARIATION_SELECTOR = "\uFE0F";
const MAX_POSITIONS = 20;

const KEYCAP = /([0-9])\uFE0F?\u20E3/g;
const KEYCAP_TEN = /\u{1F51F}/gu;
const UNICODE_DIGIT = /\p{Nd}/gu;
const SINGLE_DIGIT = /^\p{Nd}$/u;
const POSITION = /^[\s,]*[№#]?(\d+)/;
const QUANTITY = /^\s*[xXхХ×*]\s*(\d+)/;
const URL_TOKEN = /^https?:\/\/\S+/i;
const LINK_QUANTITY = /^\s+[xXхХ×*]\s*(\S+)/;
const STOREFRONT_HOSTS = new Set(["hookahstore.com.ua", "www.hookahstore.com.ua"]);

// Unicode keeps every decimal digit set as a run of ten code points from 0 to 9,
// so a digit's value is its distance from the start of its run.
const asciiDigit = (char) => {
  let code = char.codePointAt(0);
  let offset = 0;
  while (SINGLE_DIGIT.test(String.fromCodePoint(code - 1))) {
    code -= 1;
    offset += 1;
  }
  return String(offset % 10);
};

const normalizeDigits = (text) =>
  text.replace(KEYCAP, "$1").replace(KEYCAP_TEN, "10").replace(UNICODE_DIGIT, asciiDigit);

function parseLines(rest) {
  const lines = [];
  let remaining = rest;
  for (;;) {
    const positionMatch = POSITION.exec(remaining);
    if (!positionMatch) break;
    const position = Number(positionMatch[1]);
    if (!Number.isSafeInteger(position)) return [];
    if (position === 0) break;
    remaining = remaining.slice(positionMatch[0].length);
    let quantity = null;
    const quantityMatch = QUANTITY.exec(remaining);
    if (quantityMatch) {
      remaining = remaining.slice(quantityMatch[0].length);
      quantity = Number(quantityMatch[1]);
      if (quantityMatch[1].length > 2 || quantity === 0) return [];
    }
    lines.push({ position, quantity });
  }
  return lines.length > MAX_POSITIONS ? [] : lines;
}

function productOf(url) {
  try {
    const link = new URL(url);
    if (!STOREFRONT_HOSTS.has(link.hostname) || link.port || link.username || link.password) return null;
    const compositeId = decodeURIComponent(link.pathname.replace(/\/+$/, "").split("/").at(-1));
    const match = /^(\d+)(?:-[^/\s]+)?$/.exec(compositeId);
    const odId = Number(match?.[1]);
    return Number.isSafeInteger(odId) && odId > 0 && odId <= 2147483647
      ? { compositeId, odId }
      : null;
  } catch {
    return null;
  }
}

function parseProductLinks(rest) {
  const lines = [];
  let remaining = rest.trim();
  while (remaining) {
    const urlMatch = URL_TOKEN.exec(remaining);
    const product = urlMatch && productOf(urlMatch[0]);
    if (!product || lines.length === MAX_POSITIONS) return [];
    remaining = remaining.slice(urlMatch[0].length);
    const quantityMatch = LINK_QUANTITY.exec(remaining);
    let quantity = 1;
    if (quantityMatch) {
      const digits = normalizeDigits(quantityMatch[1]);
      if (!/^\d{1,2}$/.test(digits) || Number(digits) === 0) return [];
      quantity = Number(digits);
      remaining = remaining.slice(quantityMatch[0].length);
    }
    lines.push({ ...product, quantity });
    remaining = remaining.trimStart();
  }
  return lines;
}

function parseComment(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trimStart();
  const emoji = [REMOVE_CLIENT, RESTORE, REMOVE_SUPPLIER, ...Object.keys(STATUS_BY_EMOJI)].find((candidate) =>
    trimmed.startsWith(candidate)
  );
  if (!emoji) return null;
  let rest = trimmed.slice(emoji.length);
  if (rest.startsWith(VARIATION_SELECTOR)) rest = rest.slice(VARIATION_SELECTOR.length);

  if (emoji in STATUS_BY_EMOJI) {
    const status = STATUS_BY_EMOJI[emoji];
    const cancelReason = status === STATUS.cancelled ? REASON.clientRefused : null;
    return { type: "status", status, cancelReason };
  }

  if (emoji === RESTORE && /https?:\/\//i.test(rest)) {
    return { type: "items", kind: "add", lines: parseProductLinks(rest) };
  }
  const digits = normalizeDigits(rest);
  const lines = parseLines(digits);
  if (emoji === REMOVE_SUPPLIER && !/\p{N}/u.test(digits)) {
    return { type: "status", status: STATUS.cancelled, cancelReason: REASON.supplierOut };
  }
  if (emoji === RESTORE) return { type: "items", kind: "restore", reason: null, lines };
  const reason = emoji === REMOVE_SUPPLIER ? REASON.supplierOut : REASON.clientRefused;
  return { type: "items", kind: "remove", reason, lines };
}

module.exports = { parseComment };
