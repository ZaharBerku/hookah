"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { EVENT, hash } = require("../order-portal/types");
const { SHIPMENTS, recipientKey, trackingConfig } = require("./store");

const UNCERTAIN_CONTENTS = new Set(["accepted", "delivered", "return", "refused", "redirected", "linked"]);

async function lastReceipt(strapi, db, order, payments) {
  const last = payments.findLast(({ kind }) => kind === "collection");
  const events = getTable(strapi, EVENT, ["orderDocumentId", "revision", "kind", "receipt"]);
  const c = events.columns;
  const row = await tableOf(db, events).where(c.orderDocumentId, order.documentId)
    .whereIn(c.kind, ["parcelReceipt", "parcelAllocation"])
    .where(c.revision, ">", last?.revision ?? 0).where(c.revision, "<=", order.revision)
    .orderBy(c.revision, "desc").first(c.receipt);
  const receipt = row?.[c.receipt] ?? last?.details;
  return typeof receipt === "string" ? JSON.parse(receipt) : receipt;
}

function allocate(order, previous, shipments, complete) {
  const key = recipientKey(order);
  const prior = previous?.parcels ?? [];
  const waiting = previous?.pending ?? [];
  const byReference = new Map();
  for (const parcel of [...prior, ...waiting]) {
    byReference.set(parcel.reference, parcel);
    for (const alias of parcel.aliases ?? []) byReference.set(alias, parcel);
  }

  // Reserve exact matches for both received and outstanding parcels before using a slot.
  const matched = new Map();
  const occupied = new Set();
  const unmatched = new Map();
  const delivered = new Set();
  for (const { ttn, slot, positions, collectedFor, carrier } of shipments) {
    const reference = hash(order.documentId + ":" + ttn);
    const current = { reference, slot, positions: positions ?? [] };
    // A removed label can cast doubt on a whole-order receipt without proving handoff.
    if (UNCERTAIN_CONTENTS.has(carrier?.lastVerified?.stage ?? carrier?.stage)) current.uncertain = true;
    const parcel = byReference.get(reference);
    occupied.add(slot);
    if (!parcel) unmatched.set(slot, current);
    else if (reference === parcel.reference || !matched.has(parcel)) matched.set(parcel, current);
    if (collectedFor === key && (complete || positions?.length)) delivered.add(reference);
  }

  function follow(parcel, received) {
    const current = matched.get(parcel) ?? unmatched.get(parcel.slot);
    // A vacated slot can preserve a prior receipt, but cannot assign missing goods to a new label.
    if (!current) return received && !occupied.has(parcel.slot) ? parcel : { ...parcel, slot: null };
    unmatched.delete(current.slot);
    const next = { ...parcel, slot: current.slot };
    if (current.reference !== parcel.reference) {
      next.reference = current.reference;
      next.aliases = [parcel.reference, ...(parcel.aliases ?? []).filter((alias) => alias !== current.reference)];
    }
    if (current.positions.length && (!received || delivered.has(current.reference))) next.positions = current.positions;
    if (!received && current.uncertain) next.uncertain = true;
    return next;
  }

  const known = prior.map((parcel) => follow(parcel, true));
  const remaining = waiting.map((parcel) => follow(parcel, false));
  const fresh = [];
  const pending = [];
  for (const parcel of [...remaining, ...unmatched.values()]) {
    if (delivered.has(parcel.reference)) {
      delete parcel.uncertain;
      fresh.push(parcel);
    } else pending.push(parcel);
  }
  const assigned = new Set(prior.flatMap((parcel) => parcel.positions));
  const covered = new Set(previous?.positions?.filter((position) => !assigned.has(position)));
  for (const parcel of known) for (const position of parcel.positions) covered.add(position);
  const positions = new Set([...covered, ...fresh.flatMap((parcel) => parcel.positions)]);
  return { known, pending, fresh, covered, positions };
}

function receiptSnapshot({ known, pending, fresh, covered, positions }, defer = false) {
  return {
    parcels: defer ? known : [...known, ...fresh],
    pending: defer ? [...pending, ...fresh] : pending,
    positions: [...(defer ? covered : positions)].sort((a, b) => a - b),
  };
}

async function receiptAllocation(strapi, db, order, payments, { complete = false, before, defer = false } = {}) {
  const previous = await lastReceipt(strapi, db, order, payments);
  // Capture sibling identities and their latest contents before a correction removes their rows.
  const base = before ? receiptSnapshot(allocate(order, previous, before, false), defer) : previous;
  const rows = await db(SHIPMENTS).where({ order_id: order.id }).orderBy("slot")
    .select("slot", "ttn", "positions", "collected_for");
  const shipments = rows.map((row) => ({
    slot: row.slot, ttn: row.ttn, positions: JSON.parse(row.positions), collectedFor: row.collected_for,
  }));
  return { previous, ...allocate(order, base, shipments, complete) };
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

module.exports = { collectedPositions, receiptAllocation, receiptSnapshot };
