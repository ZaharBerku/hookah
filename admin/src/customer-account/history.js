"use strict";

const { ACTIVE, STATUS, ORDER_UID } = require("../api/order/utils/order-domain");
const { summaryOf } = require("../order-portal/presentation");
const { parcelView } = require("../order-portal/parcels");
const { PortalError, changed, denied } = require("../order-portal/types");
const { readTrackingProgress } = require("../order-tracking/progress");
const { isDigest, resolveCustomer } = require("./sessions");
const { identity, ordersWithRights } = require("./ownership");
const { readPayments } = require("../order-portal/settlement");
const { readSaleQuotes } = require("./pricing-snapshot");

const filters = { all: null, active: ACTIVE, done: [STATUS.done], cancelled: [STATUS.cancelled] };
const cardFields = ["id", "documentId", "orderStatus", "createdAt", "updatedAt", "order", "paymentMethod", "paid", "refund", "refundAmount",
  "revision", "contentRevision", "takenAt"];
const invalid = () => new PortalError(400, "INVALID_QUERY");

async function listMyOrders({ strapi, customerSessionDigest, sessionDigest, sessionVersion }, options = {}) {
  const { filter = "all", cursor, limit = 20, overview = false } = options;
  if (!Object.hasOwn(filters, filter) || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
      (cursor != null && (typeof cursor !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(cursor)))) throw invalid();
  const customer = await resolveCustomer(strapi, customerSessionDigest);
  if (sessionVersion && customer?.sessionVersion !== sessionVersion) throw changed();
  if (!customer && !isDigest(sessionDigest)) throw denied();
  const db = strapi.db.connection;
  const eligible = () => {
    const now = Date.now();
    const rights = ordersWithRights(db);
    if (isDigest(sessionDigest)) {
      rights.leftJoin({ a: "order_accesses" }, "a.order_document_id", "r.order_document_id")
        .leftJoin({ s: "order_sessions" }, "s.session_digest", "a.session_digest");
    }
    return rights.where((grant) => {
      if (customer) grant.where("r.customer_id", customer.customerId).whereIn("r.access", ["manage", "view"]);
      if (isDigest(sessionDigest)) grant.orWhere((guest) => guest
        .where({ "r.source": "guest", "r.access": "none", "a.session_digest": sessionDigest })
        .whereNull("r.customer_id").where("a.expires_at", ">", now).where("s.expires_at", ">", now));
    });
  };
  const { count } = await eligible().whereIn("o.status", ACTIVE).count({ count: "*" }).first();
  const query = eligible();
  const statuses = overview ? ACTIVE : filters[filter];
  if (statuses) query.whereIn("o.status", statuses);
  if (cursor) {
    const last = await eligible().where("r.ref", cursor).first(identity);
    if (!last) throw denied();
    query.where((next) => {
      if (last.createdAt != null) next.where("o.created_at", "<", last.createdAt).orWhereNull("o.created_at");
      next.orWhere((same) => same.where("o.created_at", last.createdAt).where("o.document_id", "<", last.documentId));
    });
  }
  if (overview) {
    query.orderByRaw("case when o.paid = false and o.payment_method = ? and o.status = ? then 0 when o.status = ? then 1 else 2 end",
      ["transfer", STATUS.confirmed, STATUS.shipped]);
  }
  const rows = await query.orderBy("o.created_at", "desc", "last").orderBy("o.document_id", "desc")
    .limit(limit + 1).select({ ...identity, ref: "r.ref", source: "r.source", access: "r.access", version: "r.revision" });
  const page = rows.slice(0, limit);
  const ids = page.map((row) => row.number);
  const orders = ids.length ? await strapi.db.query(ORDER_UID).findMany({
    where: { id: { $in: ids } }, select: cardFields,
  }) : [];
  const byId = new Map(orders.map((order) => [order.id, order]));
  const quotes = await readSaleQuotes(strapi, orders);
  const payments = await readPayments(strapi, orders.filter((order) => quotes.has(order.documentId)));
  const progress = await readTrackingProgress(strapi, ids, Date.now(), { project: parcelView });
  if (customer && (await resolveCustomer(strapi, customerSessionDigest))?.sessionVersion !== customer.sessionVersion) throw denied();
  if (ids.length) {
    const current = await eligible().whereIn("o.id", ids).select({ ref: "r.ref", version: "r.revision" });
    if (page.some((row) => !current.some((grant) => grant.ref === row.ref && grant.version === row.version))) throw denied();
  }
  const items = page.map((row) => {
    const order = byId.get(row.number);
    if (!order) throw denied();
    const view = summaryOf({ ...row, access: row.source === "guest" ? "manage" : row.access },
      { ...order, pricing: quotes.get(row.documentId), payments: payments.get(row.documentId) }, progress.get(row.number));
    return { ...view, items: view.items.slice(0, 2), itemCount: view.items.length };
  });
  return {
    items, nextCursor: !overview && rows.length > limit ? page.at(-1).ref : null,
    activeCount: Number(count), sessionVersion: customer?.sessionVersion ?? null,
  };
}

module.exports = { listMyOrders };
