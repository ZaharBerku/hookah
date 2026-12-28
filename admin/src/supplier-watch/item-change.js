"use strict";

const DATA_FIELDS = ["url", "name", "brand", "model", "price", "inStock", "options"];
const KEPT_WHEN_MISSING = ["brand", "model", "price"];
const RESTORABLE_STATES = new Set(["new", "linked", "drafted", "ignored"]);

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const positivePrice = (value) => {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
};

const normalizeOptions = (options) =>
  (Array.isArray(options) ? options : [])
    .filter((option) => option && typeof option.name === "string")
    .map((option) => ({ name: option.name, id: option.id ?? null }));

const optionsKey = (options) =>
  JSON.stringify(
    normalizeOptions(options)
      .map(({ name, id }) => [name.normalize("NFC"), id])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

const sameValue = (field, a, b) => {
  if (field === "price") {
    const [x, y] = [toNumber(a), toNumber(b)];
    return x === null || y === null ? x === y : Math.abs(x - y) < 0.005;
  }
  if (field === "options") return optionsKey(a) === optionsKey(b);
  return (a ?? null) === (b ?? null);
};

const fieldsFromPage = (page, url) => ({
  externalId: String(page.externalId),
  url,
  name: page.name,
  brand: page.brand ?? null,
  model: page.model ?? null,
  price: positivePrice(page.price),
  inStock: page.inStock,
  options: normalizeOptions(page.options),
});

const isRuleIgnored = (item) => item.state === "ignored" && item.ignoredBy === "rule";

const reasonsKey = (reasons) =>
  (Array.isArray(reasons) ? reasons : []).map((reason) => `${reason?.code}:${reason?.value ?? ""}`).join("|");

const nextState = ({ item, candidate, linked, reasonsFor }) => {
  const restored = RESTORABLE_STATES.has(item.stateBeforeGone) ? item.stateBeforeGone : "new";
  const state = item.state === "gone" ? restored : item.state;
  const kept = state === "drafted" || (state === "ignored" && !isRuleIgnored(item));
  if (kept) return { state, reasons: null };
  if (linked) return { state: "linked", reasons: null };
  const reasons = reasonsFor(candidate);
  return reasons.length > 0 ? { state: "ignored", reasons } : { state: "new", reasons: null };
};

const changedFields = (item, { url, page, retailInvalid }) => {
  const next = page ? fieldsFromPage(page, url) : { url };
  if (retailInvalid) delete next.price;
  if (page) for (const field of KEPT_WHEN_MISSING) if (next[field] === null) next[field] = item[field];
  const changes = {};
  for (const field of DATA_FIELDS) {
    if (!Object.hasOwn(next, field) || sameValue(field, item[field], next[field])) continue;
    changes[field] = { from: item[field], to: next[field] };
  }
  return changes;
};

/**
 * What an observation changes in a stored item, and why. `data` is what to write and is empty when nothing
 * changed. `reasonsFor` tells why the rules ignore an item with the given fields.
 */
const planItemChange = ({ item, url, page, pageError, retailInvalid, cost, owner, linked, runAt, reasonsFor }) => {
  const changes = changedFields(item, { url, page, retailInvalid });
  const data = Object.fromEntries(Object.entries(changes).map(([field, { to }]) => [field, to]));
  if (retailInvalid) data.lastPageAt = null;
  if (cost !== null && !sameValue("price", item.costPrice, cost)) Object.assign(data, { costPrice: cost, costChangedAt: runAt });

  const candidate = { ...item, ...data };
  const { state, reasons } = nextState({ item, candidate, linked, reasonsFor });
  const stateChanged = state !== item.state;
  const reasonsChanged = reasons !== null && reasonsKey(reasons) !== reasonsKey(item.lastChange?.ignoredReasons);
  const changed = Object.keys(changes).length > 0 || stateChanged || reasonsChanged;
  const returned = item.state === "gone";
  const reportNew = state === "new" && !item.reportedNewAt;
  const ignoredBy = state === "ignored" ? (reasons ? "rule" : item.ignoredBy ?? "person") : null;

  if (stateChanged) data.state = state;
  if (stateChanged || ignoredBy !== item.ignoredBy) data.ignoredBy = ignoredBy;
  if (returned || item.stateBeforeGone !== null) data.stateBeforeGone = null;
  if (changed) {
    data.lastChange = {
      at: runAt.toISOString(),
      fields: changes,
      ...(stateChanged ? { state: { from: item.state, to: state } } : {}),
      ...(reasons ? { ignoredReasons: reasons } : {}),
    };
  }
  if (owner.id !== item.watchId) data.watch = owner.documentId;
  if (pageError) data.lastPageError = pageError;
  else if (page && item.lastPageError !== null) data.lastPageError = null;
  if (reportNew) data.reportedNewAt = runAt;

  return { data, changes, changed, state, stateChanged, reasons, returned, reportNew, inStock: candidate.inStock };
};

module.exports = {
  DATA_FIELDS,
  fieldsFromPage,
  isRuleIgnored,
  normalizeOptions,
  planItemChange,
  positivePrice,
  sameValue,
};
