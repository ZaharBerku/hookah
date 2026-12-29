"use strict";

const { runTransaction } = require("../database/transaction");
const { ORDER_UID } = require("../api/order/utils/order-domain");
const { isDigest } = require("../customer-account/sessions");
const { checkoutCustomer, recordOwner } = require("../customer-account/ownership");
const { authorize, guestSession, grantGuest } = require("./access");
const { normalizeCheckout, orderData, requestHash } = require("./checkout");
const { recordEvent } = require("./events");
const { orderReceipt } = require("./presentation");
const { ATTEMPT, EVENT, INDEX, PortalError, changed, denied, enabled, secret, submission } = require("./types");

const ATTEMPT_LIFETIME = 30 * 60_000;
const unavailable = () => new PortalError(503, "PORTAL_UNAVAILABLE");
const conflict = () => new PortalError(409, "ATTEMPT_CHANGED");

async function prepareCheckout(strapi, input, sessionDigest, customerSessionDigest, sessionVersion, { create = true, asGuest = false } = {}) {
  if (!enabled(strapi)) throw unavailable();
  const checkout = normalizeCheckout(input);
  const idempotencyKey = "v2." + secret();
  return runTransaction(strapi, async (trx) => {
    const customerId = await checkoutCustomer(strapi, trx, customerSessionDigest, sessionVersion, asGuest);
    const expiresAt = await guestSession(strapi, trx, sessionDigest, { create, renew: true });
    await strapi.db.query(ATTEMPT).create({
      data: {
        attemptKey: idempotencyKey, sessionDigest, sessionVersion, customerId, requestHash: requestHash(checkout, customerId),
        expiresAt: Date.now() + ATTEMPT_LIFETIME,
      },
    });
    return { idempotencyKey, expiresAt };
  });
}

async function verifyAccepted(strapi, order, actor, checkout) {
  if (!order || order.checkoutVersion !== 2) throw denied();
  const orderDocumentId = order.documentId;
  const index = await strapi.db.query(INDEX).findOne({ where: { orderDocumentId } });
  const access = await authorize(strapi, index, actor);
  if (!["guest", "checkout"].includes(access.source) || access.access !== "manage") throw denied();
  if (order.requestHash !== requestHash(checkout, access.customerId)) throw conflict();
  const event = await strapi.db.query(EVENT).findOne({ where: { orderDocumentId, revision: 1, kind: "created" } });
  if (!event?.receipt || event.receipt.transaction_id !== String(order.id)) throw unavailable();
  return { ok: true, ref: access.ref, status: order.orderStatus, revision: order.revision, receipt: event.receipt };
}

const orderByKey = (strapi, idempotencyKey) => strapi.db.query(ORDER_UID).findOne({ where: { idempotencyKey } });

async function submitOrder(strapi, input, sessionDigest, customerSessionDigest, options = {}) {
  if (strapi.db.inTransaction()) throw unavailable();
  const idempotencyKey = input?.idempotencyKey;
  if (!isDigest(sessionDigest) || typeof idempotencyKey !== "string" || !/^v2\.[A-Za-z0-9_-]{43}$/.test(idempotencyKey)) {
    throw denied();
  }
  const actor = { sessionDigest, customerSessionDigest };
  const checkout = normalizeCheckout(input);
  let created;
  const result = await runTransaction(strapi, async (trx) => {
    const attempt = await trx(strapi.db.metadata.get(ATTEMPT).tableName)
      .where({ attempt_key: idempotencyKey }).forUpdate().first();
    const existing = await orderByKey(strapi, idempotencyKey);
    if (existing) {
      await verifyAccepted(strapi, existing, actor, checkout);
      return { replayed: true };
    }
    if (!attempt || attempt.session_digest !== sessionDigest) throw denied();
    if (!enabled(strapi)) throw unavailable();
    if (options.paused) throw new PortalError(503, "ORDERS_PAUSED");
    if (options.rateLimited) throw new PortalError(429, "RATE_LIMITED");
    if (Number(attempt.expires_at) <= Date.now()) throw changed();
    const customerId = await checkoutCustomer(strapi, trx, customerSessionDigest, attempt.session_version, !attempt.customer_id);
    if (customerId !== attempt.customer_id) throw changed();
    const expiresAt = await guestSession(strapi, trx, sessionDigest);
    if (attempt.request_hash !== requestHash(checkout, customerId)) throw conflict();
    const order = await submission.run(checkout, () => strapi.documents(ORDER_UID).create({
      data: orderData(checkout, idempotencyKey, customerId),
    }));
    const stored = await orderByKey(strapi, idempotencyKey);
    if (stored?.id !== order.id || !stored.stockReserved) throw unavailable();
    const owner = await recordOwner(strapi, stored, customerId);
    if (!customerId) await grantGuest(strapi, stored.documentId, sessionDigest, expiresAt);
    await recordEvent(strapi, stored, "created", checkout.contactMode === "noCall" ? "system" : owner.source, orderReceipt(stored));
    await strapi.db.query(ATTEMPT).delete({ where: { id: attempt.id } });
    created = { documentId: stored.documentId, ref: owner.ref };
    return { replayed: false };
  }, {
    isSaved: async () => Boolean(created && (await orderByKey(strapi, idempotencyKey))?.documentId === created.documentId),
  });
  const stored = await orderByKey(strapi, idempotencyKey);
  if (!stored || (created && created.documentId !== stored.documentId)) throw unavailable();
  const saved = await verifyAccepted(strapi, stored, actor, checkout);
  if (created && created.ref !== saved.ref) throw unavailable();
  return { ...saved, replayed: result?.replayed ?? !created };
}

module.exports = { prepareCheckout, submitOrder };
