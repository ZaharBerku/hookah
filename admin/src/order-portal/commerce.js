"use strict";

const { withCustomerAccess } = require("../customer-account/types");
const { EVENT, secret } = require("./types");

const originalReceipt = async (strapi, orderDocumentId) => {
  const event = await withCustomerAccess(() => strapi.db.query(EVENT).findOne({
    where: { orderDocumentId, revision: 1, kind: "created" }, select: ["receipt"],
  }));
  return event?.receipt;
};

async function refundEvent(strapi, orderDocumentId, amountKop) {
  const receipt = await originalReceipt(strapi, orderDocumentId);
  if (!receipt?.purchaseId) return null;
  return { event: "refund", transaction_id: receipt.purchaseId, event_id: secret(), currency: "UAH", value: amountKop / 100 };
}

module.exports = { originalReceipt, refundEvent };
