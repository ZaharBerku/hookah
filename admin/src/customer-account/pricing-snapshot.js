"use strict";

const { kalyanchikDocuments } = require("../order-report/suppliers");
const { readOrderReportConfig } = require("../order-report/settings");
const { PRICING, withCustomerAccess } = require("./types");

const key = (documentId, revision) => documentId + ":" + revision;

async function savePricing(strapi, orderDocumentId, contentRevision, quote, privateTerms) {
  const saleKey = key(orderDocumentId, contentRevision);
  const { alternatives, ...sale } = quote;
  const fresh = privateTerms.lines.filter((line) => line.storePackingKop === undefined);
  if (fresh.length) {
    const supplied = await strapi.db.transaction(({ trx }) =>
      kalyanchikDocuments(strapi, trx, fresh.map((line) => line.productDocumentId)));
    const rate = readOrderReportConfig(strapi).packingFee * 100;
    privateTerms = {
      ...privateTerms,
      lines: privateTerms.lines.map((line) => line.storePackingKop !== undefined ? line : {
        ...line, storePackingKop: supplied.has(line.productDocumentId) ? rate : 0,
      }),
    };
  }
  return withCustomerAccess(() => strapi.db.query(PRICING).create({
    data: { saleKey, orderDocumentId, contentRevision, quote: sale, privateTerms },
  }));
}

async function readPricing(strapi, orderDocumentId, contentRevision) {
  return withCustomerAccess(() => strapi.db.query(PRICING).findOne({
    where: { saleKey: key(orderDocumentId, contentRevision) }, select: ["quote", "privateTerms"],
  }));
}

async function readSaleQuotes(strapi, orders) {
  const keys = orders.filter((order) => order.contentRevision).map((order) => key(order.documentId, order.contentRevision));
  if (!keys.length) return new Map();
  const sales = await withCustomerAccess(() => strapi.db.query(PRICING).findMany({
    where: { saleKey: { $in: keys } }, select: ["orderDocumentId", "quote"],
  }));
  return new Map(sales.map(({ orderDocumentId, quote }) => [orderDocumentId, quote]));
}

module.exports = { readPricing, savePricing, readSaleQuotes };
