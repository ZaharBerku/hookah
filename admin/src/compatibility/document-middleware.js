"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, SET, MAX_ITEMS, eligibleProduct, eligiblePair } = require("./rules");
const { lockDocumentRows, isBusyError, busyError } = require("../api/product/utils/stock");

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

async function writeSet(strapi, { trx, onCommit }, { action, params }, next) {
  if (params.documentId) await lockSet(strapi, trx, params.documentId);
  const state = strapi.requestContext.get()?.state;
  const readDraft = state?.compatibilityEditor && params.documentId &&
    (action === "update" || (action === "publish" && state.compatibilityDraftVersion));
  const previous = readDraft
    ? await strapi.documents(SET).findOne({
        documentId: params.documentId,
        status: "draft",
        ...(action === "update" ? { populate: ["items"] } : { fields: ["updatedAt"] }),
      })
    : null;
  if (readDraft) checkEditorVersion(strapi, SET, params.documentId, previous);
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

function checkEditorVersion(strapi, model, documentId, draft) {
  const ctx = strapi.requestContext.get();
  const expected = ctx?.state.compatibilityDraftVersion;
  if (!expected || ctx.params.model !== model || ctx.params.id !== documentId) return;
  if (!draft || new Date(draft.updatedAt).toISOString() !== expected) {
    ctx.throw(409, "The draft has changed. Reload the entry and review your changes.");
  }
  // Content Manager can save and publish the same locked draft in one transaction.
  delete ctx.state.compatibilityDraftVersion;
}

async function writeProduct(strapi, { trx, onCommit }, { action, params }, next) {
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
    if (state.compatibilityDraftVersion && (action === "update" || action === "publish")) {
      const locale = params.locale ?? await strapi.localization.getDefaultLocale();
      const draft = before.find(row => !row.publishedAt && row.locale === locale);
      checkEditorVersion(strapi, PRODUCT, params.documentId, draft);
    }
  }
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
