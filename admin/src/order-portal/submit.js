"use strict";

const { runTransaction } = require("../database/transaction");
const { ORDER_UID } = require("../api/order/utils/order-domain");
const { isDigest } = require("../customer-account/sessions");
const { checkoutCustomer, recordOwner } = require("../customer-account/ownership");
const { authorize, guestSession, guestPurchaseBinding, grantGuest } = require("./access");
const { matchesAccepted, normalizeCheckout, orderData, requestHash } = require("./checkout");
const { pricingContext } = require("../customer-account/quote");
const { readPricing, savePricing } = require("../customer-account/pricing-snapshot");
const { recordEvent } = require("./events");
const { orderReceipt } = require("./presentation");
const { ATTEMPT, EVENT, INDEX, PortalError, changed, denied, enabled, secret, submission } = require("./types");

const ATTEMPT_LIFETIME = 30 * 60_000;
const unavailable = () => new PortalError(503, "PORTAL_UNAVAILABLE");
const conflict = () => new PortalError(409, "ATTEMPT_CHANGED");

async function prepareCheckout(strapi, input, sessionDigest, customerSessionDigest, sessionVersion, options = {}) {
  const { create = true, asGuest = false } = options;
  if (!enabled(strapi)) throw unavailable();
  const checkout = normalizeCheckout(input);
  const idempotencyKey = "v2." + secret();
  return runTransaction(strapi, async (trx) => {
    const customerId = await checkoutCustomer(strapi, trx, customerSessionDigest, sessionVersion, options);
    const expiresAt = await guestSession(strapi, trx, sessionDigest, { create, renew: true });
    await strapi.db.query(ATTEMPT).create({
      data: {
        attemptKey: idempotencyKey, sessionDigest, sessionVersion, customerId, asGuest, requestHash: requestHash(checkout, customerId),
        purchaseBinding: asGuest ? guestPurchaseBinding(strapi, idempotencyKey, { sessionDigest, customerSessionDigest }) : null,
        expiresAt: Date.now() + ATTEMPT_LIFETIME,
      },
    });
    return { idempotencyKey, expiresAt };
  });
}

async function verifyAccepted(strapi, order, actor, checkout, replayOnly) {
  if (!order || order.checkoutVersion !== 2) throw denied();
  const orderDocumentId = order.documentId;
  const index = await strapi.db.query(INDEX).findOne({ where: { orderDocumentId } });
  const access = await authorize(strapi, index, actor);
  if (!["guest", "attached", "checkout"].includes(access.source) || access.access !== "manage") throw denied();
  const event = await strapi.db.query(EVENT).findOne({ where: { orderDocumentId, revision: 1, kind: "created" } });
  if (!event?.receipt || event.receipt.transaction_id !== String(order.id)) throw unavailable();
  const originalCustomer = access.source === "checkout" ? access.customerId : null;
  const initial = originalCustomer && await readPricing(strapi, orderDocumentId, 1);
  if (replayOnly && !checkout.pricingVersion && ["estimated", "unknown"].includes(initial?.quote.packingState)) {
    checkout = { ...checkout, contactMode: order.contactMode, paymentMethod: order.paymentMethod };
  }
  if (!matchesAccepted(order.requestHash, checkout, originalCustomer, event.receipt,
    order.promocodeSnapshot?.quoteId, initial?.privateTerms.consent)) throw conflict();
  const noCall = order.contactMode === "noCall" && ["estimated", "unknown"].includes(initial?.quote.packingState);
  return { ok: true, ref: access.ref, status: order.orderStatus, revision: order.revision, receipt: event.receipt,
    ...(noCall && { noCall: true }) };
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
    const table = strapi.db.metadata.get(ATTEMPT).tableName;
    const attempt = await trx(table).where({ attempt_key: idempotencyKey }).forUpdate().first();
    const existing = await orderByKey(strapi, idempotencyKey);
    if (existing) {
      await verifyAccepted(strapi, existing, actor, checkout, options.replayOnly);
      return { replayed: true };
    }
    if (!attempt || attempt.session_digest !== sessionDigest) throw denied();
    if (!enabled(strapi)) throw unavailable();
    const customerId = await checkoutCustomer(strapi, trx, customerSessionDigest, attempt.session_version, {
      asGuest: attempt.as_guest, accountCookiePresent: options.accountCookiePresent,
    });
    if (customerId !== attempt.customer_id) throw changed();
    const expiresAt = await guestSession(strapi, trx, sessionDigest);
    // A retired hash cannot match a late submission. Report failure only after this transaction commits.
    const retire = async (failure) => {
      const count = await trx(table).where({ id: attempt.id }).update({ request_hash: "retired" });
      if (count !== 1) throw unavailable();
      return { failure };
    };
    if (options.replayOnly || Number(attempt.expires_at) <= Date.now() || attempt.request_hash !== requestHash(checkout, customerId)) {
      return retire(new PortalError(409, "ATTEMPT_UNUSED"));
    }
    if (options.paused) throw new PortalError(503, "ORDERS_PAUSED");
    if (options.rateLimited) throw new PortalError(429, "RATE_LIMITED");
    let order, context;
    try {
      context = await pricingContext({ strapi, customerId, sessionVersion: attempt.session_version }, checkout);
      order = await strapi.db.savepoint(() => submission.run(context, () => strapi.documents(ORDER_UID).create({
        data: orderData(checkout, idempotencyKey, customerId),
      })));
    } catch (error) {
      if (error instanceof PortalError && error.message === "TOTAL_CHANGED" && context?.replacement) {
        error.details = { quote: await context.replacement() };
      }
      if ((error instanceof PortalError && ["TOTAL_CHANGED", "PROMOCODE_CHANGED"].includes(error.message)) ||
          ["OUT_OF_STOCK", "PROMOCODE_INVALID", "PROMOCODE_CHANGED"].includes(error.details?.code)) return retire(error);
      throw error;
    }
    const stored = await orderByKey(strapi, idempotencyKey);
    if (stored?.id !== order.id || !stored.stockReserved) throw unavailable();
    if (context.sale) await savePricing(strapi, stored.documentId, 1, context.sale.quote, context.sale.privateTerms);
    const owner = await recordOwner(strapi, stored, customerId);
    if (!customerId) {
      const current = attempt.as_guest ? guestPurchaseBinding(strapi, idempotencyKey, actor) : null;
      // Null allows an ordinary guest claim. A changed pair must stay ineligible even without a customer cookie.
      const binding = current !== attempt.purchase_binding ? "changed" : current && guestPurchaseBinding(strapi, owner.ref, actor);
      await grantGuest(strapi, stored.documentId, sessionDigest, expiresAt, binding);
    }
    await recordEvent(strapi, stored, "created", checkout.contactMode === "noCall" ? "system" : owner.source, {
      ...orderReceipt(stored, context.sale?.quote), purchaseId: secret(),
    });
    await strapi.db.query(ATTEMPT).delete({ where: { id: attempt.id } });
    created = { documentId: stored.documentId, ref: owner.ref };
    return { replayed: false };
  }, {
    isSaved: async () => Boolean(created && (await orderByKey(strapi, idempotencyKey))?.documentId === created.documentId),
  });
  if (result?.failure) throw result.failure;
  const stored = await orderByKey(strapi, idempotencyKey);
  if (!stored || (created && created.documentId !== stored.documentId)) throw unavailable();
  const saved = await verifyAccepted(strapi, stored, actor, checkout, options.replayOnly);
  if (created && created.ref !== saved.ref) throw unavailable();
  return { ...saved, replayed: result?.replayed ?? !created };
}

module.exports = { prepareCheckout, submitOrder };
