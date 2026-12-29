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
  return { customerId: owner.customerId, sessionVersion: owner.sessionVersion, access: record.access, source: record.source, ref: record.ref };
}

const ordersWithRights = (trx) => trx({ r: "customer_orders" })
  .join({ o: "orders" }, "o.document_id", "r.order_document_id");

const identity = { documentId: "o.document_id", number: "o.id", createdAt: "o.created_at" };

async function lockPurchases(trx, ids) {
  // Match stock edits and index backfills: primary rows first, then rights, in order id order.
  const rows = await trx("orders").whereIn("document_id", ids).orderBy("id").forUpdate().select("id");
  if (rows.length !== ids.length) return false;
  const rights = await trx("customer_orders").whereIn("order_document_id", ids).orderBy("order_document_id").forUpdate().select("id");
  return rights.length === ids.length;
}

async function grantPurchases(trx, ids, customerId, source) {
  await trx("order_accesses").whereIn("order_document_id", ids).delete();
  await trx("customer_orders").whereIn("order_document_id", ids).update({
    customer_id: customerId, source, access: source === "attached" ? "manage" : "view",
    revision: trx.raw("?? + 1", ["revision"]), updated_at: new Date(),
  });
}

async function removePurchases(trx, ids) {
  await trx("order_accesses").whereIn("order_document_id", ids).delete();
  await trx("customer_orders").whereIn("order_document_id", ids).update({
    customer_id: null, access: "revoked", revision: trx.raw("?? + 1", ["revision"]), updated_at: new Date(),
  });
}

module.exports = {
  checkoutCustomer, recordOwner, requireOwner, identity, ordersWithRights, lockPurchases, grantPurchases, removePurchases,
};
