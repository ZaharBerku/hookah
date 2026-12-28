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

/**
 * An empty `lastScheduledRunAt` makes the supplier due again. The form sends a field that was empty when it loaded the
 * same way, so with the run fields around it the value counts only while they still match the last run.
 */
const clearsSchedule = async (strapi, { documentId, data }) => {
  if (data.lastScheduledRunAt !== null) return false;
  if (!["lastRunAt", "lastRunStatus"].some((field) => Object.hasOwn(data, field))) return true;
  const row = await strapi.db.query(SUPPLIER_UID).findOne({
    select: ["lastRunAt", "lastRunStatus", "lastScheduledRunAt"],
    where: { documentId },
  });
  return row?.lastScheduledRunAt != null &&
    toTime(row.lastRunAt) === toTime(data.lastRunAt) &&
    (row.lastRunStatus ?? null) === (data.lastRunStatus ?? null);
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
    const cleared = action === "update" && (await clearsSchedule(strapi, params));
    for (const field of action === "update" ? RUN_FIELDS : LOCK_FIELDS) delete data[field];
    if (cleared) data.lastScheduledRunAt = null;
    context.params = { ...params, data };
  }
  return next();
};

module.exports = { supplierApplyModeGuardMiddleware, supplierDeleteGuardMiddleware, supplierRunFieldsMiddleware };
