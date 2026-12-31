"use strict";

const { EMOJI_BY_STATUS, LOSS_HEADER, PAYMENT_HEADER, REASON_HEADER, REFUND, STATUS, proposalLabel } = require("./texts");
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

const uah = (kop) => kop % 100 ? (kop / 100).toFixed(2) : String(kop / 100);

function paymentLabels({ paid, refund, refundAmount, paidKop, refundedKop, collectibleKop, refundDueKop, awaitingPaymentVerification, needsCheck } = {}) {
  if (paidKop != null) return [
    paidKop > 0 && PAYMENT_HEADER.received(uah(paidKop)),
    refundedKop > 0 && PAYMENT_HEADER.partial(uah(refundedKop)),
    refundDueKop > 0 && PAYMENT_HEADER.refundDue(uah(refundDueKop)),
    awaitingPaymentVerification ? PAYMENT_HEADER.verify : paidKop > 0 && collectibleKop > 0 && PAYMENT_HEADER.due(uah(collectibleKop)),
    collectibleKop === null ? PAYMENT_HEADER.pending : needsCheck && PAYMENT_HEADER.contents,
  ];
  if (refund === REFUND.full) return [PAYMENT_HEADER.full];
  return [
    paid ? PAYMENT_HEADER.paid : null,
    refund === REFUND.partial ? PAYMENT_HEADER.partial(refundAmount) : null,
  ];
}

function formatHeader({ status, by = null, at = null, reason = null, payment, proposalState, noCall = false }) {
  const labels = paymentLabels(payment).filter(Boolean);
  if (payment?.collectibleKop === null && !proposalState && [STATUS.processing, STATUS.confirmed].includes(status)) {
    labels.push(PAYMENT_HEADER.packingAction);
  }
  const compose = (compact = false, showReason = true) => [
    `${EMOJI_BY_STATUS[status]} ${status}`, noCall && PAYMENT_HEADER.noCall,
    showReason && reasonLabel(status, reason), ...labels,
    payment?.deliveryLoss > 0 && LOSS_HEADER(payment.deliveryLoss, compact), proposalLabel(proposalState, compact),
  ]
    .filter(Boolean)
    .join(SEPARATOR);
  const fit = () => {
    const full = compose();
    return full.length <= HEADER_MAX ? full : compose(true);
  };
  let head = fit();
  while (head.length > HEADER_MAX && labels.length > 1) {
    labels.shift();
    head = fit();
  }
  if (head.length > HEADER_MAX) head = compose(true, false);
  if (!by && !at) return head;
  const time = at ? `${SEPARATOR}${formatTime(at)}` : "";
  if (head.length + time.length > HEADER_MAX) return head;
  if (noCall || !by) return head + time;
  const room = HEADER_MAX - head.length - SEPARATOR.length - time.length;
  const author = escapeWithin(by, Math.max(room, 0));
  return author ? `${head}${SEPARATOR}${author}${time}` : head + time;
}

function replaceHeader(text, header) {
  const newline = text.indexOf("\n");
  return newline === -1 ? header : header + text.slice(newline);
}

module.exports = { HEADER_MAX, formatHeader, formatTime, replaceHeader };
