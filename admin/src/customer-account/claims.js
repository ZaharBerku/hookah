"use strict";

const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { afterCommit, runTransaction } = require("../database/transaction");
const { guestSession } = require("../order-portal/access");
const { PortalError } = require("../order-portal/types");
const { audit } = require("./audit");
const { fingerprint } = require("./email");
const { normalizeBuyerPhone } = require("./phone");
const { searchFields } = require("./order-index");
const { grantPurchases, identity, lockPurchases, ordersWithRights, removePurchases } = require("./ownership");
const { isDigest, lockUser } = require("./sessions");
const { AccountError, CLAIM, CUSTOMER, accountCapabilities } = require("./types");

const changed = () => new AccountError(409, "HISTORY_CHANGED");
const invalid = () => new AccountError(400, "INVALID_INPUT");
const profile = (strapi, customerId) => strapi.db.query(CUSTOMER).findOne({ where: { customerId } });
const claims = (strapi) => strapi.db.query(CLAIM);
const owned = (trx, customerId) => ordersWithRights(trx)
  .where("r.customer_id", customerId).whereIn("r.access", ["manage", "view"]).orderBy("o.id", "desc");
const card = { number: identity.number, createdAt: identity.createdAt, ref: "r.ref" };

function requireClaims(actor) {
  if (!accountCapabilities(actor).claims) throw new AccountError(409, "CLAIMS_PAUSED");
}

function exactPhone(strapi, query, phone) {
  const { phoneDigest, keyVersion } = searchFields(phone, strapi.config.get("order-portal"));
  return query.where({ "r.phone_digest": phoneDigest, "r.key_version": keyVersion, "r.match_state": "exact" });
}

async function guestPurchases({ strapi, trx, guestDigest }, phone, refs) {
  if (!isDigest(guestDigest) || !phone) return [];
  const now = Date.now();
  const query = exactPhone(strapi, ordersWithRights(trx), phone)
    .join({ a: "order_accesses" }, "a.order_document_id", "r.order_document_id")
    .join({ s: "order_sessions" }, "s.session_digest", "a.session_digest")
    .where({ "r.source": "guest", "r.access": "none", "a.session_digest": guestDigest })
    .whereNull("r.customer_id").where("a.expires_at", ">", now).where("s.expires_at", ">", now);
  if (refs) query.whereIn("r.ref", refs);
  const rows = await query.orderBy("o.id", "desc").select({ ...identity, ref: "r.ref", phone: "o.phone_number" });
  return rows.filter((row) => normalizeBuyerPhone(row.phone) === phone);
}

async function readHistory(actor, eligibleOnly = false) {
  if (typeof eligibleOnly !== "boolean") throw invalid();
  const { strapi, trx, customerId } = actor;
  const { phoneRevision, phoneE164 } = await profile(strapi, customerId);
  const orders = eligibleOnly ? [] : await owned(trx, customerId).select(card);
  const claimsEnabled = accountCapabilities(actor).claims;
  if (claimsEnabled && phoneE164) {
    const current = await trx("customer_claims").where({ customer_id: customerId })
      .first("claim_id", "last_order_id", trx.raw("candidates is not null as searched"));
    if (!current?.searched) scheduleSearch(actor, phoneRevision, current && {
      claimId: current.claim_id, lastOrderId: current.last_order_id,
    });
  }
  const eligible = claimsEnabled ? await guestPurchases(actor, phoneE164) : [];
  return { phoneRevision, orders, claimsEnabled, eligible: eligible.map(({ ref, number, createdAt }) => ({ ref, number, createdAt })) };
}

async function attachGuestOrders(actor, refs, phoneRevision) {
  requireClaims(actor);
  const { strapi, trx, customerId, guestDigest } = actor;
  if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length ||
    !refs.every((ref) => typeof ref === "string" && /^[a-zA-Z0-9_-]{43}$/.test(ref))) throw invalid();
  const buyer = await profile(strapi, customerId);
  if (buyer.phoneRevision !== phoneRevision) throw changed();
  const purchases = await guestPurchases(actor, buyer.phoneE164, refs);
  const ids = purchases.map((row) => row.documentId);
  if (ids.length !== refs.length || !await lockPurchases(trx, ids)) throw changed();
  try {
    await guestSession(strapi, trx, guestDigest);
  } catch (error) {
    if (error instanceof PortalError) throw changed();
    throw error;
  }
  const current = await guestPurchases(actor, buyer.phoneE164, refs);
  if (!isDeepStrictEqual(ids, current.map((row) => row.documentId))) throw changed();
  requireClaims(actor);
  await grantPurchases(trx, ids, customerId, "attached");
  await audit(actor, customerId, "attach", "guest_access", ids);
  return { accepted: true };
}

async function withBuyer(strapi, customerId, work, { allowInactive = false } = {}) {
  return runTransaction(strapi, async (trx) => {
    const buyer = await profile(strapi, customerId);
    const user = buyer && await lockUser(strapi, trx, buyer.userId);
    if (!user || (!allowInactive && (!user.confirmed || user.blocked))) throw changed();
    const current = await profile(strapi, customerId);
    if (!current || current.userId !== user.id) throw changed();
    const claim = await claims(strapi).findOne({ where: { customerId } });
    return work(trx, { ...current, email: user.email, blocked: user.blocked, unconfirmed: !user.confirmed }, claim);
  });
}

const contact = {
  ...identity, name: "o.name", lastName: "o.last_name", phone: "o.phone_number", recipient: "o.other_recipient",
  owner: "r.customer_id", access: "r.access", source: "r.source", revision: "r.revision",
};

const candidate = (strapi, buyer, row) => ({
  documentId: row.documentId,
  ...(row.resolved && { resolved: true }),
  evidence: fingerprint(strapi, "archive", buyer.email, buyer.name, buyer.lastName,
    row.number, row.phone, row.name, row.lastName, row.recipient,
    row.revision, row.access, row.owner, row.source, row.conflicts, row.overlap),
});

async function matchingOrders(strapi, trx, buyer, lastOrderId) {
  if (!buyer.phoneE164) return [];
  const query = exactPhone(strapi, ordersWithRights(trx), buyer.phoneE164);
  if (lastOrderId !== undefined) query.where("o.id", "<=", lastOrderId);
  const rows = await query.select(contact).orderBy("o.id");
  return rows.filter((row) => row.owner !== buyer.customerId && normalizeBuyerPhone(row.phone) === buyer.phoneE164);
}

const draft = ({ customerId, phoneRevision }) => ({ customerId, phoneRevision, claimId: randomUUID(), revision: 1 });

async function findHistoryCandidates(strapi, customerId, phoneRevision, request) {
  const permitted = () => accountCapabilities({ strapi, customerId }).claims;
  if (!permitted()) return;
  return withBuyer(strapi, customerId, async (trx, current, claim) => {
    if (!permitted() || !current.phoneE164 || current.phoneRevision !== phoneRevision) return;
    if (request && (claim?.claimId !== request.claimId || claim.candidates)) return;
    if (!request && claim) return;
    const rows = await matchingOrders(strapi, trx, current, request?.lastOrderId);
    const reviewed = await reviewRows(strapi, trx, current, rows);
    if (!permitted()) return;
    const data = { candidates: reviewed.map((row) => candidate(strapi, current, row)) };
    if (claim) await claims(strapi).update({ where: { customerId }, data });
    else await claims(strapi).create({ data: { ...draft(current), ...data } });
  });
}

function scheduleSearch(actor, phoneRevision, request) {
  afterCommit(actor, () => findHistoryCandidates(actor.strapi, actor.customerId, phoneRevision, request)
    .catch(() => actor.strapi.log.warn("Customer history search deferred")));
}

async function phoneChanged(actor, phone, phoneRevision) {
  const { strapi, customerId } = actor;
  await claims(strapi).deleteMany({ where: { customerId } });
  if (phone && accountCapabilities(actor).claims) scheduleSearch(actor, phoneRevision);
}

async function requestHistoryReview(actor) {
  requireClaims(actor);
  const { strapi, trx, customerId } = actor;
  const buyer = await profile(strapi, customerId);
  const existing = await claims(strapi).findOne({ where: { customerId }, select: ["requestedAt"] });
  if (!existing?.requestedAt) {
    const last = await trx("orders").orderBy("id", "desc").first("id");
    requireClaims(actor);
    const data = { ...draft(buyer), requestedAt: new Date(), lastOrderId: last?.id ?? 0, candidates: null };
    if (existing) await claims(strapi).update({ where: { customerId }, data });
    else await claims(strapi).create({ data });
    scheduleSearch(actor, buyer.phoneRevision, data);
  }
  return { accepted: true };
}

function verifyClaim(claim, buyer, claimId, expectedRevision) {
  if (!claim?.requestedAt || claim.phoneRevision !== buyer.phoneRevision ||
    claim.claimId !== claimId || claim.revision !== expectedRevision) throw changed();
}

async function pendingRows(strapi, trx, buyer, claim) {
  // Only a still-empty initial search may pick up a late index backfill.
  if (claim.revision === 1 && !claim.candidates?.length) return matchingOrders(strapi, trx, buyer, claim.lastOrderId);
  const entries = new Map(claim.candidates.map((entry) => [entry.documentId, entry]));
  const rows = await ordersWithRights(trx).whereIn("o.document_id", [...entries.keys()]).orderBy("o.id").select(contact);
  return rows.filter((row) => {
    const phone = normalizeBuyerPhone(row.phone);
    return (entries.get(row.documentId).resolved || row.owner !== buyer.customerId) && (!phone || phone === buyer.phoneE164);
  }).map((row) => ({ ...row, resolved: entries.get(row.documentId).resolved }));
}

const part = (name) => name?.trim().toLocaleLowerCase("uk-UA");

async function sharedPhone(strapi, trx, buyer) {
  if (!buyer.phoneE164) return null;
  const profiles = await strapi.db.query(CUSTOMER).findMany({
    select: ["id"], where: { phoneE164: buyer.phoneE164, customerId: { $ne: buyer.customerId } }, orderBy: { id: "asc" },
  });
  // Rejected and later purchases can establish a conflict without joining this request.
  const orders = await exactPhone(strapi, ordersWithRights(trx), buyer.phoneE164)
    .whereNot("r.customer_id", buyer.customerId).whereIn("r.access", ["manage", "view"])
    .orderBy("o.id").select("o.id", "o.phone_number", "r.customer_id", "r.revision");
  const owners = orders.filter((order) => normalizeBuyerPhone(order.phone_number) === buyer.phoneE164);
  return profiles.length || owners.length ? fingerprint(strapi, "overlap", profiles, owners) : null;
}

async function activeGuestOrders(trx, rows) {
  const ids = rows.filter((row) => row.source === "guest" && row.access === "none" && !row.owner)
    .map((row) => row.documentId);
  if (!ids.length) return new Set();
  const now = Date.now();
  return new Set(await trx({ a: "order_accesses" })
    .join({ s: "order_sessions" }, "s.session_digest", "a.session_digest")
    .whereIn("a.order_document_id", ids).where("a.expires_at", ">", now).where("s.expires_at", ">", now)
    .pluck("a.order_document_id"));
}

async function reviewRows(strapi, trx, buyer, rows) {
  if (!rows.length) return [];
  const namesDiffer = ["name", "lastName"].some((key) =>
    new Set([buyer, ...rows].map((entry) => part(entry[key])).filter(Boolean)).size > 1);
  const overlap = await sharedPhone(strapi, trx, buyer);
  const shared = overlap || rows.some((row) => row.owner && row.owner !== buyer.customerId);
  const guests = await activeGuestOrders(trx, rows);
  return rows.map((row) => {
    const conflicts = [];
    if (shared) conflicts.push("shared");
    if (!normalizeBuyerPhone(row.phone)) conflicts.push("legacy");
    if (namesDiffer || !part(row.name) || !part(buyer.name)) conflicts.push("name");
    if (row.recipient) conflicts.push("recipient");
    if (row.owner) conflicts.push("owned");
    if (guests.has(row.documentId)) conflicts.push("guest");
    if (row.access === "revoked") conflicts.push("revoked");
    return { ...row, conflicts, overlap };
  });
}

async function pendingReview(strapi, trx, buyer, claim) {
  const rows = await pendingRows(strapi, trx, buyer, claim);
  return reviewRows(strapi, trx, buyer, rows);
}

const reviewOrder = ({ documentId, number, name, lastName, phone, createdAt, owner, conflicts }) => ({
  documentId, number, name, lastName, phone, createdAt, conflicts, individual: conflicts.length > 0,
  ...(owner && { ownerId: owner }),
});

async function readClaim({ strapi }, customerId) {
  return withBuyer(strapi, customerId, async (trx, buyer, claim) => {
    const orders = await owned(trx, customerId).select({ ...identity, revision: "r.revision", source: "r.source" });
    const customer = { email: buyer.email, name: buyer.name, lastName: buyer.lastName, phone: buyer.phoneE164 };
    const result = { customerId, customer, orders, claim: null };
    if (buyer.unconfirmed) {
      if (!orders.length) throw changed();
      customer.unconfirmed = true;
      return result;
    }
    if (buyer.blocked) {
      customer.blocked = true;
      return result;
    }
    if (!claim?.requestedAt || claim.phoneRevision !== buyer.phoneRevision) return result;
    if (!accountCapabilities({ strapi, customerId }).claims) {
      result.claim = { paused: true, requestedAt: claim.requestedAt, orders: [] };
      return result;
    }
    const rows = await pendingReview(strapi, trx, buyer, claim);
    const candidates = rows.map((row) => candidate(strapi, buyer, row));
    let { revision } = claim;
    if (!isDeepStrictEqual(candidates, claim.candidates)) {
      if (claim.candidates) revision++;
      await claims(strapi).update({ where: { customerId }, data: { candidates, revision } });
    }
    result.claim = {
      claimId: claim.claimId, revision, requestedAt: claim.requestedAt, orders: rows.filter((row) => !row.resolved).map(reviewOrder),
    };
    return result;
  }, { allowInactive: true });
}

async function withClaim({ strapi }, claimId, revision, work) {
  if (typeof claimId !== "string" || !Number.isSafeInteger(revision)) throw invalid();
  const match = await claims(strapi).findOne({ where: { claimId }, select: ["customerId"] });
  if (!match) throw changed();
  return withBuyer(strapi, match.customerId, (trx, buyer, claim) => {
    verifyClaim(claim, buyer, claimId, revision);
    requireClaims({ strapi, customerId: buyer.customerId });
    if (!claim.candidates) throw changed();
    return work(trx, buyer, claim);
  });
}

function lookupLegacyOrder(manager, claimId, expectedRevision, number) {
  if (!Number.isSafeInteger(number) || number <= 0) throw invalid();
  const { strapi } = manager;
  return withClaim(manager, claimId, expectedRevision, async (trx, buyer, claim) => {
    const row = number <= claim.lastOrderId &&
      await ordersWithRights(trx).where({ "o.id": number, "r.match_state": "review" }).first(contact);
    if (!row || normalizeBuyerPhone(row.phone) || row.owner === buyer.customerId ||
      claim.candidates.some((c) => c.documentId === row.documentId)) throw new AccountError(404, "LEGACY_NOT_FOUND");
    const rows = await pendingReview(strapi, trx, buyer, {
      ...claim, candidates: [...claim.candidates, { documentId: row.documentId }],
    });
    const candidates = rows.map((entry) => candidate(strapi, buyer, entry));
    const revision = expectedRevision + 1;
    requireClaims({ strapi, customerId: buyer.customerId });
    await claims(strapi).update({ where: { claimId }, data: { candidates, revision } });
    return { revision };
  });
}

const reasons = {
  approve: ["payment", "correspondence", "cod_buyer"],
  reject: ["insufficient", "conflict"],
  revoke: ["wrong_owner", "withdrawn", "dispute"],
};

function decideClaim(manager, claimId, expectedRevision, orderIds, decision, reason) {
  if (!["approve", "reject"].includes(decision) || !reasons[decision].includes(reason) ||
    !Array.isArray(orderIds) || new Set(orderIds).size !== orderIds.length ||
    !orderIds.every((id) => typeof id === "string" && id.length > 0) || (decision === "approve" && !orderIds.length)) throw invalid();
  const { strapi } = manager;
  return withClaim(manager, claimId, expectedRevision, async (trx, buyer, claim) => {
    const selected = new Set(orderIds);
    if (!await lockPurchases(trx, claim.candidates.map((row) => row.documentId))) throw changed();
    const rows = await pendingReview(strapi, trx, buyer, claim);
    if (!isDeepStrictEqual(rows.map((row) => candidate(strapi, buyer, row)), claim.candidates)) throw changed();
    const pending = rows.filter((row) => !row.resolved);
    const chosen = pending.filter((row) => selected.has(row.documentId));
    if (chosen.length !== selected.size || (!selected.size && pending.length)) throw changed();
    if (chosen.length > 1 && chosen.some((row) => row.conflicts.length)) throw changed();
    if (decision === "approve") {
      if (chosen.some((row) => row.owner || !["none", "revoked"].includes(row.access))) throw changed();
      requireClaims({ strapi, customerId: buyer.customerId });
      await grantPurchases(trx, orderIds, buyer.customerId, "manager");
    }
    const revision = expectedRevision + 1;
    if (pending.length > chosen.length) {
      // A resolved purchase can still establish a dispute for the rest of this request.
      const marked = claim.candidates.map((row) => selected.has(row.documentId) ? { ...row, resolved: true } : row);
      const current = await pendingReview(strapi, trx, buyer, { ...claim, candidates: marked });
      const candidates = current.map((row) => candidate(strapi, buyer, row));
      await claims(strapi).update({ where: { claimId }, data: { revision, candidates } });
    } else await claims(strapi).delete({ where: { claimId } });
    await audit(manager, buyer.customerId, decision, reason, orderIds);
    return { revision };
  });
}

async function revokeClaim(manager, orderId, expectedRevision, reason) {
  if (typeof orderId !== "string" || !Number.isSafeInteger(expectedRevision) || !reasons.revoke.includes(reason)) throw invalid();
  const { strapi } = manager;
  const current = await strapi.db.connection("customer_orders").where({ order_document_id: orderId }).first("customer_id");
  if (!current?.customer_id) throw changed();
  return withBuyer(strapi, current.customer_id, async (trx, buyer) => {
    if (!await lockPurchases(trx, [orderId])) throw changed();
    const row = await owned(trx, buyer.customerId).where("r.order_document_id", orderId).first("r.revision");
    if (row?.revision !== expectedRevision) throw changed();
    await removePurchases(trx, [orderId]);
    await audit(manager, buyer.customerId, "revoke", reason, [orderId]);
    return { revision: expectedRevision + 1 };
  }, { allowInactive: true });
}

async function closeHistory(actor) {
  const { strapi, trx, customerId } = actor;
  await claims(strapi).deleteMany({ where: { customerId } });
  const ids = await trx("customer_orders").where({ customer_id: customerId }).pluck("order_document_id");
  if (!ids.length) return;
  await lockPurchases(trx, ids);
  await removePurchases(trx, ids);
  await audit(actor, customerId, "close", "account_closed", ids);
}

module.exports = {
  phoneChanged, findHistoryCandidates, requestHistoryReview, readHistory, attachGuestOrders,
  readClaim, lookupLegacyOrder, decideClaim, revokeClaim, closeHistory,
};
