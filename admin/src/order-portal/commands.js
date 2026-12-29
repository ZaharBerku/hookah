"use strict";

const { ORDER_UID } = require("../api/order/utils/order-domain");
const { withOrderRef, authorize, guestSession, orderView } = require("./access");
const { recordChange } = require("./events");
const { ACTION, ACCESS, hash, denied, PortalError } = require("./types");

async function executeOrderAction(strapi, session, command) {
  const { ref, kind, actionId, expectedRevision, payload } = command ?? {};
  if (typeof actionId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(actionId) || !Number.isSafeInteger(expectedRevision)) {
    throw new PortalError(400, "INVALID_ACTION");
  }
  return withOrderRef(strapi, ref, async (context, record, order) => {
    await guestSession(strapi, context.trx, session.sessionDigest);
    const actor = await authorize(strapi, record, session);
    if (actor.source !== "guest") throw denied();
    const orderDocumentId = order.documentId;
    const actionKey = hash(JSON.stringify([orderDocumentId, session.sessionDigest, actionId]));
    const fingerprint = hash(JSON.stringify({ kind, expectedRevision, payload }));
    const actions = strapi.db.query(ACTION);
    const saved = await actions.findOne({ where: { actionKey } });
    if (saved) {
      if (saved.fingerprint !== fingerprint) throw new PortalError(409, "ACTION_CONFLICT");
      return { outcome: saved.outcome, view: await orderView(strapi, context.trx, actor, order) };
    }
    if (order.revision !== expectedRevision) throw new PortalError(409, "STALE_ORDER");
    if (kind !== "cancelTransfer" || !payload || typeof payload !== "object" || Object.keys(payload).length) {
      throw new PortalError(400, "INVALID_ACTION");
    }
    const updated = await strapi.db.query(ACCESS).update({
      where: { orderDocumentId, sessionDigest: session.sessionDigest },
      data: { transferDigest: null, transferExpiresAt: null },
    });
    if (!updated) throw denied();
    await recordChange(strapi, context, kind, actor.source);
    const outcome = { accepted: true };
    await actions.create({ data: { orderDocumentId, actionKey, fingerprint, outcome } });
    const current = await strapi.db.query(ORDER_UID).findOne({ where: { documentId: orderDocumentId } });
    return { outcome, view: await orderView(strapi, context.trx, actor, current) };
  });
}

module.exports = { executeOrderAction };
