"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair } = require("./rules");
const { lockDocumentRows, isBusyError, busyError } = require("../api/product/utils/stock");

const writes = new Set(["create", "update", "clone", "publish", "discardDraft"]);
const productFields = {
  select: ["documentId", "locale", "odId", "compatibilitySetRef", "publishedAt", "updatedAt"],
  populate: { category: { select: ["name"] } },
};

function invalid(path, message) {
  throw new errors.ValidationError(message, { errors: [{ path, message, name: "ValidationError" }] });
}

async function validateSet(strapi, set, owners) {
  const items = set.items ?? [];
  if ((set.publishedAt && !items.length) || items.length > MAX_ITEMS) {
    invalid(["items"], "Choose one to four parts before publishing.");
  }
  const ids = items.map((item) => item.targetDocumentId).filter(Boolean);
  const targets = ids.length
    ? await strapi.db.query(PRODUCT).findMany({
        where: { documentId: { $in: ids } },
        ...productFields,
      })
    : [];
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    for (const field of ["fitUk", "fitRu", "verificationNote"]) {
      if (set.publishedAt && !item[field]?.trim())
        invalid(["items", index, field], "Provide a fit and verification note.");
      if (field !== "verificationNote" && item[field]?.length > 100)
        invalid(["items", index, field], "Use at most 100 characters.");
    }
    if (!item.targetDocumentId && !set.publishedAt) continue;
    const path = ["items", index, "targetDocumentId"];
    const versions = targets.filter((target) => target.documentId === item.targetDocumentId);
    if (!versions.length || !versions.every(eligibleProduct))
      invalid(path, "Choose an existing technical product.");
    if (owners.some((owner) => versions.some((target) => !eligiblePair(owner, target)))) {
      invalid(path, "This part cannot be assigned to one of the source products.");
    }
    const keys = [item.targetDocumentId, ...versions.map((row) => row.odId).filter((id) => id != null)];
    if (keys.some((key) => seen.has(key))) invalid(path, "Choose each SKU only once.");
    for (const key of keys) seen.add(key);
  }
}

// A set edit and a simultaneous owner assignment must validate against each other's committed state.
async function lockSet(strapi, trx, ref) {
  if (strapi.db.dialect.client === "postgres") {
    await trx.raw("select pg_advisory_xact_lock(815200402, hashtext(?))", [ref]);
  }
}

async function validateAssignment(strapi, trx, ref, owners) {
  await lockSet(strapi, trx, ref);
  if (!owners.every(eligibleProduct)) invalid(["compatibilitySetRef"], "Choose a technical source product.");
  const sets = await strapi.db.query(SET).findMany({ where: { documentId: ref }, populate: ["items"] });
  if (!sets.length) invalid(["compatibilitySetRef"], "Choose an existing compatibility set.");
  for (const set of sets) await validateSet(strapi, set, owners);
}

async function writeSet(strapi, trx, { action, params }, next) {
  if (params.documentId) await lockSet(strapi, trx, params.documentId);
  const result = await next();
  if (action === "delete" || action === "unpublish") return result;
  const entry = result?.entries ? result.entries[0] : result;
  if (!entry) return result;
  const owners = await strapi.db.query(PRODUCT).findMany({
    where: { compatibilitySetRef: entry.documentId },
    ...productFields,
  });
  const set = await strapi.db.query(SET).findOne({ where: { id: entry.id }, populate: ["items"] });
  if (set) await validateSet(strapi, set, owners);
  return result;
}

const productVersions = (strapi, documentId) =>
  strapi.db.query(PRODUCT).findMany({ where: { documentId }, ...productFields });

async function syncExplicitRef(strapi, params, before, rows, result) {
  const ref = params.data.compatibilitySetRef;
  const locale = params.locale ?? (await strapi.plugin("i18n").service("locales").getDefaultLocale());
  const published = before.filter((row) => row.publishedAt);
  // First publication of a translation inherits the shared values already live in another locale.
  const inheritPublished = published.length && !published.some((row) => row.locale === locale);
  const syncPublished = params.status === "published" && !inheritPublished;
  const changed = rows.filter(
    (row) => (!row.publishedAt || syncPublished) && row.compatibilitySetRef !== ref
  );
  if (changed.length) {
    await strapi.db.query(PRODUCT).updateMany({
      where: { id: { $in: changed.map((row) => row.id) } },
      data: { compatibilitySetRef: ref },
    });
    for (const row of changed) row.compatibilitySetRef = ref;
    if ("compatibilitySetRef" in result && changed.some((row) => row.id === result.id)) {
      result.compatibilitySetRef = ref;
    }
  }
}

async function markPendingAssignments(strapi, before, rows, result) {
  for (const draft of rows.filter((row) => !row.publishedAt)) {
    const live = rows.find((row) => row.locale === draft.locale && row.publishedAt);
    if (!live) continue;
    const publishedTime = new Date(live.updatedAt).getTime();
    if (new Date(draft.updatedAt).getTime() > publishedTime) continue;
    if (draft.compatibilitySetRef === live.compatibilitySetRef) {
      // A sibling sync updates the existing live row. Only a real Publish replaces its id.
      const oldLive = before.find((row) => row.id === live.id);
      const oldDraft = before.find((row) => row.id === draft.id);
      if (
        !oldLive ||
        !oldDraft ||
        oldLive.compatibilitySetRef === live.compatibilitySetRef ||
        new Date(oldDraft.updatedAt) <= new Date(oldLive.updatedAt)
      )
        continue;
    }
    // Content Manager enables Publish only when the draft is newer than its live version.
    const updatedAt = new Date(Math.max(Date.now(), publishedTime + 1));
    await strapi.db.query(PRODUCT).updateMany({ where: { id: draft.id }, data: { updatedAt } });
    if (result.id === draft.id && "updatedAt" in result) result.updatedAt = updatedAt;
  }
}

function changedPair(row, before) {
  const sameStatus = before.filter((old) => Boolean(old.publishedAt) === Boolean(row.publishedAt));
  const previous = sameStatus.find((old) => old.locale === row.locale) ?? sameStatus[0];
  return (
    !previous ||
    previous.compatibilitySetRef !== row.compatibilitySetRef ||
    previous.odId !== row.odId ||
    previous.category?.name !== row.category?.name
  );
}

async function writeProduct(strapi, trx, { action, params }, next) {
  if (params.data?.compatibilitySetRef === "") params.data.compatibilitySetRef = null;
  let before = [];
  if (params.documentId) {
    await lockDocumentRows(strapi, trx, params.documentId);
    before = await productVersions(strapi, params.documentId);
  }
  if (action === "clone") {
    params.data ??= {};
    const ref = params.data.compatibilitySetRef;
    if (!ref || before.some((row) => !row.publishedAt && row.compatibilitySetRef === ref)) {
      params.data.compatibilitySetRef = null;
    }
    before = [];
  }
  const result = await next();
  if (!result?.documentId) return result;
  const rows = await productVersions(strapi, result.documentId);
  if (action === "update" && params.data?.compatibilitySetRef !== undefined) {
    await syncExplicitRef(strapi, params, before, rows, result);
  }
  await markPendingAssignments(strapi, before, rows, result);
  const refs = rows
    .filter((row) => row.compatibilitySetRef && changedPair(row, before))
    .map((row) => row.compatibilitySetRef);
  for (const ref of [...new Set(refs)].sort()) {
    await validateAssignment(
      strapi,
      trx,
      ref,
      rows.filter((row) => row.compatibilitySetRef === ref)
    );
  }
  return result;
}

const compatibilityMiddleware = (strapi) => async (context, next) => {
  const { uid, action } = context;
  const setWrite = uid === SET && (writes.has(action) || action === "delete" || action === "unpublish");
  if (!setWrite && !(uid === PRODUCT && writes.has(action))) return next();
  const write = setWrite ? writeSet : writeProduct;
  const run = () => strapi.db.transaction(({ trx }) => write(strapi, trx, context, next));
  try {
    return await (strapi.db.inTransaction() ? strapi.db.savepoint(run) : run());
  } catch (error) {
    throw uid === PRODUCT && isBusyError(error) ? busyError() : error;
  }
};

module.exports = { compatibilityMiddleware };
