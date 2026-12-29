"use strict";

const { createHmac, randomUUID } = require("node:crypto");
const { normalizeBuyerPhone } = require("./phone");
const { STATUS } = require("../api/order/utils/order-domain");
const { secret, indexReady } = require("../order-portal/types");

function searchFields(phoneNumber, { indexSecret, keyVersion }) {
  if (!indexSecret || indexSecret.length < 32 || !Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error("Missing customer order index configuration");
  }
  const phone = normalizeBuyerPhone(phoneNumber);
  const phoneDigest = phone ? createHmac("sha256", indexSecret).update(phone).digest("hex") : null;
  return { phoneDigest, keyVersion, matchState: phone ? "exact" : "review" };
}

function accepted(order) {
  if (!order.documentId) return false;
  if (order.stockReserved || order.notifiedAt || order.postedAt) return true;
  if ([STATUS.cancelled, STATUS.shipped, STATUS.done, STATUS.confirmed].includes(order.orderStatus)) return true;
  return order.stockReserved == null && !order.idempotencyKey && !order.checkoutVersion;
}

const searchColumns = ({ phoneDigest, keyVersion, matchState }) => ({
  phone_digest: phoneDigest, key_version: keyVersion, match_state: matchState,
});

async function saveIndex(db, orderDocumentId, fields) {
  const now = new Date();
  const update = { ...searchColumns(fields), updated_at: now };
  await db("customer_orders").insert({
    ...update, order_document_id: orderDocumentId, ref: secret(), document_id: randomUUID().replaceAll("-", "").slice(0, 24),
    revision: 1, access: "none", source: "archive", created_at: now, published_at: now,
  }).onConflict("order_document_id").merge(update);
}

const orderFields = {
  documentId: "document_id", phoneNumber: "phone_number", orderStatus: "status", stockReserved: "stock_reserved",
  postedAt: "posted_at", notifiedAt: "notified_at", idempotencyKey: "idempotency_key", checkoutVersion: "checkout_version",
};

async function indexOrder(order, instance = strapi) {
  return instance.db.transaction(async ({ trx }) => {
    const where = order.id ? { id: order.id } : { document_id: order.documentId };
    const current = await trx("orders").where(where).forUpdate().first(orderFields);
    if (!current || !accepted(current)) return { orderDocumentId: order.documentId, matchState: "skipped" };
    if (!indexReady(instance)) throw new Error("Missing customer order index configuration");
    const fields = searchFields(current.phoneNumber, instance.config.get("order-portal"));
    await saveIndex(trx, current.documentId, fields);
    return { orderDocumentId: current.documentId, matchState: fields.matchState };
  });
}

async function updateBuyerIndex(strapi, trx, orderDocumentId, phoneNumber) {
  const config = strapi.config.get("order-portal");
  const columns = indexReady(strapi)
    ? searchColumns(searchFields(phoneNumber, config))
    : { phone_digest: null, match_state: "review" };
  await trx("customer_orders").where({ order_document_id: orderDocumentId }).update({ ...columns, updated_at: new Date() });
}

async function scanOrders(db, config, { apply = false, pageSize = 50 } = {}) {
  const summary = {
    documents: 0, exact: 0, ambiguous: 0, skipped: 0, duplicates: 0, missing: 0,
    stale: 0, assigned: 0, revoked: 0, written: 0, distinctPhones: 0, repeatGroups: 0,
  };
  const phones = new Map();
  const seen = new Set();
  let cursor = 0;
  for (;;) {
    const count = await db.transaction(async (trx) => {
      const page = trx("orders").where("id", ">", cursor).orderBy("id").limit(pageSize).select("id", orderFields);
      const rows = await (apply ? page.forUpdate() : page);
      if (!rows.length) return 0;
      const entries = await trx("customer_orders").whereIn("order_document_id", rows.map((row) => row.documentId));
      const existing = new Map(entries.map((entry) => [entry.order_document_id, entry]));
      for (const row of rows) {
        cursor = row.id;
        if (!row.documentId) { summary.skipped++; continue; }
        if (seen.has(row.documentId)) { summary.duplicates++; continue; }
        seen.add(row.documentId);
        summary.documents++;
        if (!accepted(row)) { summary.skipped++; continue; }
        const fields = searchFields(row.phoneNumber, config);
        const key = fields.phoneDigest;
        if (key) {
          summary.exact++;
          phones.set(key, (phones.get(key) ?? 0) + 1);
        } else summary.ambiguous++;
        const record = existing.get(row.documentId);
        if (record?.access === "revoked") summary.revoked++;
        else if (record?.customer_id) summary.assigned++;
        if (!record) summary.missing++;
        else if (Object.entries(searchColumns(fields)).some(([column, value]) => record[column] !== value)) summary.stale++;
        else continue;
        if (apply) {
          await saveIndex(trx, row.documentId, fields);
          summary.written++;
        }
      }
      return rows.length;
    }, { readOnly: !apply });
    if (count < pageSize) break;
  }
  summary.distinctPhones = phones.size;
  summary.repeatGroups = [...phones.values()].filter((count) => count > 1).length;
  return summary;
}

module.exports = { indexOrder, updateBuyerIndex, scanOrders, searchFields };
