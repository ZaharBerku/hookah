"use strict";

const { EMOJI_BY_STATUS, PAYMENT_HEADER, REASON_HEADER, REFUND, STATUS } = require("./texts");
const { formatTime } = require("../api/order/utils/order-uk");

const HEADER_MAX = 120;
const SEPARATOR = " · ";
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

function escapeWithin(text, limit) {
  let result = "";
  for (const char of text) {
    const next = result + (ESCAPES[char] ?? char);
    if (next.length > limit) break;
    result = next;
  }
  return result;
}

function reasonLabel(status, reason) {
  if (status !== STATUS.cancelled || !Object.hasOwn(REASON_HEADER, reason ?? "")) return null;
  return REASON_HEADER[reason];
}

function paymentLabels({ paid, refund, refundAmount } = {}) {
  if (refund === REFUND.full) return [PAYMENT_HEADER.full];
  return [
    paid ? PAYMENT_HEADER.paid : null,
    refund === REFUND.partial ? PAYMENT_HEADER.partial(refundAmount) : null,
  ];
}

function formatHeader({ status, by = null, at = null, reason = null, payment }) {
  const head = [`${EMOJI_BY_STATUS[status]} ${status}`, reasonLabel(status, reason), ...paymentLabels(payment)]
    .filter(Boolean)
    .join(SEPARATOR);
  if (!by && !at) return head;
  const time = at ? `${SEPARATOR}${formatTime(at)}` : "";
  if (!by) return head + time;
  const room = HEADER_MAX - head.length - SEPARATOR.length - time.length;
  return `${head}${SEPARATOR}${escapeWithin(by, Math.max(room, 0))}${time}`;
}

function replaceHeader(text, header) {
  const newline = text.indexOf("\n");
  return newline === -1 ? header : header + text.slice(newline);
}

module.exports = { HEADER_MAX, formatHeader, formatTime, replaceHeader };
