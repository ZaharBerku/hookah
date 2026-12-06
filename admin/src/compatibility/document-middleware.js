"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair } = require("./rules");
const { lockDocumentRows, isBusyError, busyError } = require("../api/product/utils/stock");

const { lockSet, lockPublicationOwnerSets } = require("./set-locks");
const { checkEditorVersion } = require("./editor-version");
const { checkProductAction, checkPartAccess } = require("./editor-permissions");

const { refreshStorefrontCoalesced } = require("../storefront/refresh");

const writes = new Set(["create", "update", "clone", "publish", "discardDraft", "delete", "unpublish"]);
const productFields = {
  select: ["documentId", "locale", "odId", "numberOf", "compatibilitySetRef", "publishedAt", "updatedAt"],
  populate: { category: { select: ["name"] } },
};

function invalid(path, message) {
  throw new errors.ValidationError(message, { errors: [{ path, message, name: "ValidationError" }] });
}

function incompleteTranslation(row, versions) {
  return !row.publishedAt && !row.category && versions.some(sibling =>
    sibling.documentId === row.documentId && sibling.odId === row.odId && sibling.locale !== row.locale && eligibleProduct(sibling)
  );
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
  const sources = owners.filter(row => !incompleteTranslation(row, owners));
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
    const versions = targets.filter(target =>
      target.documentId === item.targetDocumentId && !incompleteTranslation(target, targets)
    );
    if (!versions.length || !versions.every(eligibleProduct))
      invalid(path, "Choose an existing technical product.");
    if (sources.some((owner) => versions.some((target) => !eligiblePair(owner, target)))) {
      invalid(path, "This part cannot be assigned to one of the source products.");
    }
    const keys = [item.targetDocumentId, ...versions.map((row) => row.odId).filter((id) => id != null)];
    if (keys.some((key) => seen.has(key))) invalid(path, "Choose each SKU only once.");
    for (const key of keys) seen.add(key);
  }
}

async function validateAssignment(strapi, trx, ref, owners) {
  await lockSet(strapi, trx, ref);
  if (!owners.every(eligibleProduct)) invalid(["compatibilitySetRef"], "Choose a technical source product.");
  const sets = await strapi.db.query(SET).findMany({ where: { documentId: ref }, populate: ["items"] });
  if (!sets.length) invalid(["compatibilitySetRef"], "Choose an existing compatibility set.");
  for (const set of sets) await validateSet(strapi, set, owners);
}

async function writeSet(strapi, { trx, onCommit }, context, next) {
  const { action, params } = context;
  if (params.documentId) await lockSet(strapi, trx, params.documentId);
  const state = strapi.requestContext.get()?.state;
  const readDraft = state?.compatibilityEditor && params.documentId &&
    (action === "update" || state.compatibilityDraftVersion !== undefined);
  const previous = readDraft
    ? await strapi.documents(SET).findOne({
        documentId: params.documentId,
        status: "draft",
        ...(action === "update" ? { populate: ["items"] } : { fields: ["updatedAt"] }),
      })
    : null;
  if (readDraft) await checkEditorVersion(strapi, context, previous);
  const deleting = action === "delete" || action === "unpublish";
  const live = deleting && await strapi.db.query(SET).findOne({
    where: { documentId: params.documentId, publishedAt: { $notNull: true } },
    select: ["id"],
  });
  const result = await next();
  if (deleting) {
    if (live && result.entries.some(row => row.id === live.id)) {
      onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a set removal" }));
    }
    return result;
  }
  const entry = result?.entries ? result.entries[0] : result;
  if (!entry) return result;
  const owners = await strapi.db.query(PRODUCT).findMany({
    where: { compatibilitySetRef: entry.documentId },
    ...productFields,
  });
  const set = await strapi.db.query(SET).findOne({ where: { id: entry.id }, populate: ["items"] });
  if (set) {
    await validateSet(strapi, set, owners);
    if (set.publishedAt) onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a set publication" }));
    if (state?.compatibilityEditor && ["update", "clone", "create"].includes(action)) {
      const known = new Set(previous?.items?.map(item => item.targetDocumentId));
      await checkPartAccess(strapi, state, set.items.filter(item => !known.has(item.targetDocumentId)));
    }
  }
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
    const oldDraft = before.find(row => row.id === draft.id);
    const oldLive = live && before.find(row => row.id === live.id);
    const staleStamp = oldDraft && oldDraft.compatibilitySetRef !== draft.compatibilitySetRef &&
      new Date(draft.updatedAt) <= new Date(oldDraft.updatedAt);
    const wasModified = oldDraft && oldLive && new Date(oldDraft.updatedAt) > new Date(oldLive.updatedAt);
    const pending = live && (draft.compatibilitySetRef !== live.compatibilitySetRef ||
      (wasModified && (staleStamp || oldLive.compatibilitySetRef !== live.compatibilitySetRef)));
    const publishedTime = live ? new Date(live.updatedAt).getTime() : 0;
    if (!staleStamp && !(pending && new Date(draft.updatedAt).getTime() <= publishedTime)) continue;
    const updatedAt = new Date(Math.max(
      Date.now(), new Date(draft.updatedAt).getTime() + 1, pending ? publishedTime + 1 : 0
    ));
    const ids = [draft.id];
    // Advance both clocks together when a sibling's new assignment is already live.
    if (live && !pending && updatedAt.getTime() > publishedTime) ids.push(live.id);
    await strapi.db.query(PRODUCT).updateMany({ where: { id: { $in: ids } }, data: { updatedAt } });
    for (const entry of result.entries ?? [result]) {
      if (ids.includes(entry.id) && "updatedAt" in entry) entry.updatedAt = updatedAt;
    }
  }
}

function changedPair(row, before) {
  const sameStatus = before.filter((old) => Boolean(old.publishedAt) === Boolean(row.publishedAt));
  const localized = sameStatus.find((old) => old.locale === row.locale);
  const previous = localized ?? sameStatus[0];
  if (!previous || previous.compatibilitySetRef !== row.compatibilitySetRef || previous.odId !== row.odId) return true;
  // A new draft may inherit its sibling's assignment before the translator supplies a category.
  if (!localized && !row.publishedAt && !row.category) return false;
  return previous.category?.name !== row.category?.name;
}

async function writeProduct(strapi, { trx, onCommit }, context, next) {
  const { action, params } = context;
  if (params.data?.compatibilitySetRef === "") params.data.compatibilitySetRef = null;
  let before = [];
  if (params.documentId) {
    await lockDocumentRows(strapi, trx, params.documentId);
    if (action !== "clone") before = await productVersions(strapi, params.documentId);
  }
  if (action === "clone") {
    params.data ??= {};
    params.data.compatibilitySetRef ??= null;
  }
  const state = strapi.requestContext.get()?.state;
  if (state?.compatibilityEditor) {
    await checkProductAction(strapi, state, { action, params }, before);
    if (state.compatibilityDraftVersion !== undefined) {
      const locale = params.locale ?? await strapi.localization.getDefaultLocale();
      const draft = before.find(row => !row.publishedAt && row.locale === locale);
      await checkEditorVersion(strapi, context, draft, before);
    }
  }
  await lockPublicationOwnerSets(strapi, trx, action, params, before);
  const result = await next();
  if (!result?.documentId) return result;
  const rows = await productVersions(strapi, result.documentId);
  if (action === "update" && params.data?.compatibilitySetRef !== undefined) {
    await syncExplicitRef(strapi, params, before, rows, result);
  }
  const oldLive = before.filter(row => row.publishedAt);
  const live = rows.filter(row => row.publishedAt);
  if (oldLive.length !== live.length || live.some(row => {
    const old = oldLive.find(entry => entry.id === row.id);
    return !old || old.numberOf !== row.numberOf || old.compatibilitySetRef !== row.compatibilitySetRef;
  })) {
    onCommit(() => refreshStorefrontCoalesced(strapi, { reason: "a published product change" }));
  }
  if (action === "delete" || action === "unpublish") return result;
  await markPendingAssignments(strapi, before, rows, result);
  const changed = rows.filter(row => row.compatibilitySetRef && changedPair(row, before));
  for (const ref of [...new Set(changed.map(row => row.compatibilitySetRef))].sort()) {
    const owners = rows.filter(row => row.compatibilitySetRef === ref);
    const assigned = params.data?.compatibilitySetRef === ref && before.some(row => !row.publishedAt && row.compatibilitySetRef !== ref);
    const required = owners.filter(row => assigned || changed.includes(row) || !incompleteTranslation(row, owners));
    await validateAssignment(strapi, trx, ref, required);
  }
  return result;
}

const compatibilityMiddleware = (strapi) => async (context, next) => {
  const { uid, action } = context;
  if (!writes.has(action) || (uid !== SET && uid !== PRODUCT)) return next();
  const write = uid === SET ? writeSet : writeProduct;
  const run = () => strapi.db.transaction((transaction) => write(strapi, transaction, context, next));
  try {
    return await (strapi.db.inTransaction() ? strapi.db.savepoint(run) : run());
  } catch (error) {
    throw uid === PRODUCT && isBusyError(error) ? busyError() : error;
  }
};

module.exports = { compatibilityMiddleware, lockSet, validateAssignment, productVersions };
