"use strict";

const { isDeepStrictEqual } = require("node:util");
const { runTransaction } = require("../database/transaction");
const { auditPrice } = require("./audit");
const { purchaseOf, costIssue } = require("./purchase");
const { fingerprint } = require("./email");
const { AccountError, ELIGIBILITY } = require("./types");

const PRODUCT = "api::product.product";
const CATEGORY = "api::category.category";
const reviewable = ["hookah", "coal", "accessory", "bong"];
const codes = [...reviewable, "pod", "tobacco"];
const published = { publishedAt: { $notNull: true } };
const invalid = () => new AccountError(400, "INVALID_INPUT");
const changed = () => new AccountError(409, "PRODUCT_CHANGED");
const matchesCategory = (a, b) => a.documentId === b.documentId && a.name === b.name;
const categoryOf = ({ documentId, name }) => ({ documentId, name });

async function allowedCategories(strapi) {
  const categories = await strapi.db.query(CATEGORY).findMany({
    select: ["documentId", "name"], where: { ...published, name: { $in: reviewable } }, orderBy: { name: "asc" },
  });
  return categories.map(categoryOf);
}

function validRule(rule) {
  if (!Number.isSafeInteger(rule?.version) || rule.version < 1 || !Array.isArray(rule.categories)) return false;
  const active = rule.mode === "percent" && Number.isInteger(rule.percent) && rule.percent > 0 && rule.percent < 100 ||
    rule.mode === "at_cost" && rule.percent === 0;
  return active && (rule.scope === "all" ? !rule.categories.length :
    rule.scope === "categories" && rule.categories.length > 0 &&
    rule.categories.every((item) => item?.documentId && reviewable.includes(item.name)));
}

function isEligible(product, rule, eligibility) {
  return Boolean(validRule(rule) && product?.documentId && reviewable.includes(product.category?.name) &&
    eligibility?.decision === "approved" && eligibility.productDocumentId === product.documentId &&
    isDeepStrictEqual(eligibility.identity, product) &&
    (rule.scope === "all" || rule.categories.some((item) => matchesCategory(product.category, item))));
}

const linked = { select: ["documentId", "publishedAt"] };
const models = Object.fromEntries(codes.map((code) => [code, linked]));
const populate = {
  category: { select: ["documentId", "name", "publishedAt"] },
  brand: linked,
  type: { select: ["documentId", "slugType"] },
  subtype: linked,
  product: { on: Object.fromEntries(codes.map((code) => ["products." + code, {
    populate: code === "hookah" ? models : { [code]: linked },
  }])) },
  currentProduct: { populate: models },
  additionalInfo: { on: { "additional.color": { populate: { colors: linked } } } },
};

function variant(row) {
  const { documentId, compositeId, odId, category, currentProduct, product, additionalInfo } = row;
  const code = category?.name;
  if (!documentId || !compositeId || !Number.isSafeInteger(odId) || odId <= 0 || !category?.publishedAt ||
    !reviewable.includes(code) || product?.length !== 1 || product[0].__component !== "products." + code ||
    ["pod-systemy", "kartrydzhi"].includes(row.type?.slugType)) return null;
  const model = product[0][code];
  if (codes.some((name) => name !== code && (product[0][name] || currentProduct?.[name])) ||
    (model && !model.publishedAt) ||
    (currentProduct?.[code] && (!currentProduct[code].publishedAt || currentProduct[code].documentId !== model?.documentId))) return null;
  const colors = [];
  for (const part of additionalInfo ?? []) {
    if (part.__component !== "additional.color" || !part.colors?.length) return null;
    for (const color of part.colors) {
      if (!color.publishedAt || !color.documentId) return null;
      colors.push(color.documentId);
    }
  }
  return {
    documentId, compositeId, odId, category: categoryOf(category),
    modelDocumentId: model?.documentId ?? null, colors: colors.sort(),
    brand: row.brand?.documentId ?? null, type: row.type?.documentId ?? null, subtype: row.subtype?.documentId ?? null,
  };
}

function identity(rows) {
  if (rows.length !== 2) return null;
  const uk = rows.find((row) => row.locale === "uk");
  const ru = rows.find((row) => row.locale === "ru");
  if (!uk || !ru) return null;
  const item = variant(uk);
  if (!item || !isDeepStrictEqual(item, variant(ru))) return null;
  return { ...item, names: { uk: uk.name, ru: ru.name } };
}

async function lockDecisions(trx, ids) {
  if (trx?.client.dialect !== "postgresql" || !ids.length) return;
  await trx.raw("select pg_advisory_xact_lock(?, hashtext(id)) from (select unnest(?::text[]) as id order by id) ids",
    [815_200_520, ids]);
}

async function readProducts(strapi, ids, trx, includeCosts = false) {
  if (!ids.length) return [];
  await lockDecisions(trx, ids);
  const [rows, decisions] = await Promise.all([
    strapi.db.query(PRODUCT).findMany({
      select: ["id", "documentId", "name", "locale", "odId", "compositeId",
        ...(includeCosts ? ["publishedAt", "price", "discount", "purchasePrice"] : [])],
      where: { ...published, documentId: { $in: ids } }, populate,
    }),
    strapi.db.query(ELIGIBILITY).findMany({
      select: ["productDocumentId", "decision", "identity", "version"], where: { productDocumentId: { $in: ids } },
    }),
  ]);
  const keys = [...new Set(rows.map((row) => row.compositeId).filter(Boolean))];
  const owners = keys.length ? await strapi.db.query(PRODUCT).findMany({
    select: ["documentId", "compositeId"], where: { ...published, compositeId: { $in: keys } },
  }) : [];
  return ids.map((productDocumentId) => {
    const versions = rows.filter((row) => row.documentId === productDocumentId);
    const eligibility = decisions.find((row) => row.productDocumentId === productDocumentId) ?? null;
    const item = identity(versions);
    const ambiguous = item && owners.some((row) => row.compositeId === item.compositeId && row.documentId !== productDocumentId);
    const product = ambiguous ? null : item;
    const row = versions.find((item) => item.locale === "uk") ?? versions[0];
    const issue = product && includeCosts && costIssue(purchaseOf(row, versions), { ...row, quantity: 1 });
    return { productDocumentId, product, eligibility, row, issue };
  });
}

async function readEligibility(strapi, productDocumentId) {
  const [{ product, eligibility }] = await readProducts(strapi, [productDocumentId]);
  return { product, eligibility };
}

function productCard(strapi, { productDocumentId, product, eligibility, row, issue }) {
  const version = eligibility?.version ?? 0;
  const decision = eligibility?.decision ?? "unreviewed";
  return {
    productDocumentId, version, decision, ...(issue && { costIssue: issue }),
    name: product?.names.uk ?? row?.name ?? eligibility?.identity.names.uk,
    nameRu: product?.names.ru,
    modelDocumentId: product?.modelDocumentId,
    compositeId: row?.compositeId ?? eligibility?.identity.compositeId,
    category: row?.category?.name ?? eligibility?.identity.category.name,
    canApprove: Boolean(product),
    eligible: decision === "approved" && Boolean(product) && isDeepStrictEqual(product, eligibility.identity),
    reviewKey: fingerprint(strapi, "product_review", productDocumentId, version, product),
  };
}

function checkReviewer(manager) {
  if (!manager.staffId || !manager.canRead || !manager.canReviewProducts) throw new AccountError(403, "FORBIDDEN");
}

async function findProducts(manager, { query, reviewed = false, page = 1 }) {
  checkReviewer(manager);
  const { strapi } = manager;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || typeof reviewed !== "boolean") throw invalid();
  const db = strapi.db.connection;
  let request;
  if (reviewed) {
    request = db(strapi.db.metadata.get(ELIGIBILITY).tableName)
      .select({ id: "product_document_id" }).orderBy("updated_at", "desc").orderBy("id");
  } else {
    if (typeof query !== "string" || !query.trim() || query.length > 255) throw invalid();
    const value = query.trim();
    request = db(strapi.db.metadata.get(PRODUCT).tableName).whereNotNull("published_at")
      .where((builder) => {
        builder.where("composite_id", value).orWhere("document_id", value)
          .orWhereILike("name", "%" + value.replace(/[\\%_]/g, "\\$&") + "%");
        if (/^[1-9]\d{0,8}$/.test(value)) builder.orWhere("od_id", Number(value));
      }).distinct({ id: "document_id" }).orderBy("id");
  }
  const rows = await request.offset((page - 1) * 20).limit(21);
  const items = await readProducts(strapi, rows.slice(0, 20).map(({ id }) => id), null, manager.canAtCost);
  return { products: items.map((item) => productCard(strapi, item)), more: rows.length > 20 };
}

async function setEligibility(manager, { productDocumentId, expectedVersion, reviewKey, decision }) {
  checkReviewer(manager);
  const { strapi } = manager;
  if (typeof productDocumentId !== "string" || !productDocumentId || productDocumentId.length > 255 ||
    !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof reviewKey !== "string" ||
    !["approved", "restricted", "revoked"].includes(decision)) throw invalid();
  return runTransaction(strapi, async (trx) => {
    await lockDecisions(trx, [productDocumentId]);
    const [state] = await readProducts(strapi, [productDocumentId], null, manager.canAtCost);
    const card = productCard(strapi, state);
    const previous = state.eligibility;
    if (expectedVersion !== card.version || reviewKey !== card.reviewKey) throw changed();
    if ((!state.product && decision !== "revoked") || (!previous && decision === "revoked")) throw invalid();
    const next = {
      productDocumentId, version: expectedVersion + 1, decision,
      identity: decision === "revoked" ? previous.identity : state.product,
    };
    const reviews = strapi.db.query(ELIGIBILITY);
    if (previous) await reviews.update({ where: { productDocumentId }, data: { ...next } });
    else await reviews.create({ data: { ...next } });
    await auditPrice(manager, { productDocumentId }, previous, next);
    return productCard(strapi, { ...state, eligibility: next });
  });
}

module.exports = { isEligible, readProducts, readEligibility, allowedCategories, matchesCategory, validRule, findProducts, setEligibility };
