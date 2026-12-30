"use strict";

const { isDeepStrictEqual } = require("node:util");
const { STATUS, isBasketClosed } = require("../api/order/utils/order-domain");
const { PROPOSAL, withCustomerAccess } = require("../customer-account/types");
const { updateBuyerIndex } = require("../customer-account/order-index");
const { readPricing, savePricing } = require("../customer-account/pricing-snapshot");
const { EVENT } = require("./types");

const contactFields = ["name", "lastName", "phoneNumber", "deliveryType", "address", "department", "street", "house", "apartment"];
const protectedFields = [
  "checkoutVersion", "revision", "contentRevision", "otherRecipient", "contactMode", "paymentMethod", "comment",
  "termsSnapshot", "promocodeSnapshot", "promoTerms", "takenAt", "takenBy", "checkedRevision", "checkedAt", "checkedBy",
];

const recordEvent = (strapi, { documentId, orderStatus, revision, contentRevision }, kind, actor, receipt) =>
  withCustomerAccess(() => strapi.db.query(EVENT).create({
    data: {
      orderDocumentId: documentId, eventKey: documentId + ":" + revision,
      kind, actor, orderStatus, revision, contentRevision, receipt,
    },
  }));

async function advanceProposal(strapi, orderDocumentId, revision, { kind, retire }) {
  await withCustomerAccess(async () => {
    const proposals = strapi.db.query(PROPOSAL);
    const pending = await proposals.findOne({ where: { orderDocumentId, state: "pending" } });
    if (!pending) return;
    const { payload } = pending;
    const current = pending.revision === revision - 1;
    if (!current && ["carrierMovement", "refundUncertain", "parcelAllocation"].includes(kind)) return;
    const data = retire || !current
      ? { state: "superseded" }
      : { revision, payload: { ...payload, proposal: { ...payload.proposal, revision } } };
    await proposals.update({ where: { id: pending.id }, data });
  });
}

async function recordChange(strapi, { trx, row, orders }, kind, actor, { content = false, status, accepting = false, receipt } = {}) {
  const c = orders.columns;
  if (row[c.checkoutVersion] !== 2) return;
  const revision = row[c.revision] + 1;
  const contentRevision = row[c.contentRevision] + Number(content);
  const documentId = row[c.documentId];
  const query = trx(orders.name);
  if (orders.schema) query.withSchema(orders.schema);
  const saved = await query.where({ [c.documentId]: documentId, [c.revision]: row[c.revision] })
    .update({
      [c.revision]: revision, [c.updatedAt]: new Date(),
      ...(content && { [c.contentRevision]: contentRevision }),
      ...((content || status === STATUS.cancelled) && { [c.checkedAt]: null, [c.checkedBy]: null, [c.checkedRevision]: null }),
    });
  if (saved !== 1) throw new Error("The order revision was not saved");
  if (!accepting && !["proposal", "declined", "handoff"].includes(kind)) {
    const retire = kind === "items" || isBasketClosed(row[c.orderStatus]) || isBasketClosed(status);
    await advanceProposal(strapi, documentId, revision, { kind, retire });
  }
  await recordEvent(strapi, { documentId, orderStatus: status ?? row[c.orderStatus], revision, contentRevision }, kind, actor, receipt);
}

async function recordEdit(strapi, context, data, { status, statusChanged, reasonChanged, itemsChanged, actor }) {
  const { trx, orders, row } = context;
  const c = orders.columns;
  const touched = contactFields.filter((field) => Object.hasOwn(data, field) && !isDeepStrictEqual(row[c[field]], data[field]));
  if (touched.includes("phoneNumber")) await updateBuyerIndex(strapi, trx, row[c.documentId], data.phoneNumber);
  if (row[c.checkoutVersion] !== 2) return;
  const ctx = strapi.requestContext.get();
  if (ctx?.params?.model === "api::order.order" && ctx.method === "PUT" && ctx.state.orderRevision !== row[c.revision]) {
    ctx.throw(409, "The order has changed. Reload it before saving.");
  }
  if (!touched.length && !statusChanged && !reasonChanged && !itemsChanged) return;
  const kind = statusChanged ? "status" : itemsChanged ? "items" : reasonChanged ? "reason" : "contact";
  if (touched.length && !itemsChanged) {
    const previous = await readPricing(strapi, row[c.documentId], row[c.contentRevision]);
    if (previous) await savePricing(strapi, row[c.documentId], row[c.contentRevision] + 1, previous.quote, previous.privateTerms);
  }
  await recordChange(strapi, context, kind, actor, {
    status, content: itemsChanged || touched.length > 0,
  });
}

module.exports = { contactFields, protectedFields, recordEvent, recordChange, recordEdit };
