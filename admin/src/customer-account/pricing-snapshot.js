"use strict";

const { kalyanchikDocuments } = require("../order-report/suppliers");
const { readOrderReportConfig } = require("../order-report/settings");
const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { PACKING, PRICING, withCustomerAccess } = require("./types");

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
  const { parcels, ...terms } = privateTerms;
  return withCustomerAccess(async () => {
    if (parcels) {
      terms.parcelCount = parcels.length;
      await strapi.db.query(PACKING).createMany({
        data: parcels.map((parcel, i) => ({
          ...parcel, slot: i + 1, packingKey: saleKey + ":" + parcel.parcelId, orderDocumentId, contentRevision,
        })),
      });
    }
    return strapi.db.query(PRICING).create({
      data: { saleKey, orderDocumentId, contentRevision, quote: sale, privateTerms: terms },
    });
  });
}

async function loadParcels(strapi, db, sale, orderDocumentId, contentRevision) {
  if (!sale?.privateTerms.parcelCount) return sale;
  const fields = ["parcelId", "allocations", "costKop", "paidBy", "confirmedBy", "confirmedAt"];
  const table = getTable(strapi, PACKING, [...fields, "orderDocumentId", "contentRevision", "slot"]);
  const c = table.columns;
  const rows = await tableOf(db, table).where({ [c.orderDocumentId]: orderDocumentId, [c.contentRevision]: contentRevision })
    .orderBy(c.slot).select(Object.fromEntries(fields.map((field) => [field, c[field]])));
  if (rows.length !== sale.privateTerms.parcelCount) throw new Error("Missing parcel allocation");
  delete sale.privateTerms.parcelCount;
  sale.privateTerms.parcels = rows.map((row) => ({
    ...row, allocations: typeof row.allocations === "string" ? JSON.parse(row.allocations) : row.allocations,
    costKop: Number(row.costKop), confirmedAt: new Date(row.confirmedAt).toISOString(),
  }));
  return sale;
}

async function readPricing(strapi, orderDocumentId, contentRevision) {
  const sale = await withCustomerAccess(() => strapi.db.query(PRICING).findOne({
    where: { saleKey: key(orderDocumentId, contentRevision) }, select: ["quote", "privateTerms"],
  }));
  if (!sale?.privateTerms.parcelCount) return sale;
  return strapi.db.transaction(({ trx }) => loadParcels(strapi, trx, sale, orderDocumentId, contentRevision));
}

async function readSaleQuotes(strapi, orders) {
  const keys = orders.filter((order) => order.contentRevision).map((order) => key(order.documentId, order.contentRevision));
  if (!keys.length) return new Map();
  const sales = await withCustomerAccess(() => strapi.db.query(PRICING).findMany({
    where: { saleKey: { $in: keys } }, select: ["orderDocumentId", "quote"],
  }));
  return new Map(sales.map(({ orderDocumentId, quote }) => [orderDocumentId, quote]));
}

module.exports = { readPricing, savePricing, readSaleQuotes, loadParcels };
