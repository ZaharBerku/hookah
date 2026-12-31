"use strict";

const { randomUUID } = require("node:crypto");
const { runTransaction } = require("../database/transaction");
const { isDigest, resolveCustomer } = require("../customer-account/sessions");
const { enabled: accountEnabled } = require("../customer-account/types");
const { requireOwner } = require("../customer-account/ownership");
const { STATUS } = require("../api/order/utils/order-domain");
const { runLockedOrder, ORDER_UID } = require("../api/order/utils/order-stock");
const { pendingProposal } = require("./changes");
const { checkoutOwnerKey } = require("./checkout");
const { transferWindow } = require("./delivery");
const { handoff, blocksDispatch, canFollowUp, latestProposal } = require("./fulfillment");
const { settledPurchase } = require("./commerce");
const { readPayments } = require("./settlement");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { orderAccess, presentOrder } = require("./presentation");
const { getChangeTables, readChanges } = require("../api/order/utils/order-change-log");
const { loadTracking } = require("./parcels");
const { SESSION, ACCESS, INDEX, EVENT, secret, hash, denied, changed } = require("./types");

const LIFETIME = 30 * 24 * 60 * 60_000;
const opaque = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value);
const table = (strapi, trx, uid) => trx(strapi.db.metadata.get(uid).tableName);

async function guestSession(strapi, trx, sessionDigest, { create = false, renew = false } = {}) {
  if (!isDigest(sessionDigest)) throw denied();
  const sessions = () => table(strapi, trx, SESSION);
  const expiresAt = Date.now() + LIFETIME;
  if (create) {
    await sessions().insert({ session_digest: sessionDigest, expires_at: expiresAt })
      .onConflict("session_digest").ignore();
  }
  const current = await sessions().where({ session_digest: sessionDigest }).forUpdate().first();
  if (!current || Number(current.expires_at) <= Date.now()) throw denied();
  if (!renew) return Number(current.expires_at);
  await sessions().where({ id: current.id }).update({ expires_at: expiresAt });
  await table(strapi, trx, ACCESS).where({ session_digest: sessionDigest })
    .where("expires_at", ">", Date.now()).update({ expires_at: expiresAt });
  return expiresAt;
}

const openGuest = (strapi, sessionDigest, options) => runTransaction(strapi, async (trx) =>
  ({ expiresAt: await guestSession(strapi, trx, sessionDigest, options) }));

async function revokeGuest(strapi, sessionDigest) {
  if (!isDigest(sessionDigest)) return;
  await runTransaction(strapi, async (trx) => {
    await table(strapi, trx, SESSION).where({ session_digest: sessionDigest }).delete();
    await table(strapi, trx, ACCESS).where({ session_digest: sessionDigest }).update({ session_digest: null, expires_at: 0 });
  });
}

const guestPurchaseBinding = (strapi, scope, { sessionDigest, customerSessionDigest }) =>
  isDigest(customerSessionDigest) && !accountEnabled(strapi)
    ? hash(JSON.stringify([scope, sessionDigest, customerSessionDigest]))
    : null;

const grantGuest = (strapi, orderDocumentId, sessionDigest, expiresAt, purchaseBinding) =>
  strapi.db.query(ACCESS).create({ data: { orderDocumentId, sessionDigest, expiresAt, purchaseBinding } });

const isGuest = (record) => record?.source === "guest" && !record.customerId && record.access === "none";

const activeGuest = (strapi, sessionDigest) => isDigest(sessionDigest) && strapi.db.query(SESSION).findOne({
  where: { sessionDigest, expiresAt: { $gt: Date.now() } }, select: ["id"],
});

async function authorize(strapi, record, session, { purchase = false, trx } = {}) {
  const { sessionDigest, customerSessionDigest } = session;
  if (!isGuest(record)) return requireOwner(strapi, record, customerSessionDigest);
  if (!isDigest(sessionDigest)) throw denied();
  const guest = await strapi.db.query(ACCESS).findOne({
    where: { orderDocumentId: record.orderDocumentId, sessionDigest, expiresAt: { $gt: Date.now() } },
  });
  if (!guest) throw denied();
  if (purchase && guest.purchaseBinding != null) {
    if (record.revision !== 1 || guest.purchaseBinding !== guestPurchaseBinding(strapi, record.ref, session)) throw denied();
    await guestSession(strapi, trx, sessionDigest);
  } else {
    if (purchase && customerSessionDigest) throw denied();
    if (!await activeGuest(strapi, sessionDigest)) throw denied();
  }
  return {
    ref: record.ref, access: "manage", source: "guest",
    transferActive: Boolean(guest.transferDigest && Number(guest.transferExpiresAt) > Date.now()),
    transferVersion: guest.transferVersion,
  };
}

async function withOrderRef(strapi, ref, work) {
  if (!opaque(ref)) throw denied();
  const index = strapi.db.query(INDEX);
  const record = await index.findOne({ where: { ref } });
  const documentId = record?.orderDocumentId;
  const orders = strapi.db.query(ORDER_UID);
  const order = record && await orders.findOne({ select: ["id"], where: { documentId } });
  if (!order) throw denied();
  const result = await runLockedOrder(strapi, order.id, async (context) => {
    const current = await index.findOne({ where: { ref, orderDocumentId: documentId } });
    if (!current) throw denied();
    return work(context, current, await orders.findOne({ where: { documentId } }));
  });
  if (!result) throw denied();
  return result;
}

async function checkIdentity(strapi, session) {
  if (!session.sessionVersion) return;
  const current = await resolveCustomer(strapi, session.customerSessionDigest);
  if (current?.sessionVersion !== session.sessionVersion) throw changed();
}

async function orderView(strapi, trx, actor, order) {
  const events = await strapi.db.query(EVENT).findMany({
    where: { orderDocumentId: order.documentId }, orderBy: { revision: "asc" },
    select: ["eventKey", "orderStatus", "kind", "actor", "createdAt"],
  });
  const changes = await readChanges(trx, getChangeTables(strapi), order.id, { timeline: true });
  const tracking = await loadTracking(strapi, trx, order);
  const snapshot = order.contentRevision && await readPricing(strapi, order.documentId, order.contentRevision);
  const payments = snapshot && (await readPayments(strapi, [order])).get(order.documentId);
  const view = presentOrder(actor, { ...order, events, changes, tracking, payments, pricing: snapshot?.quote });
  if (!snapshot || actor.source !== "checkout" || actor.access !== "manage" ||
      snapshot.privateTerms.ownerKey !== checkoutOwnerKey(order, actor.customerId)) return view;
  const proposal = await pendingProposal(strapi, order, tracking, events);
  const latest = snapshot.quote.requiresCheck && await latestProposal(strapi, order.documentId);
  const tracked = tracking.shipments.length || events.some(handoff);
  const transfer = transferWindow(strapi, order, snapshot.quote, view.money, tracked || blocksDispatch(latest));
  const purchase = await settledPurchase(strapi, order, snapshot, actor.sessionVersion, proposal);
  return {
    ...view,
    ...(purchase && { settledPurchase: purchase }),
    ...(transfer && { transfer: { ...transfer, sessionVersion: actor.sessionVersion } }),
    ...(snapshot.quote.requiresCheck && {
      packing: {
        checked: order.checkedRevision === order.contentRevision,
        pending: !!view.money.packingPending,
        ...(!tracked && canFollowUp(latest, order, snapshot.quote, view.money) && {
          followUp: { proposalId: latest.proposalId, sessionVersion: actor.sessionVersion },
        }),
        decision: order.orderStatus === STATUS.cancelled || latest?.state === "superseded" ? null : latest?.payload?.decision ?? null,
        previousTotalKop: order.orderStatus === STATUS.cancelled ? null : snapshot.quote.previousTotalKop ?? null,
      },
    }),
    ...(proposal && { proposal: { ...proposal, sessionVersion: actor.sessionVersion } }),
  };
}

const readOrder = (strapi, session, ref, { minimal = false } = {}) =>
  withOrderRef(strapi, ref, async ({ trx }, record, order) => {
    await checkIdentity(strapi, session);
    const actor = await authorize(strapi, record, session);
    if (minimal) return orderAccess(actor, order);
    const view = await orderView(strapi, trx, actor, order);
    // The order lock protects the grant, but a session can end while the view loads.
    const current = await authorize(strapi, record, session);
    if (current.sessionVersion !== actor.sessionVersion) throw denied();
    return view;
  });

const issueTransferCode = (strapi, ref, sessionDigest) => withOrderRef(strapi, ref, async ({ trx }, record) => {
  if (!isGuest(record)) throw denied();
  await guestSession(strapi, trx, sessionDigest);
  await authorize(strapi, record, { sessionDigest });
  const code = secret();
  const transferVersion = randomUUID();
  const expiresAt = Date.now() + LIFETIME;
  const saved = await strapi.db.query(ACCESS).update({
    where: { orderDocumentId: record.orderDocumentId, sessionDigest },
    data: { transferDigest: hash(code), transferExpiresAt: expiresAt, transferVersion },
  });
  if (!saved) throw denied();
  return { code, expiresAt, transferVersion };
});

async function restore(strapi, code, newSession) {
  if (!opaque(code) || !isDigest(newSession)) throw denied();
  const transferDigest = hash(code);
  const candidate = await strapi.db.query(ACCESS).findOne({ where: { transferDigest } });
  if (!candidate) throw denied();
  const orderDocumentId = candidate.orderDocumentId;
  const match = await strapi.db.query(INDEX).findOne({ where: { orderDocumentId } });
  return withOrderRef(strapi, match?.ref, async ({ trx }, record) => {
    if (!isGuest(record)) throw denied();
    const expiresAt = await guestSession(strapi, trx, newSession);
    const moved = await table(strapi, trx, ACCESS)
      .where({ order_document_id: orderDocumentId, transfer_digest: transferDigest })
      .where("transfer_expires_at", ">", Date.now())
      .update({ session_digest: newSession, expires_at: expiresAt, transfer_digest: null, transfer_expires_at: null, transfer_version: null });
    if (moved !== 1) throw denied();
    await table(strapi, trx, INDEX).where({ order_document_id: orderDocumentId }).increment("revision");
    return { ref: record.ref, expiresAt };
  });
}

module.exports = {
  guestSession, activeGuest, openGuest, revokeGuest, guestPurchaseBinding, grantGuest, authorize,
  withOrderRef, readOrder, orderView, issueTransferCode, restore,
};
