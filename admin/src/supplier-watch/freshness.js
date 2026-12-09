"use strict";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_DAYS = 7;
const FRESH_RUN_STATUSES = new Set(["ok", "partial"]);

const toTime = (value) => {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

// A gone item always counts as out, since being gone does not depend on the item's own data.
const exclusionOf = (item, runTime) => {
  if (item.state === "gone") return null;
  const seenAt = toTime(item.lastSeenAt);
  if (seenAt === null || seenAt < runTime) return { reason: "not-seen-this-run" };
  if (item.lastPageError) return { reason: "page-error", lastPageError: item.lastPageError };
  const pageAt = toTime(item.lastPageAt);
  if (pageAt === null || pageAt < runTime) return { reason: "page-not-read-this-run" };
  return null;
};

const freshnessWindowMs = (supplier) => {
  const days = Number.isInteger(supplier?.intervalDays) && supplier.intervalDays > 0 ? supplier.intervalDays : DEFAULT_INTERVAL_DAYS;
  return (2 * days + 1) * DAY_MS;
};

/**
 * Why the data of another supplier's item cannot be used now, or null when it is fresh: the supplier is
 * enabled, its latest full run ended ok or partial no longer than two intervals and a day ago,
 * and that run saw the item and read its page (or the item is gone).
 */
const otherSupplierStaleReason = (link, now) => {
  if (!link.item || !link.supplier) return "link-broken";
  const supplier = link.supplier;
  if (supplier.enabled !== true) return "supplier-disabled";
  const runTime = toTime(supplier.lastFullRunAt);
  if (runTime === null || !FRESH_RUN_STATUSES.has(supplier.lastFullRunStatus)) return "no-successful-full-run";
  if (now - runTime > freshnessWindowMs(supplier)) return "full-run-too-old";
  return exclusionOf(link.item, runTime)?.reason ?? null;
};

/** The running supplier's own item counts only when this run saw it and read its page in a watch that succeeded. */
const ownStaleReason = (link, runTime, okWatches) => {
  if (!link.item) return "link-broken";
  const exclusion = exclusionOf(link.item, runTime);
  if (exclusion) return exclusion.reason;
  if (okWatches && !okWatches.has(link.item.watchDocumentId)) return "held-back";
  return null;
};

/** An item ignored by a person, also one that is gone and will come back ignored. */
const isPersonIgnored = (item) =>
  Boolean(item) && ((item.state === "ignored" && item.ignoredBy !== "rule") || (item.state === "gone" && item.stateBeforeGone === "ignored"));

/**
 * Why a link takes no part in the decision: an item ignored by a person never does; of another supplier,
 * only enabled suppliers in apply mode count.
 */
const unusedReason = (link, own) => {
  if (isPersonIgnored(link.item)) return "item-ignored";
  if (own || !link.supplier) return null;
  if (link.supplier.enabled !== true) return "supplier-disabled";
  if (link.supplier.mode !== "apply") return "supplier-report-mode";
  return null;
};

const classifyLink = (link, { supplierDocumentId, runTime, now }, okWatches = null) => {
  const own = Boolean(link.supplier) && link.supplier.documentId === supplierDocumentId;
  const unused = unusedReason(link, own);
  const staleReason = unused ?? (own ? ownStaleReason(link, runTime, okWatches) : otherSupplierStaleReason(link, now));
  return { ...link, own, unused, fresh: staleReason === null, staleReason };
};

module.exports = {
  DAY_MS,
  FRESH_RUN_STATUSES,
  classifyLink,
  exclusionOf,
  freshnessWindowMs,
  isPersonIgnored,
  otherSupplierStaleReason,
  toTime,
  unusedReason,
};
