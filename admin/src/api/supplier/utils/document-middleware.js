"use strict";

const { errors } = require("@strapi/utils");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("../../../supplier-watch/content-types");
const { toTime } = require("../../../supplier-watch/freshness");
const { PRODUCT_UID, UPDATE, requestAbility } = require("../../../supplier-watch/permissions");

const LOCK_FIELDS = ["runOwner", "runLeaseUntil"];
const RUN_FIELDS = [
  ...LOCK_FIELDS,
  "lastRunAt",
  "lastRunStatus",
  "lastRunSummary",
  "lastFullRunAt",
  "lastFullRunStatus",
  "lastScheduledRunAt",
  "lastScheduledRunStatus",
];
const SHOWN_RUN = ["lastRunAt", "lastRunStatus"];

/** A supplier with items cannot be deleted, so no item is left without its supplier. */
const supplierDeleteGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_UID || context.action !== "delete" || !context.params?.documentId) return next();
  const count = await strapi.db.query(SUPPLIER_ITEM_UID).count({
    where: { supplier: { documentId: context.params.documentId } },
  });
  if (count > 0) {
    throw new errors.ValidationError(`This supplier still has ${count} supplier items; delete them before the supplier`);
  }
  return next();
};

const resultingMode = async (strapi, context) => {
  const data = context.params?.data ?? {};
  if (Object.hasOwn(data, "mode")) return data.mode;
  if (context.action === "create" || !context.params?.documentId) return null;
  const current = await strapi.db.query(SUPPLIER_UID).findOne({ select: ["mode"], where: { documentId: context.params.documentId } });
  return current?.mode ?? null;
};

// A supplier in `apply` mode writes product prices and stock, so only a requester who can update products
// may create, switch or edit one. Code running outside a request is not limited.
const supplierApplyModeGuardMiddleware = (strapi) => async (context, next) => {
  if (context.uid !== SUPPLIER_UID || !["create", "update"].includes(context.action)) return next();
  const ctx = strapi.requestContext?.get?.();
  if (!ctx || (await resultingMode(strapi, context)) !== "apply") return next();
  const ability = await requestAbility(strapi, ctx);
  if (typeof ability?.can !== "function" || ability.can(UPDATE, PRODUCT_UID) !== true) {
    throw new errors.ForbiddenError("A supplier in apply mode writes product prices and stock; this needs the update permission on products");
  }
  return next();
};

// Read from the request, because the update no longer has the fields the editor's role may not change.
const sentForm = (strapi, documentId) => {
  const ctx = strapi.requestContext?.get?.();
  const { model, id } = ctx?.params ?? {};
  return model === SUPPLIER_UID && id === documentId ? ctx.request.body : null;
};

// Locks the row, so a run cannot end before the transaction does.
const isLastRun = async (strapi, documentId, { lastRunAt, lastRunStatus }) => {
  const row = await strapi.db.queryBuilder(SUPPLIER_UID).select(SHOWN_RUN).where({ documentId }).first().forUpdate().execute();
  return toTime(row?.lastRunAt) === toTime(lastRunAt) && (row?.lastRunStatus ?? null) === (lastRunStatus ?? null);
};

/**
 * An empty `lastScheduledRunAt` makes the supplier due again, but a form also sends one that was empty when it loaded.
 * So it counts while the last run sent with it is still the last one, and never in a form that shows no last run.
 */
const saveEmptySchedule = (strapi, params, data, next) => {
  const form = sentForm(strapi, params.documentId);
  const namesOnlyChanges = !form || Object.keys(form).length === 1;
  const sent = form ?? params.data;
  const shown = SHOWN_RUN.filter((field) => Object.hasOwn(sent, field));
  if (shown.length === SHOWN_RUN.length) {
    return strapi.db.transaction(async () => {
      if (await isLastRun(strapi, params.documentId, sent)) data.lastScheduledRunAt = null;
      return next();
    });
  }
  if (shown.length === 0 && namesOnlyChanges) data.lastScheduledRunAt = null;
  return next();
};

/**
 * Only the watch writes the run fields, past the documents service. The admin form sends back every attribute it
 * loaded, and old run fields among them would end a run that goes on or bring back one that ended.
 */
const supplierRunFieldsMiddleware = (strapi) => async (context, next) => {
  const { uid, action, params } = context;
  if (uid !== SUPPLIER_UID) return next();
  if (action === "clone") {
    const empty = Object.fromEntries(RUN_FIELDS.map((field) => [field, null]));
    context.params = { ...params, data: { ...params.data, ...empty } };
  } else if (params?.data && ["create", "update"].includes(action)) {
    const data = { ...params.data };
    for (const field of action === "update" ? RUN_FIELDS : LOCK_FIELDS) delete data[field];
    context.params = { ...params, data };
    if (action === "update" && params.data.lastScheduledRunAt === null) return saveEmptySchedule(strapi, params, data, next);
  }
  return next();
};

module.exports = { supplierApplyModeGuardMiddleware, supplierDeleteGuardMiddleware, supplierRunFieldsMiddleware };
