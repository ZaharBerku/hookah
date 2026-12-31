"use strict";

const { getTable, tableOf } = require("../api/order/utils/order-tables");
const { EVENT, hash } = require("../order-portal/types");
const { uncertainContents } = require("./evidence");
const { packedReceipts } = require("./packed");
const { SHIPMENTS, recipientKey, trackingConfig } = require("./store");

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

function latestAssignments(parcels) {
  const owners = new Map();
  let lastClaim = 0;
  for (const { reference, positions, claim = 0 } of parcels) {
    lastClaim = Math.max(lastClaim, claim);
    for (const position of positions) {
      const owner = owners.get(position);
      if (!owner || claim > owner.claim) owners.set(position, { reference, claim });
      else if (claim === owner.claim) owner.reference = null;
    }
  }
  // Live lists are disjoint. Only a competing assignment needs a new sequence number.
  for (const parcel of parcels) {
    if (parcel.slot == null || parcel.unlisted) continue;
    if (parcel.positions.some((position) => owners.get(position).reference !== parcel.reference)) {
      parcel.claim = lastClaim + 1;
      for (const position of parcel.positions) owners.set(position, parcel);
    }
  }
  return owners;
}

function pendingLabel(current, previous) {
  const next = { ...previous, ...current };
  if (current.positions.length) delete next.unlisted;
  else if (previous?.positions.length) {
    next.positions = previous.positions;
    next.unlisted = true;
  }
  return next;
}

function allocate(order, previous, shipments, complete, now) {
  const key = recipientKey(order);
  const prior = previous?.parcels ?? [];
  const waiting = (previous?.pending ?? []).filter((parcel) => !parcel.correction);
  const corrections = new Map((previous?.pending ?? []).filter((parcel) => parcel.correction)
    .map((parcel) => [parcel.reference, { ...parcel, slot: null }]));
  const reserved = new Set();
  for (const parcel of [...prior, ...waiting]) {
    reserved.add(parcel.reference);
    for (const alias of parcel.aliases ?? []) reserved.add(alias);
  }

  const active = new Map();
  const slots = new Map();
  const delivered = new Set();
  for (const shipment of shipments) {
    const { ttn, slot, positions, collectedFor } = shipment;
    const reference = hash(order.documentId + ":" + ttn);
    const current = { reference, slot, positions: positions ?? [] };
    if (shipment.carrier && uncertainContents(shipment, now)) current.uncertain = true;
    active.set(reference, current);
    slots.set(slot, current);
    if (collectedFor === key && (complete || positions?.length)) delivered.add(reference);
  }

  const unmatched = new Map(active);
  function follow(parcel, received) {
    const references = [parcel.reference, ...(parcel.aliases ?? [])];
    // When corrected labels coexist, prefer the receipt itself, then the oldest active label.
    const exact = active.get(parcel.receivedAs) ?? active.get(references.findLast((ref) => active.has(ref)));
    const replacement = slots.get(parcel.slot);
    const current = exact ?? (reserved.has(replacement?.reference) ? null : replacement);
    // A vacated slot can preserve a prior receipt, but cannot assign missing goods to a new label.
    if (!current || !unmatched.delete(current.reference)) {
      return received && !slots.has(parcel.slot) ? parcel : { ...parcel, slot: null };
    }
    const next = { ...parcel, reference: current.reference, slot: current.slot };
    const aliases = references.filter((ref) => !active.has(ref));
    if (aliases.length) next.aliases = aliases;
    else delete next.aliases;
    if (current.positions.length && (!received || delivered.has(current.reference))) {
      next.positions = current.positions;
      delete next.unlisted;
    } else if (!received && next.positions.length) next.unlisted = true;
    if (!received && current.uncertain) next.uncertain = true;
    return next;
  }

  const known = prior.map((parcel) => follow(parcel, true));
  // A corrected label cannot collect again, but it can still be carrying other goods.
  for (const { reference, receivedAs } of known) {
    const current = active.get(reference);
    if (!current || reference === receivedAs) continue;
    if (delivered.has(reference)) corrections.delete(reference);
    else if (current.positions.length || current.uncertain || corrections.has(reference)) {
      corrections.set(reference, { ...pendingLabel(current, corrections.get(reference)), correction: true });
    }
  }
  const assigned = new Set(prior.flatMap((parcel) => parcel.positions));
  const covered = new Set(previous?.positions?.filter((position) => !assigned.has(position)));
  for (const parcel of known) for (const position of parcel.positions) covered.add(position);

  const remaining = waiting.map((parcel) => follow(parcel, false));
  for (const current of unmatched.values()) {
    const next = pendingLabel(current, corrections.get(current.reference));
    corrections.delete(current.reference);
    delete next.correction;
    remaining.push(next);
  }
  remaining.push(...corrections.values());
  const owners = latestAssignments(remaining);
  const fresh = [];
  const pending = [];
  for (const parcel of remaining) {
    if (delivered.has(parcel.reference)) {
      // Resolve inherited goods only at delivery so a withdrawn assignment can reveal the previous one.
      if (parcel.unlisted) {
        parcel.positions = parcel.positions.filter((position) =>
          !covered.has(position) && owners.get(position).reference === parcel.reference);
        delete parcel.unlisted;
      }
      delete parcel.uncertain;
      parcel.receivedAs = parcel.reference;
      fresh.push(parcel);
    } else pending.push(parcel);
  }
  const positions = new Set([...covered, ...fresh.flatMap((parcel) => parcel.positions)]);
  const unreceived = [...owners.keys()].filter((position) => !positions.has(position));
  return { known, pending, fresh, covered, positions, unreceived };
}

function receiptSnapshot({ known, pending, fresh, covered, positions }, defer = false) {
  return {
    parcels: defer ? known : [...known, ...fresh],
    pending: defer ? [...pending, ...fresh] : pending,
    positions: [...(defer ? covered : positions)].sort((a, b) => a - b),
  };
}

async function receiptAllocation(strapi, db, order, payments, { complete = false, before, defer = false, now, parcels } = {}) {
  const previous = await lastReceipt(strapi, db, order, payments);
  // Capture sibling identities and their latest contents before a correction removes their rows.
  const base = before ? receiptSnapshot(allocate(order, previous, before, false, now), defer) : previous;
  const rows = await db(SHIPMENTS).where({ order_id: order.id }).orderBy("slot")
    .select("slot", "ttn", "positions", "collected_for");
  const shipments = rows.map((row) => ({
    slot: row.slot, ttn: row.ttn, positions: JSON.parse(row.positions), collectedFor: row.collected_for,
  }));
  if (parcels) return packedReceipts(strapi, db, order, previous, shipments, parcels);
  return { previous, ...allocate(order, base, shipments, complete) };
}

const collectedPositions = async (strapi, db, order, payments, parcels) => {
  const live = trackingConfig(strapi).mode === "live";
  if (!(await db.schema.hasTable(SHIPMENTS))) return { live, positions: [] };
  if (payments) {
    const { positions, known, fresh } = await receiptAllocation(strapi, db, order, payments, { parcels });
    return { live, positions: [...positions], ...(parcels && { received: [...known, ...fresh] }) };
  }
  const lists = await db(SHIPMENTS).where({ order_id: order.id, collected_for: recipientKey(order) })
    .whereNotNull("positions").pluck("positions");
  const positions = new Set(lists.flatMap((list) => JSON.parse(list)));
  return { live, positions: [...positions].sort((a, b) => a - b) };
};

module.exports = { collectedPositions, receiptAllocation, receiptSnapshot };
