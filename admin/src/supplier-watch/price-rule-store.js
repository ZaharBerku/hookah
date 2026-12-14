"use strict";

const { BRAND_UID, PRODUCT_UID, SUPPLIER_PRICE_RULE_UID, TYPE_UID } = require("./content-types");
const { PriceRuleRefusal, TARGETS, cleanRule, ruleKey, winningRule } = require("./price-rules");
const { cleanNote } = require("./validation");
const { lockDocumentRows } = require("../api/product/utils/stock");

const ID_CHUNK = 500;
const TARGET_UIDS = { product: PRODUCT_UID, brand: BRAND_UID, type: TYPE_UID };
const TARGET_LABELS = { product: "Product", brand: "Brand", type: "Type" };
const RULE_FIELDS = [
  "id",
  "documentId",
  "target",
  "targetDocumentId",
  "targetName",
  "kind",
  "markupPercent",
  "markupAmount",
  "fixedPrice",
  "rounding",
  "note",
  "updatedAt",
];
const VALUE_FIELDS = ["kind", "markupPercent", "markupAmount", "fixedPrice", "rounding"];

const refuse = (message) => {
  throw new PriceRuleRefusal(message);
};

const chunks = (values) => {
  const result = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) result.push(values.slice(index, index + ID_CHUNK));
  return result;
};

const decimal = (value) => (value === null || value === undefined ? null : Number(value));

const toRule = (row) => ({
  documentId: row.documentId,
  target: row.target,
  targetDocumentId: row.targetDocumentId,
  targetName: row.targetName ?? null,
  kind: row.kind,
  markupPercent: decimal(row.markupPercent),
  markupAmount: decimal(row.markupAmount),
  fixedPrice: decimal(row.fixedPrice),
  rounding: row.rounding ?? null,
  note: row.note ?? null,
  updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
});

const rankOf = (row) => (row.locale === "uk" ? 2 : 0) + (row.publishedAt ? 1 : 0);

/** The rows of documents of a content type, best first: Ukrainian and published first, then the older row. */
const rankedRows = (rows) => [...rows].sort((a, b) => rankOf(b) - rankOf(a) || a.id - b.id);

/** The name of a product, brand or type, Ukrainian and published first; undefined when it does not exist. */
const targetName = async (strapi, target, documentId) => {
  const uid = TARGET_UIDS[target];
  const rows = await strapi.db.query(uid).findMany({ select: ["id", "name", "publishedAt", ...(target === "brand" ? [] : ["locale"])], where: { documentId } });
  if (rows.length === 0) return undefined;
  return rankedRows(rows)[0].name ?? null;
};

const requireTarget = (target) => {
  if (!TARGETS.includes(target)) refuse(`target must be one of ${TARGETS.join(", ")}`);
};

const requireDocumentId = (documentId) => {
  if (typeof documentId !== "string" || documentId.trim() === "") refuse("documentId must be the documentId of the product, brand or type");
};

const findRule = async (strapi, target, documentId) => {
  const row = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findOne({ select: RULE_FIELDS, where: { target, targetDocumentId: documentId } });
  return row ? toRule(row) : null;
};

/** The brand and type documentIds of each product, read from its best-ranked row that has them. */
const productKeys = async (strapi, productDocumentIds) => {
  const keys = new Map();
  for (const ids of chunks([...new Set(productDocumentIds)].filter(Boolean))) {
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["id", "documentId", "locale", "publishedAt"],
      where: { documentId: { $in: ids } },
      populate: { brand: { select: ["documentId"] }, type: { select: ["documentId"] } },
    });
    const byDocument = new Map();
    for (const row of rows) byDocument.set(row.documentId, [...(byDocument.get(row.documentId) ?? []), row]);
    for (const [documentId, list] of byDocument) {
      const ranked = rankedRows(list);
      keys.set(documentId, {
        product: documentId,
        brand: ranked.find((row) => row.brand?.documentId)?.brand.documentId ?? null,
        type: ranked.find((row) => row.type?.documentId)?.type.documentId ?? null,
      });
    }
  }
  return keys;
};

const rulesFor = async (strapi, documentIds) => {
  const rules = new Map();
  for (const ids of chunks([...new Set(documentIds)].filter(Boolean))) {
    const rows = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findMany({ select: RULE_FIELDS, where: { targetDocumentId: { $in: ids } } });
    for (const row of rows) rules.set(ruleKey(row.target, row.targetDocumentId), toRule(row));
  }
  return rules;
};

/** The winning price rule of each existing product (its own, else its brand's, else its type's), or null. */
const loadPriceRules = async (strapi, productDocumentIds) => {
  const keys = await productKeys(strapi, productDocumentIds);
  const rules = await rulesFor(strapi, [...keys.values()].flatMap(({ product, brand, type }) => [product, brand, type]));
  return new Map([...keys.entries()].map(([documentId, key]) => [documentId, winningRule(rules, key)]));
};

/** What decides a rule's effect, so a change of it between planning and writing is noticed. */
const ruleFingerprint = (rule) =>
  rule ? JSON.stringify([rule.documentId, rule.updatedAt, ...VALUE_FIELDS.map((field) => rule[field] ?? null)]) : null;

/** A target's own rule and, for a product, the brand or type rule it would inherit and the rule that wins. */
const priceRuleStatus = async (strapi, { target = "product", documentId }) => {
  requireTarget(target);
  requireDocumentId(documentId);
  const name = await targetName(strapi, target, documentId);
  if (name === undefined) refuse(`${TARGET_LABELS[target]} ${documentId} not found`);
  const rule = await findRule(strapi, target, documentId);
  const status = { ok: true, target, documentId, targetName: name, rule, note: rule?.note ?? null };
  if (target !== "product") return status;
  const key = (await productKeys(strapi, [documentId])).get(documentId);
  const rules = await rulesFor(strapi, [key.brand, key.type]);
  const inherited = winningRule(rules, { ...key, product: null });
  return { ...status, inherited, effective: rule ?? inherited };
};

const sameValues = (rule, values) => VALUE_FIELDS.every((field) => (rule[field] ?? null) === (values[field] ?? null));

/**
 * Sets (rule given) or clears (rule null) the price rule of a product, brand or type. A product's rows stay
 * locked until the rule is committed, so a supplier run writing the product either finishes first or sees
 * the rule at write time.
 */
const setPriceRule = (strapi, { target = "product", documentId, rule, note }) =>
  strapi.db.transaction(async ({ trx }) => {
    requireTarget(target);
    requireDocumentId(documentId);
    const cleanedNote = cleanNote(note, refuse);
    const values = rule === null ? null : cleanRule(rule, refuse);
    if (target === "product") await lockDocumentRows(strapi, trx, documentId);
    if ((await targetName(strapi, target, documentId)) === undefined) refuse(`${TARGET_LABELS[target]} ${documentId} not found`);
    const documents = strapi.documents(SUPPLIER_PRICE_RULE_UID);
    const existing = await findRule(strapi, target, documentId);
    let changed = false;
    const noteData = cleanedNote === undefined ? {} : { note: cleanedNote };
    if (values && !existing) {
      await documents.create({ data: { target, targetDocumentId: documentId, ...values, ...noteData } });
      changed = true;
    } else if (values && existing) {
      const valuesChanged = !sameValues(existing, values);
      const noteChanged = cleanedNote !== undefined && cleanedNote !== existing.note;
      if (valuesChanged || noteChanged) await documents.update({ documentId: existing.documentId, data: { ...values, ...noteData } });
      changed = valuesChanged;
    } else if (!values && existing) {
      await documents.delete({ documentId: existing.documentId });
      changed = true;
    }
    return { ...(await priceRuleStatus(strapi, { target, documentId })), changed };
  });

/** Every rule, or those of one target kind or of the given documentIds, by target and name. */
const listPriceRules = async (strapi, { target, documentIds } = {}) => {
  if (target !== undefined && target !== null) requireTarget(target);
  const where = {
    ...(target ? { target } : {}),
    ...(Array.isArray(documentIds) && documentIds.length > 0 ? { targetDocumentId: { $in: documentIds } } : {}),
  };
  const rows = await strapi.db.query(SUPPLIER_PRICE_RULE_UID).findMany({ select: RULE_FIELDS, where, orderBy: [{ target: "asc" }, { targetName: "asc" }, { id: "asc" }] });
  return rows.map(toRule);
};

module.exports = {
  TARGET_LABELS,
  TARGET_UIDS,
  listPriceRules,
  loadPriceRules,
  priceRuleStatus,
  ruleFingerprint,
  setPriceRule,
  targetName,
};
