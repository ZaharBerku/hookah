"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { EVENT, hash } = require("../order-portal/types");
const { SHIPMENTS, recipientKey, trackingConfig } = require("./store");

async function lastReceipt(strapi, db, order, payments) {
  const last = payments.findLast(({ kind }) => kind === "collection");
  const events = getTable(strapi, EVENT, ["orderDocumentId", "revision", "kind", "receipt"]);
  const c = events.columns;
  const row = await tableOf(db, events).where({ [c.orderDocumentId]: order.documentId, [c.kind]: "parcelReceipt" })
    .where(c.revision, ">", last?.revision ?? 0).where(c.revision, "<=", order.revision)
    .orderBy(c.revision, "desc").first(c.receipt);
  const receipt = row?.[c.receipt] ?? last?.details;
  return typeof receipt === "string" ? JSON.parse(receipt) : receipt;
}

async function receiptAllocation(strapi, db, order, payments, complete = false) {
  const previous = await lastReceipt(strapi, db, order, payments);
  const key = recipientKey(order);
  const rows = await db(SHIPMENTS).where({ order_id: order.id }).orderBy("slot")
    .select("slot", "ttn", "positions", "collected_for");
  const active = new Map();
  const delivered = new Set();
  for (const row of rows) {
    const reference = hash(order.documentId + ":" + row.ttn);
    const positions = JSON.parse(row.positions) ?? [];
    active.set(reference, { reference, slot: row.slot, positions });
    if (row.collected_for === key && (complete || positions.length)) delivered.add(reference);
  }

  const prior = previous?.parcels ?? [];
  const references = new Set(prior.map((parcel) => parcel.reference));
  const replacements = new Map([...active.values()].filter((parcel) => !references.has(parcel.reference))
    .map((parcel) => [parcel.slot, parcel]));
  // Match the entire active list before a missing number can fall back to its former slot.
  const known = prior.map((parcel) => {
    const current = active.get(parcel.reference) ?? replacements.get(parcel.slot);
    if (!current) return parcel;
    if (!delivered.delete(current.reference)) return { ...parcel, slot: current.slot };
    return current.positions.length ? current : { ...current, positions: parcel.positions };
  });
  const fresh = [...delivered].map((reference) => active.get(reference));
  const assigned = new Set(prior.flatMap((parcel) => parcel.positions));
  const covered = new Set(previous?.positions.filter((position) => !assigned.has(position)));
  for (const parcel of known) for (const position of parcel.positions) covered.add(position);
  const positions = new Set([...covered, ...fresh.flatMap((parcel) => parcel.positions)]);
  return { previous, known, fresh, covered, positions };
}

const collectedPositions = async (strapi, db, order, payments) => {
  const live = trackingConfig(strapi).mode === "live";
  if (!(await db.schema.hasTable(SHIPMENTS))) return { live, positions: [] };
  if (payments) {
    const { positions } = await receiptAllocation(strapi, db, order, payments);
    return { live, positions: [...positions] };
  }
  const lists = await db(SHIPMENTS).where({ order_id: order.id, collected_for: recipientKey(order) })
    .whereNotNull("positions").pluck("positions");
  const positions = new Set(lists.flatMap((list) => JSON.parse(list)));
  return { live, positions: [...positions].sort((a, b) => a - b) };
};

module.exports = { collectedPositions, receiptAllocation };
