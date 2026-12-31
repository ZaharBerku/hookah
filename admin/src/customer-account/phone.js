"use strict";

// Digits are matched as typed: trimming extra ones could turn a mistake into another person's number.
function normalizeBuyerPhone(raw) {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[ \u00a0()-]/g, "").match(/^(?:\+?380|0)([1-9][0-9]{8})$/)?.[1];
  return digits ? "+380" + digits : null;
}

module.exports = { normalizeBuyerPhone };
