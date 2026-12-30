"use strict";

const { isDeepStrictEqual } = require("node:util");
const { errors } = require("@strapi/utils");
const { parseOrderItems } = require("../api/order/utils/order-pricing");
const { ORDER_REFRESH_UID, STATUS, isBasketClosed, isDispatched } = require("../api/order/utils/order-domain");
const { readPricing } = require("../customer-account/pricing-snapshot");
const { PROPOSAL, withCustomerAccess } = require("../customer-account/types");
const { verifiedRecipient } = require("../order-tracking/evidence");
const { SHIPMENTS } = require("../order-tracking/store");
const { finalPrice, agreedMoney, readPayments } = require("./settlement");
const { recordChange } = require("./events");
const { EVENT } = require("./types");

async function currentSale(strapi, { row, orders: { columns: c } }) {
  if (row[c.checkoutVersion] !== 2) return null;
  const snapshot = await readPricing(strapi, row[c.documentId], row[c.contentRevision]);
  if (!snapshot && parseOrderItems(row[c.order])?.some((line) => line?.salePricing)) {
    throw new errors.ValidationError("Missing agreed order price");
  }
  return snapshot;
}

const latestProposal = (strapi, orderDocumentId) => withCustomerAccess(() => strapi.db.query(PROPOSAL).findOne({
  where: { orderDocumentId }, orderBy: { revision: "desc" }, select: ["id", "state", "payload", "revision", "proposalId"],
}));

const canFollowUp = (proposal, order, quote, money) => proposal?.state === "declined" &&
  proposal.payload.command.kind === "packing" && proposal.payload.decision === "decline" &&
  quote?.packingPending && !finalPrice(quote) && money.paidKop === 0 &&
  order.stockReserved && !isBasketClosed(order.orderStatus);

const blocksDispatch = (proposal) => proposal?.state === "pending" ||
  (!!proposal?.payload.missing?.length && proposal.payload.reconcile !== true);

const awaitsCheck = (order, quote) => quote?.requiresCheck && order.checkedRevision !== order.contentRevision;

// A recipient correction invalidates dispatch permission, but not a checked sale already in transit.
async function checkedDispatch(strapi, order, sale) {
  if (!awaitsCheck(order, sale.quote) || order.orderStatus === STATUS.cancelled) return false;
  const history = await withCustomerAccess(() => strapi.db.query(EVENT).findMany({
    where: { orderDocumentId: order.documentId, kind: { $in: ["checkContents", "handoff", "status"] } },
    select: ["kind", "actor", "orderStatus", "contentRevision"], orderBy: { revision: "asc" },
  }));
  const movement = history.findLastIndex((event) => handoff(event) ||
    (isDispatched(order.orderStatus) && event.kind === "status" && isDispatched(event.orderStatus)));
  if (movement < 1) return false;
  const check = history.slice(0, movement).findLast((event) => event.kind === "checkContents");
  if (!check) return false;
  const revision = check.contentRevision;
  if (revision === order.contentRevision) return true;
  const checked = await readPricing(strapi, order.documentId, revision);
  return isDeepStrictEqual(checked?.quote, sale.quote) && isDeepStrictEqual(checked.privateTerms, sale.privateTerms);
}

async function dispatchHeld(strapi, context, snapshot) {
  const { row, orders: { columns: c }, completing } = context;
  if (row[c.checkoutVersion] !== 2) return false;
  const sale = snapshot === undefined ? await currentSale(strapi, context) : snapshot;
  if (sale && (!finalPrice(sale.quote) || sale.quote.packingPending)) return true;
  if (blocksDispatch(await latestProposal(strapi, row[c.documentId]))) return true;
  if (!sale?.quote.requiresCheck) return false;
  const order = Object.fromEntries(Object.entries(c).map(([field, column]) => [field, row[column]]));
  if (!order.stockReserved || (awaitsCheck(order, sale.quote) && !(completing && await checkedDispatch(strapi, order, sale)))) return true;
  const payments = (await readPayments(strapi, [order])).get(order.documentId);
  const money = agreedMoney(order, sale.quote, payments);
  return money.refundDueKop > 0 || (order.paymentMethod === "transfer" && money.collectibleKop > 0);
}

const handoff = (event) => event.kind === "handoff" ||
  (event.kind === "status" && event.actor === "carrier" && isDispatched(event.orderStatus));

const carrierEvents = (strapi, orderDocumentId) => withCustomerAccess(() => strapi.db.query(EVENT).findMany({
  where: { orderDocumentId, actor: "carrier" }, select: ["orderDocumentId", "kind", "actor", "orderStatus"],
}));

async function shipmentRestrictions(strapi, trx, orders) {
  const restrictions = new Map();
  if (!orders.length) return restrictions;
  const documents = new Map(orders.map(({ id, documentId }) => [id, documentId]));
  const assigned = await trx(SHIPMENTS).whereIn("order_id", [...documents.keys()]).distinct().pluck("order_id");
  for (const id of assigned) restrictions.set(documents.get(id), "basketTracked");
  const history = await carrierEvents(strapi, { $in: [...documents.values()] });
  for (const event of history) {
    if (handoff(event)) restrictions.set(event.orderDocumentId, "basketDispatched");
  }
  return restrictions;
}

async function basketRefusal(strapi, { trx, row, orders: { columns: c }, orderId }) {
  const status = row[c.orderStatus];
  if (status === STATUS.cancelled) return "orderCancelled";
  if (status === STATUS.done) return "orderDone";
  if (status === STATUS.shipped) return "basketDispatched";
  const documentId = row[c.documentId];
  return (await shipmentRestrictions(strapi, trx, [{ id: orderId, documentId }])).get(documentId);
}

const verifiedHandoff = (shipments, key, now) => shipments.some((shipment) => {
  const { carrier } = shipment;
  return shipment.collectedFor === key || (carrier?.recipientKey === key &&
    Number.isSafeInteger(carrier.checkedAt) && carrier.checkedAt > 0 && carrier.checkedAt <= now &&
    ["accepted", "delivered"].includes(carrier.stage) && verifiedRecipient(shipment, key));
});

// A label correction can erase a parcel. Only a verified handoff can release a dispatch hold.
async function recordCarrierProgress(strapi, context, { verified, unverifiedMovement, uncertain }) {
  const { row, orders: { columns: c }, orderId } = context;
  const documentId = row[c.documentId];
  if (row[c.checkoutVersion] !== 2) return;
  const history = await carrierEvents(strapi, documentId);
  if (history.some(({ kind }) => kind === "handoff")) return;
  const confirmed = verified || history.some(handoff);
  if (!confirmed) {
    if (isDispatched(row[c.orderStatus]) || history.some(({ kind }) => kind === "carrierMovement")) return;
    const ambiguous = history.some(({ kind }) => kind === "refundUncertain");
    const method = row[c.paymentMethod];
    if (unverifiedMovement) {
      if (method !== "cod" && !ambiguous) return;
    } else if (!uncertain || ambiguous || !["cod", "transfer"].includes(method)) return;
  }
  if (!await currentSale(strapi, context)) return;
  if (!confirmed) return recordChange(strapi, context, unverifiedMovement ? "carrierMovement" : "refundUncertain", "carrier");
  const latest = await latestProposal(strapi, documentId);
  if (blocksDispatch(latest)) {
    await withCustomerAccess(() => strapi.db.query(PROPOSAL).update({
      where: { id: latest.id },
      data: { state: latest.state === "pending" ? "superseded" : latest.state, payload: { ...latest.payload, reconcile: true } },
    }));
    await strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { proposal: true });
  }
  await recordChange(strapi, context, "handoff", "carrier");
}

async function retireTrackedProposal(strapi, context) {
  const { row, orders: { columns: c }, orderId } = context;
  if (row[c.checkoutVersion] !== 2) return;
  const { count } = await withCustomerAccess(() => strapi.db.query(PROPOSAL).updateMany({
    where: { orderDocumentId: row[c.documentId], state: "pending" }, data: { state: "superseded" },
  }));
  if (count) {
    await recordChange(strapi, context, "proposal", "command");
    await strapi.service(ORDER_REFRESH_UID).schedule(context, orderId, { proposal: true });
  }
}

module.exports = {
  currentSale, latestProposal, dispatchHeld, basketRefusal, shipmentRestrictions, handoff, awaitsCheck, checkedDispatch, blocksDispatch,
  canFollowUp, verifiedHandoff, recordCarrierProgress, retireTrackedProposal,
};
