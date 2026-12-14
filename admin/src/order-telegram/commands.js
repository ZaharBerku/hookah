"use strict";

const { REASON, STATUS, STATUS_BY_EMOJI } = require("./texts");

const REMOVE_CLIENT = "➖";
const RESTORE = "➕";
const REMOVE_SUPPLIER = "🚫";
const VARIATION_SELECTOR = "️";

const POSITION = /^[\s,]*(\d{1,2})(?!\d)/;
const QUANTITY = /^\s*[xXхХ×*]\s*(\d{1,2})(?!\d)/;

function parseLines(rest) {
  const lines = [];
  let remaining = rest;
  for (;;) {
    const positionMatch = POSITION.exec(remaining);
    if (!positionMatch) break;
    const position = Number(positionMatch[1]);
    if (position === 0) break;
    remaining = remaining.slice(positionMatch[0].length);
    let quantity = null;
    const quantityMatch = QUANTITY.exec(remaining);
    if (quantityMatch) {
      remaining = remaining.slice(quantityMatch[0].length);
      quantity = Number(quantityMatch[1]);
      if (quantity === 0) {
        lines.push({ position, quantity: null });
        break;
      }
    }
    lines.push({ position, quantity });
  }
  return lines;
}

function parseComment(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trimStart();
  const emoji = [REMOVE_CLIENT, RESTORE, REMOVE_SUPPLIER, ...Object.keys(STATUS_BY_EMOJI)].find((candidate) =>
    trimmed.startsWith(candidate),
  );
  if (!emoji) return null;
  let rest = trimmed.slice(emoji.length);
  if (rest.startsWith(VARIATION_SELECTOR)) rest = rest.slice(VARIATION_SELECTOR.length);

  if (emoji in STATUS_BY_EMOJI) {
    const status = STATUS_BY_EMOJI[emoji];
    const cancelReason = status === STATUS.cancelled ? REASON.clientRefused : null;
    return { type: "status", status, cancelReason };
  }

  const lines = parseLines(rest);
  if (emoji === REMOVE_SUPPLIER && lines.length === 0) {
    return { type: "status", status: STATUS.cancelled, cancelReason: REASON.supplierOut };
  }
  if (emoji === RESTORE) return { type: "items", kind: "restore", reason: null, lines };
  const reason = emoji === REMOVE_SUPPLIER ? REASON.supplierOut : REASON.clientRefused;
  return { type: "items", kind: "remove", reason, lines };
}

module.exports = { parseComment };
