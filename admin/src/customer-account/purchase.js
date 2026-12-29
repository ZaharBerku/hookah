"use strict";

const { lineAmountsKop } = require("../api/order/utils/order-amounts");

function decimalKop(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const kop = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(kop) && kop > 0 ? kop : null;
}

function purchaseOf(product, rows) {
  const purchaseKop = decimalKop(product.purchasePrice);
  const variants = rows.filter((row) => row.publishedAt && row.compositeId === product.compositeId);
  if (variants.some((row) => row.documentId !== product.documentId || row.odId !== product.odId ||
    row.category?.documentId !== product.category?.documentId || decimalKop(row.purchasePrice) !== purchaseKop)) {
    return { purchaseKop: null, exception: "conflict" };
  }
  return { purchaseKop, exception: purchaseKop ? null : "missing" };
}

function costIssue({ purchaseKop, exception }, line) {
  if (!purchaseKop) return exception ?? "missing";
  return purchaseKop * line.quantity > lineAmountsKop(line).totalKop ? "higher" : null;
}

module.exports = { purchaseOf, costIssue };
