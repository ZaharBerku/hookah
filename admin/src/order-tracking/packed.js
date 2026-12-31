"use strict";

const { isDeepStrictEqual } = require("node:util");
const { parseOrderItems } = require("../api/order/utils/order-pricing");
const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { withCustomerAccess } = require("../customer-account/types");
const { ACTION, hash } = require("../order-portal/types");
const { recipientKey } = require("./store");

const labelKey = (documentId, parcels, ttn) => hash(JSON.stringify(["parcel", documentId, parcels[0].confirmedAt, ttn]));
const positionsOf = (parcel) => parcel.allocations.map(({ lineId }) => lineId);

async function bindings(strapi, db, documentId, parcels, labels) {
  const actions = getTable(strapi, ACTION, ["actionKey", "outcome"]);
  const keys = new Map(labels.map((ttn) => [labelKey(documentId, parcels, ttn), ttn]));
  const { actionKey, outcome } = actions.columns;
  const rows = await tableOf(db, actions).whereIn(actionKey, [...keys.keys()]).select(actionKey, outcome);
  return new Map(rows.map((row) => {
    const value = typeof row[outcome] === "string" ? JSON.parse(row[outcome]) : row[outcome];
    return [keys.get(row[actionKey]), value.parcelId];
  }));
}

function singleParcelContents({ row, orders: { columns: c } }, { privateTerms, quote }) {
  const { parcels, lines } = privateTerms;
  if (parcels?.length !== 1) return null;
  const items = parseOrderItems(row[c.order]);
  if (!Array.isArray(items) || items.some((item) => !item?.lineId)) return null;
  const active = items.filter(({ quantity }) => quantity > 0).sort((a, b) => a.lineId - b.lineId);
  const allocations = active.map(({ lineId, quantity }) => ({ lineId, quantity }));
  if (!active.length || active.length !== quote.lines.length || !isDeepStrictEqual(allocations, parcels[0].allocations)) return null;
  const contents = [];
  for (const { lineId, compositeId, quantity } of active) {
    const agreed = quote.lines.find((line) => line.lineId === lineId);
    const product = lines[lineId - 1];
    if (!compositeId || agreed?.compositeId !== compositeId || agreed.quantity !== quantity) return null;
    if (product?.lineId !== lineId || product.compositeId !== compositeId || !product.productDocumentId || !product.variantKey) return null;
    contents.push([lineId, compositeId, product.productDocumentId, product.variantKey, quantity]);
  }
  return hash(JSON.stringify(contents));
}

async function reservedParcel(strapi, context, sale, ttn) {
  const { row, orders, trx } = context;
  const { parcels } = sale.privateTerms;
  const assigned = await bindings(strapi, trx, row[orders.columns.documentId], parcels, [ttn]);
  const parcelId = assigned.get(ttn);
  if (!parcels.some((parcel) => parcel.parcelId === parcelId)) return null;
  return { parcelId, confirmedAt: parcels[0].confirmedAt, contentsKey: singleParcelContents(context, sale) };
}

function sameSingleParcel(context, state, entry, sale) {
  const { row, orders: { columns: c } } = context;
  const { parcel } = entry.decision;
  return state.total === 1 && entry.slot === 1 && !state.shipments.length && state.reservations.length === 1 &&
    row[c.stockReserved] && row[c.checkedRevision] === row[c.contentRevision] &&
    parcel?.contentsKey && sale?.privateTerms.parcels?.length === 1 &&
    isDeepStrictEqual(entry.positions, positionsOf(sale.privateTerms.parcels[0])) &&
    parcel.contentsKey === singleParcelContents(context, sale);
}

async function packingAssignment(strapi, context, state, command, sale) {
  const { shipments, reservations } = state;
  const parcels = sale?.privateTerms.parcels;
  const outdated = reservations.find((entry) => entry.decision.parcel?.confirmedAt !== parcels?.[0]?.confirmedAt);
  if (outdated && !sameSingleParcel(context, state, outdated, sale)) {
    return shipments.some(({ slot }) => slot === outdated.slot) ? null : { releaseSlot: outdated.slot };
  }
  const { row, orders, trx } = context;
  const orderDocumentId = row[orders.columns.documentId];
  const { ttn, slot, total, positions, kind } = command;
  if (total !== parcels?.length || !ttn) return null;
  const assigned = await bindings(strapi, trx, orderDocumentId, parcels, [ttn, ...shipments.map((item) => item.ttn)]);
  const current = shipments.find((item) => item.slot === slot);
  const occupied = new Set(shipments.filter((item) => item.slot !== slot).map((item) => assigned.get(item.ttn)));
  if (occupied.has(undefined)) return null;
  let reserved;
  for (const entry of reservations) {
    const parcel = entry === outdated ? parcels[0] : entry.decision.parcel;
    if (!parcel) continue;
    if (parcel.confirmedAt !== parcels[0].confirmedAt || occupied.has(parcel.parcelId)) return null;
    if (entry.slot === slot) reserved = parcel.parcelId;
    else occupied.add(parcel.parcelId);
  }
  if (reserved && assigned.has(ttn) && assigned.get(ttn) !== reserved) return null;
  const available = parcels.filter((parcel) => !occupied.has(parcel.parcelId));
  // A known label follows its parcel across slots. Replacement preserves the outgoing parcel.
  const known = reserved ?? assigned.get(ttn) ?? (kind === "replace" && current ? assigned.get(current.ttn) : null);
  let parcel = known ? available.find((item) => item.parcelId === known) :
    available.length === 1 ? available[0] : parcels[slot - 1];
  if (!known && positions && occupied.has(parcel?.parcelId)) {
    const matches = available.filter((item) => isDeepStrictEqual(positionsOf(item), positions));
    if (matches.length !== 1) return null;
    [parcel] = matches;
  }
  if (!parcel || occupied.has(parcel.parcelId) || (positions && !isDeepStrictEqual(positions, positionsOf(parcel)))) return null;
  const { parcelId } = parcel;
  const actionKey = labelKey(orderDocumentId, parcels, ttn);
  return {
    positions: positionsOf(parcel),
    save: async () => {
      if (assigned.has(ttn)) return;
      await withCustomerAccess(() => strapi.db.query(ACTION).create({
        data: { orderDocumentId, actionKey, fingerprint: hash(parcelId), outcome: { parcelId } },
      }));
    },
  };
}

async function packedReceipts(strapi, db, order, previous, shipments, parcels) {
  const labels = await bindings(strapi, db, order.documentId, parcels, shipments.map(({ ttn }) => ttn));
  const key = recipientKey(order);
  const issued = new Set(shipments.filter((shipment) => shipment.collectedFor === key).map(({ ttn }) => labels.get(ttn)));
  const covered = new Set(previous?.parcels?.map(({ parcelId }) => parcelId));
  const known = [], fresh = [], pending = [];
  for (const parcel of parcels) {
    const { parcelId, allocations } = parcel;
    const group = covered.has(parcelId) ? known : issued.has(parcelId) ? fresh : pending;
    group.push({ parcelId, allocations, positions: positionsOf(parcel), reference: hash(order.documentId + ":" + parcelId) });
  }
  const positions = new Set([...known, ...fresh].flatMap((parcel) => parcel.positions));
  return { known, fresh, pending, positions, previous, packed: true };
}

module.exports = { packingAssignment, packedReceipts, reservedParcel };
