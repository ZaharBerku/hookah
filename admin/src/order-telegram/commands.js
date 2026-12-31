"use strict";

const { containsTrackingData, parseTracking } = require("../order-tracking/commands");
const { ttnWord } = require("../order-tracking/uk");
const {
  LOSS_EMOJI, PAYMENT_EMOJI, PAYMENT_INPUT, PAYMENT_UNDO, REFUND_AMOUNT, REASON, STATUS, STATUS_BY_EMOJI,
} = require("./texts");
const { MAX_DELIVERY_LOSS, MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("../api/order/utils/order-limits");

const REMOVE_CLIENT = "➖";
const RESTORE = "➕";
const CART = "🛒";
const REMOVE_SUPPLIER = "🚫";
const VARIATION_SELECTOR = /^[\uFE0E\uFE0F]/;

const KEYCAP = /([0-9])\uFE0F?\u20E3/g;
const KEYCAP_TEN = /\u{1F51F}/gu;
const UNICODE_DIGIT = /\p{Nd}/gu;
const SINGLE_DIGIT = /^\p{Nd}$/u;
const POSITION = /^[№#]?(\d+)/;
const QUANTITY = /^(\s*)(?:[xX\u0445\u0425×*]|✖[\uFE0E\uFE0F]?)\s*([^\s,;]+)/u;
const LINK = /[a-z][a-z\d+.-]*:\/\/[^\s,;]*/gi;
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

// Older item cancellations could include a note after the position. Only inspect committed receipts.
const wasItemCancellation = (statusSet, text) => {
  if (statusSet !== STATUS.cancelled || !text) return false;
  const original = text.trimStart();
  const emoji = [REMOVE_CLIENT, REMOVE_SUPPLIER].find((symbol) => original.startsWith(symbol));
  if (!emoji) return false;
  const rest = original.slice(emoji.length).replace(VARIATION_SELECTOR, "").replace(/^[\s,]+/, "");
  const position = Number(POSITION.exec(normalizeDigits(rest))?.[1]);
  return Number.isSafeInteger(position) && position > 0;
};

const articleOf = (digits) => {
  const odId = Number(digits);
  return Number.isInteger(odId) && odId > 0 && odId <= 2147483647 ? { odId } : null;
};

const quantityTail = /x[.\s_+-]*\d+(?:[.,_-]\d+)*$/iu;
const campaignSize = /[?&]utm_[a-z_]+=\d+x\d+$/iu;

function productOf(url, hasQuantity) {
  try {
    if (/\\|:\/\//.test(url.slice(url.indexOf("://") + 3))) return null;
    const decoded = decodeURIComponent(url);
    if (/[\p{Extended_Pictographic}\p{Cf}×*]|[.!?…\])}]$|[\u0445\u0425]\d+/u.test(decoded)) return null;
    const link = new URL(url);
    if (!["http:", "https:"].includes(link.protocol) ||
      !STOREFRONT_HOSTS.has(link.hostname) || link.port || link.username || link.password) return null;
    if (!hasQuantity) {
      const tail = normalizeDigits(decodeURIComponent(link.hash || link.search));
      if (quantityTail.test(tail) && (link.hash || !campaignSize.test(tail))) return null;
    }
    const path = link.pathname.replace(/\/$/, "").slice(1).split("/").map(decodeURIComponent);
    if (path[0] === "uk" || path[0] === "ru") path.shift();
    if (PRODUCT_DEPTH.get(path[0]) !== path.length ||
      path.some((segment) => !segment || /[/\\:\s,;\x00-\x1f\x7f]/.test(segment))) return null;
    if (path[0] === "accessory" && ACCESSORY_SUBTYPES.get(path[1])?.includes(path[2])) return null;
    const compositeId = path.at(-1);
    if (compositeId.length > MAX_COMPOSITE_ID_LENGTH || normalizeDigits(compositeId) !== compositeId) return null;
    const match = /^(\d{1,10})(?:-[\p{L}\d_.-]+)?$/u.exec(compositeId);
    const article = articleOf(match?.[1]);
    return article && { compositeId, ...article };
  } catch {
    return null;
  }
}

const LINE_FORMATS = {
  position: {
    token: POSITION,
    separator: /^(?:\s*,\s*|\s+)/,
    read: ([, digits]) => {
      const position = Number(digits);
      return Number.isSafeInteger(position) && position > 0 ? { position } : null;
    },
  },
  article: {
    token: /^([1-9]\d{0,9})/,
    separator: /^\s*,\s*/,
    read: ([, digits]) => articleOf(digits),
  },
  link: {
    token: /^https?:\/\/[^\s,;]+/i,
    separator: /^(?:\s*[,;]\s*|\s+)/,
    read: ([url], multiplier) => productOf(url, !!multiplier),
  },
};

function parseLines(rest, format) {
  const { token, separator, read } = LINE_FORMATS[format];
  const lines = [];
  const quantities = new Map();
  let remaining = format === "link" ? rest : normalizeDigits(rest);
  while (remaining) {
    const match = token.exec(remaining);
    if (!match || lines.length === MAX_ORDER_ITEMS) return [];
    remaining = remaining.slice(match[0].length);
    const multiplier = QUANTITY.exec(remaining);
    const item = read(match, multiplier);
    if (!item) return [];
    let quantity = format === "position" ? null : 1;
    if (multiplier) {
      const digits = normalizeDigits(multiplier[2]);
      quantity = Number(digits);
      if (!/^\d{1,2}$/.test(digits) || !quantity) return [];
      if (format === "link" && (!multiplier[1] || quantity > MAX_ITEM_QUANTITY)) return [];
      remaining = remaining.slice(multiplier[0].length);
    }
    if (format === "article") {
      const total = (quantities.get(item.odId) ?? 0) + quantity;
      if (total > MAX_ITEM_QUANTITY) return [];
      quantities.set(item.odId, total);
    }
    lines.push({ ...item, quantity });
    if (!remaining) break;
    const gap = separator.exec(remaining);
    if (!gap || gap[0].length === remaining.length) return [];
    remaining = remaining.slice(gap[0].length);
  }
  return lines;
}

const refundChoice = /^(🛒|💳)[\uFE0E\uFE0F]?\s+(\d{20})$/u;
const legacyChoice = /^(goods|advance)\s+#([a-f0-9]{16})$/;
const payment = (action, amount = null) => ({ type: "payment", action, amount });

function parsePayment(emoji, rest) {
  const paid = emoji === PAYMENT_EMOJI.paid;
  const loss = emoji === LOSS_EMOJI;
  if (!rest) return payment(loss ? "invalid-loss" : paid ? "paid" : "refund");
  if (PAYMENT_UNDO.test(rest)) return payment(loss ? "unloss" : paid ? "unpaid" : "unrefund");
  if (emoji === PAYMENT_EMOJI.refund) {
    const legacy = legacyChoice.exec(rest);
    if (legacy) return { ...payment("refund"), refundKind: legacy[1], token: legacy[2] };
    const choice = refundChoice.exec(rest);
    if (choice) {
      const token = BigInt(choice[2]).toString(16);
      if (token.length > 16) return payment("invalid-refund");
      return { ...payment("refund"), refundKind: choice[1] === CART ? "goods" : "advance", token: token.padStart(16, "0") };
    }
    if (/^(?:[🛒💳][\uFE0E\uFE0F]?\s*\d*|[a-z]+\s+#[a-f0-9]*)$/iu.test(rest)) return payment("invalid-refund");
  }
  const text = normalizeDigits(rest);
  if (!/\p{N}/u.test(text) || !PAYMENT_INPUT.test(text)) return null;
  if (paid) return payment("invalid-paid");
  const match = REFUND_AMOUNT.exec(text);
  const amount = match && Number(match[1].replace(/\D/g, ""));
  const action = loss ? "loss" : "refund";
  return Number.isSafeInteger(amount) && amount > 0 ? payment(action, amount) : payment("invalid-" + action);
}

function parseCommand(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (/[\r\n\u2028\u2029]/.test(trimmed)) return null;
  const emoji = [
    REMOVE_CLIENT, RESTORE, CART, REMOVE_SUPPLIER, LOSS_EMOJI, ...Object.values(PAYMENT_EMOJI), ...Object.keys(STATUS_BY_EMOJI),
  ].find((candidate) => trimmed.startsWith(candidate));
  if (!emoji) return null;
  const suffix = trimmed.slice(emoji.length).replace(VARIATION_SELECTOR, "");
  const rest = suffix.trimStart();

  if (emoji === LOSS_EMOJI || Object.values(PAYMENT_EMOJI).includes(emoji)) return parsePayment(emoji, rest);
  if (emoji in STATUS_BY_EMOJI) {
    const status = STATUS_BY_EMOJI[emoji];
    if (rest && !(status === STATUS.confirmed && /^\p{Emoji_Modifier}$/u.test(suffix))) {
      return status === STATUS.shipped ? parseTracking(rest) : null;
    }
    const cancelReason = status === STATUS.cancelled ? REASON.clientRefused : null;
    return { type: "status", status, cancelReason };
  }
  if (emoji === REMOVE_SUPPLIER && !rest) {
    return { type: "status", status: STATUS.cancelled, cancelReason: REASON.supplierOut };
  }

  const operands = emoji === RESTORE ? rest.replace(LINK, "") : rest;
  const links = operands !== rest;
  const digits = normalizeDigits(operands);
  if (/[\p{L}\p{Extended_Pictographic}]/u.test(digits.replace(/[xX\u0445\u0425✖]/gu, ""))) return null;
  if (emoji === REMOVE_SUPPLIER && !/\p{N}/u.test(digits)) return null;
  if (links || emoji === CART) return { type: "items", kind: "add", lines: parseLines(rest, links ? "link" : "article") };
  const lines = parseLines(rest, "position");
  if (emoji === RESTORE) return { type: "items", kind: "restore", reason: null, lines };
  const reason = emoji === REMOVE_SUPPLIER ? REASON.supplierOut : REASON.clientRefused;
  return { type: "items", kind: "remove", reason, lines };
}

const hasPrivateCartOperand = (text) => {
  const compact = text.replace(/(?<=\d)[\p{P}\s]+(?=\d)/gu, "");
  // Only numbers directly after the cart or a waybill label need the stricter operand check.
  for (const part of compact.split(ttnWord)) {
    const [operand] = part.split(/(?![x\u0445])\p{L}/iu, 1);
    if (containsTrackingData(operand, true)) return true;
  }
  const codes = compact.match(/(?<![\p{L}\p{N}])(?:confirm\s*)?[\da-f+:\p{Cf}_./-]+(?![\p{L}\p{N}])/giu) ?? [];
  return codes.some((code) => /[a-f]/i.test(code) && containsTrackingData(code, true));
};

const classifyComment = (text) => {
  const command = parseCommand(text);
  if (command?.type === "tracking") return { command, masked: true };
  if (typeof text !== "string" || command?.type === "status") return { command };
  const digits = normalizeDigits(text);
  if (command?.refundKind) return { command, masked: true };
  const privateChoice = /💸[\uFE0E\uFE0F]?\s*(?:[💳🛒]|(?:goods|advance)\b|\w*\s*#|[a-f0-9]{12,})|#[a-f0-9]{12,}/iu.test(digits);
  const privateLoss = digits.trimStart().startsWith(LOSS_EMOJI) &&
    (digits.replace(/\D/g, "").length >= 9 || /[a-f0-9]{12,}/i.test(digits));
  if (command?.type === "items" && command.kind !== "add" && command.lines.length && !/\d{3}/.test(digits)) {
    return { command };
  }
  const privateProduct = command?.kind === "add" &&
    command.lines.some(({ compositeId }) => compositeId && containsTrackingData(compositeId, true));
  const cart = digits.trimStart().startsWith(CART);
  const privateCart = cart && !command?.lines?.length && hasPrivateCartOperand(digits);
  if (!privateProduct && !privateCart && !privateChoice && !privateLoss &&
    !containsTrackingData(digits, Boolean(command))) return { command };
  if (command?.type === "items") {
    const rejected = { ...command, lines: [] };
    if (cart && command.lines.length) rejected.needsArticleQuantities = true;
    return { command: rejected, masked: true };
  }
  if (command?.action === "loss") {
    return { command: { ...payment("invalid-loss"), tooLarge: command.amount > MAX_DELIVERY_LOSS }, masked: true };
  }
  if (command?.action === "refund") {
    return { command: { type: "payment", action: "invalid-refund", amount: null }, masked: true };
  }
  return { command, masked: true };
};

const parseComment = (text) => classifyComment(text).command;

// Before strict commands these forms were notes or meant a different operation.
const COMMAND_SYNTAX = 3;
const addedSyntax = /🛒|↩|✖|📦[\uFE0E\uFE0F]?\s*[🔁➖🔢🔍▶👍]/u;
const financialSyntax = /^\s*(?:↩|💸[\uFE0E\uFE0F]?\s*[💳🛒])/u;
const requiredSyntax = ({ described, extended, minimum }) =>
  minimum ?? (financialSyntax.test(described.text) ? 3 : extended || addedSyntax.test(described.text) ? 2 : 1);
const syntaxAllows = (version, minimum = 1) => (version ?? 1) >= minimum;
const eventCommand = (event) => syntaxAllows(event.syntax, requiredSyntax(event))
  ? event.tracking ?? event.refundChoice ?? event.rejection ?? parseComment(event.described.text) : null;

module.exports = { COMMAND_SYNTAX, requiredSyntax, classifyComment, eventCommand, parseComment, syntaxAllows, wasItemCancellation };
