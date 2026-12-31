"use strict";

const { parseTracking } = require("../order-tracking/commands");
const { LOSS_EMOJI, PAYMENT_EMOJI, REASON, STATUS, STATUS_BY_EMOJI } = require("./texts");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY } = require("../api/order/utils/order-limits");

const REMOVE_CLIENT = "➖";
const RESTORE = "➕";
const REMOVE_SUPPLIER = "🚫";
const VARIATION_SELECTOR = /^[\uFE0E\uFE0F]/;
const MAX_POSITIONS = 20;

const KEYCAP = /([0-9])\uFE0F?\u20E3/g;
const KEYCAP_TEN = /\u{1F51F}/gu;
const UNICODE_DIGIT = /\p{Nd}/gu;
const SINGLE_DIGIT = /^\p{Nd}$/u;
const POSITION = /^[\s,]*[№#]?(\d+)/;
const QUANTITY = /^\s*[xXхХ×*]\s*(\d+)/;
const URL_TOKEN = /^https?:\/\/[^\s,;]+/i;
const LINK_QUANTITY = /^\s+[xXхХ×*]\s*([^\s,;]+)/;
const TRAILING_PUNCTUATION = /[.!?…\])}]+$/u;
const STOREFRONT_HOSTS = new Set(["hookahstore.com.ua", "www.hookahstore.com.ua"]);
const PRODUCT_DEPTH = new Map([
  ["tobacco", 3], ["hookah", 3], ["coal", 4], ["accessory", 4], ["bong", 4], ["pod", 4],
]);
const ACCESSORY_SUBTYPES = new Map([
  ["chasha", ["hlyniani", "elektronni", "sylikonovi"]],
  ["kolbi", ["pid-ushchilnyuvach", "pid-rizbu-ta-klik"]],
  ["mundshtuki", ["z-oholodzhuvachem"]],
  ["shlangi", ["z-oholodzhuvachem"]],
]);

const UNDO = /^\s*ні(?!\p{L})/iu;
const UNPAID = /^\s*не\s+оплачено[\s.!]*$/iu;
const UNCLEAR_NEGATION = /(?<!\p{L})(?:ні|не|нема|немає|нет)(?!\p{L})/iu;
const LEADING_NUMBER = /^[^\p{L}]*\p{N}/u;
const REFUND_AMOUNT =
  /^\s*(\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)\s*(?:[.!]?\s*$|(?:грн|гривень|гривні|гривня|₴)(?!\p{L}))/iu;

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
    if (/\\|:\/\//.test(url.slice(url.indexOf("://") + 3))) return null;
    const link = new URL(url);
    if (!["http:", "https:"].includes(link.protocol) ||
      !STOREFRONT_HOSTS.has(link.hostname) || link.port || link.username || link.password) return null;
    const path = link.pathname.replace(/\/$/, "").slice(1).split("/").map(decodeURIComponent);
    if (path[0] === "uk" || path[0] === "ru") path.shift();
    if (PRODUCT_DEPTH.get(path[0]) !== path.length ||
      path.some((segment) => !segment || /[/\\:\s,;\x00-\x1f\x7f]/.test(segment))) return null;
    if (path[0] === "accessory" && ACCESSORY_SUBTYPES.get(path[1])?.includes(path[2])) return null;
    const compositeId = path.at(-1);
    const normalized = normalizeDigits(compositeId);
    if (compositeId.length > MAX_COMPOSITE_ID_LENGTH || normalized !== compositeId ||
      /[хХ×*]\d+$/.test(normalized)) return null;
    const match = /^(\d{1,10})(?:-.+)?$/.exec(compositeId);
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
    const product = urlMatch && productOf(urlMatch[0].replace(TRAILING_PUNCTUATION, ""));
    if (!product || lines.length === MAX_POSITIONS) return [];
    remaining = remaining.slice(urlMatch[0].length);
    const quantityMatch = LINK_QUANTITY.exec(remaining);
    let quantity = 1;
    if (quantityMatch) {
      const digits = normalizeDigits(quantityMatch[1].replace(TRAILING_PUNCTUATION, ""));
      if (!/^\d{1,2}$/.test(digits) || Number(digits) === 0 || Number(digits) > MAX_ITEM_QUANTITY) return [];
      quantity = Number(digits);
      remaining = remaining.slice(quantityMatch[0].length);
    }
    lines.push({ ...product, quantity });
    remaining = remaining.replace(/^[\s,;]+/, "");
  }
  return lines;
}

const wholeAmount = (text) => {
  const match = REFUND_AMOUNT.exec(text);
  if (!match || /\p{N}/u.test(text.slice(match[0].length))) return null;
  const amount = Number(match[1].replace(/\D/g, ""));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
};

function parsePayment(emoji, rest) {
  const payment = (action, amount = null) => ({ type: "payment", action, amount });
  const text = normalizeDigits(rest);
  const hasNumber = /\p{N}/u.test(text);
  const undo = UNDO.test(text) || (emoji === PAYMENT_EMOJI.paid && UNPAID.test(text));
  const unclear = !undo && UNCLEAR_NEGATION.test(text);
  if (emoji === PAYMENT_EMOJI.paid) {
    if (unclear || LEADING_NUMBER.test(text) || (undo && hasNumber)) return payment("invalid-paid");
    return payment(undo ? "unpaid" : "paid");
  }
  const choice = /^\s*(goods|advance)\s+#([a-f0-9]{16})\s*$/.exec(text);
  if (choice) return { ...payment("refund"), refundKind: choice[1], token: choice[2] };
  if (unclear || /#|\b(?:advance|goods)\b/i.test(text)) return payment("invalid-refund");
  if (!hasNumber) return payment(undo ? "unrefund" : "refund");
  const amount = wholeAmount(text);
  return amount === null ? payment("invalid-refund") : payment("refund", amount);
}

function parseLoss(rest) {
  const loss = (action, amount = null) => ({ type: "payment", action, amount });
  const text = normalizeDigits(rest);
  if (UNDO.test(text)) return loss(/\p{N}/u.test(text) ? "invalid-loss" : "unloss");
  const amount = wholeAmount(text);
  return amount === null ? loss("invalid-loss") : loss("loss", amount);
}

function parseComment(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trimStart();
  const emoji = [
    REMOVE_CLIENT, RESTORE, REMOVE_SUPPLIER, LOSS_EMOJI, ...Object.values(PAYMENT_EMOJI), ...Object.keys(STATUS_BY_EMOJI),
  ].find((candidate) => trimmed.startsWith(candidate));
  if (!emoji) return null;
  const rest = trimmed.slice(emoji.length).replace(VARIATION_SELECTOR, "");

  if (Object.values(PAYMENT_EMOJI).includes(emoji)) return parsePayment(emoji, rest);
  if (emoji === LOSS_EMOJI) return parseLoss(rest);

  if (emoji in STATUS_BY_EMOJI) {
    const status = STATUS_BY_EMOJI[emoji];
    if (status === STATUS.shipped) {
      const tracking = parseTracking(rest);
      if (tracking) return tracking;
    }
    const cancelReason = status === STATUS.cancelled ? REASON.clientRefused : null;
    return { type: "status", status, cancelReason };
  }

  if (emoji === RESTORE && /[a-z][a-z\d+.-]*:\/\//i.test(rest)) {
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

const isShippingNote = (command, text) => command?.status === STATUS.shipped && !/^📦\uFE0F?$/u.test(text.trim());

module.exports = { isShippingNote, parseComment };
