"use strict";

const { errors } = require("@strapi/utils");
const { relationRef } = require("../../subtype/utils/document-middleware");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("../../../supplier-watch/content-types");

const ACTIONS = new Set(["create", "update", "clone"]);
const UNIQUE_VIOLATION_CODES = new Set(["23505", "SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE", "ER_DUP_ENTRY"]);

const reject = (message) => {
  throw new errors.ValidationError(message, { errors: [{ path: ["externalId"], message, name: "ValidationError" }] });
};

const duplicateMessage = (externalId, documentId) =>
  `This supplier already has an item with the id "${externalId}"${documentId ? ` (${documentId})` : ""}`;

const isSupplierKeyViolation = (error) =>
  UNIQUE_VIOLATION_CODES.has(String(error?.code)) && /supplier_key/.test(`${error.constraint ?? ""} ${error.message ?? ""}`);

const currentItem = (strapi, documentId) =>
  strapi.db.query(SUPPLIER_ITEM_UID).findOne({
    select: ["externalId"],
    where: { documentId },
    populate: { supplier: { select: ["id", "documentId"] } },
  });

const supplierDocumentId = async (strapi, ref) => {
  if (!ref) return null;
  if (ref.documentId) return ref.documentId;
  const row = await strapi.db.query(SUPPLIER_UID).findOne({ select: ["documentId"], where: { id: ref.id } });
  return row?.documentId ?? null;
};

/**
 * One supplier item per supplier and supplier product id. `supplierKey` ("<supplier documentId>:<id>")
 * carries a unique index, so concurrent writes of the same pair fail in the database too.
 */
const supplierItemUniqueMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_ITEM_UID || !ACTIONS.has(context.action)) return next();
  const params = context.params;
  const data = params.data ?? {};
  const { documentId } = params;
  const existing = context.action === "create" || !documentId ? null : await currentItem(strapi, documentId);
  const provided = data.externalId !== undefined;
  const raw = provided ? data.externalId : existing?.externalId;
  const externalId = typeof raw === "string" ? raw.trim() : null;
  if (!externalId && (provided || context.action !== "update")) reject("A supplier item needs the supplier product id");

  let supplier = relationRef(data.supplier);
  if (supplier === undefined) supplier = existing?.supplier ?? null;
  const supplierId = await supplierDocumentId(strapi, supplier);
  const supplierKey = externalId && supplierId ? `${supplierId}:${externalId}` : null;

  if (supplierKey) {
    const where = { supplierKey };
    if (context.action === "update") where.documentId = { $ne: documentId };
    const clash = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ select: ["documentId"], where });
    if (clash) reject(duplicateMessage(externalId, clash.documentId));
  }

  params.data = { ...data, ...(provided ? { externalId } : {}), supplierKey };
  try {
    return await next();
  } catch (error) {
    if (supplierKey && isSupplierKeyViolation(error)) reject(duplicateMessage(externalId));
    throw error;
  }
};

const IGNORED_BY = new Set(["rule", "person"]);

/**
 * `ignoredBy` follows the state written: an `ignored` state without an explicit `rule` or `person` is a
 * person's decision (the crawl always names itself), any other state clears it.
 */
const supplierItemIgnoredByMiddleware = () => async (context, next) => {
  if (context.uid !== SUPPLIER_ITEM_UID || !ACTIONS.has(context.action)) return next();
  const data = context.params?.data;
  if (!data || data.state === undefined) return next();
  const ignoredBy = data.state === "ignored" ? (IGNORED_BY.has(data.ignoredBy) ? data.ignoredBy : "person") : null;
  context.params.data = { ...data, ignoredBy };
  return next();
};

module.exports = { supplierItemIgnoredByMiddleware, supplierItemUniqueMiddleware };
