"use strict";

const { enabled } = require("./types");
const { isDigest, requireSession, resolveCustomer } = require("./sessions");
const { searchFields } = require("./order-index");
const { INDEX, denied, changed, secret } = require("../order-portal/types");

async function checkoutCustomer(strapi, trx, digest, sessionVersion, { asGuest, accountCookiePresent }) {
  if (asGuest && sessionVersion) throw changed();
  if (!digest && !sessionVersion && !accountCookiePresent) return null;
  if (asGuest && (!enabled(strapi) || !digest)) return null;
  if (!enabled(strapi) || !isDigest(digest) || (!sessionVersion && !asGuest)) throw changed();
  const session = await requireSession(strapi, trx, digest).catch((error) => {
    if (error.status === 401 && asGuest && !sessionVersion) return null;
    if (error.status === 401) throw changed();
    throw error;
  });
  if (!session) return null;
  if (sessionVersion !== session.sessionVersion) throw changed();
  return session.customerId;
}

const recordOwner = (strapi, order, customerId) => strapi.db.query(INDEX).create({
  data: {
    orderDocumentId: order.documentId, ref: secret(), revision: 1,
    ...searchFields(order.phoneNumber, strapi.config.get("order-portal")),
    customerId, source: customerId ? "checkout" : "guest", access: customerId ? "manage" : "none",
  },
});

async function requireOwner(strapi, record, customerSessionDigest) {
  if (!record?.customerId || !["view", "manage"].includes(record.access)) throw denied();
  const owner = await resolveCustomer(strapi, customerSessionDigest);
  if (!owner || owner.customerId !== record.customerId) throw denied();
  return { customerId: owner.customerId, access: record.access, source: record.source, ref: record.ref };
}

module.exports = { checkoutCustomer, recordOwner, requireOwner };
