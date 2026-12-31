"use strict";

const { deliveryRecipient } = require("../order-portal/recipient");
const { cityPrefix, isCityLabel, regionName, regions, warehousePoint, spellingVariant } = require("./uk");

const words = (value) => String(value ?? "").toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const title = (value) => value.toLowerCase().replace(/(^|[ -])\p{L}/gu, (letter) => letter.toUpperCase());
const scalar = (value) => typeof value === "string" || Number.isInteger(value);

const branchEvidence = (department, { number, ordered, isOrderCity, deliveryType }) => {
  const description = scalar(department) ? String(department).trim() : "";
  const point = warehousePoint(description, ordered, isOrderCity, deliveryType);
  if (point.uncertain) return ordered ? point : { invalid: true };
  const supplied = number && number !== "0";
  const numeric = supplied && scalar(number) ? String(number) : null;
  const branch = numeric ?? point.branch ?? point.numbers[0] ?? null;
  const malformed = (department && !scalar(department)) || (supplied && !numeric) ||
    (branch && !/^[1-9]\d{0,5}$/.test(branch));
  const contradictory = point.ambiguous || (point.branch && point.branch !== branch) ||
    point.numbers.some((value) => value !== branch);
  // The first number and its own type constrain the comparison without supplying a display point.
  if (ordered && point.first && (!point.branch || malformed || contradictory)) {
    return { branch: point.first, comparisonKind: point.kind };
  }
  if (malformed || contradictory) return { invalid: true };
  return { branch, display: numeric ?? point.branch ?? null, kind: point.kind ?? null };
};

const cityOf = (text) => text.split(/[,(]/)[0].trim().replace(cityPrefix, "").replace(/\.$/u, "")
  .replace(/['ʼ]/gu, "’").replace(/\s+/gu, " ");

const location = (address, point, contacts) => {
  const invalid = [];
  const text = typeof address === "string" ? address.trim() : "";
  const place = cityOf(text);
  const names = regions(text);
  const safe = (value) => !words(value).some((word) => contacts.has(word));
  const city = place.length <= 80 && isCityLabel(place) && safe(place) ? title(place) : null;
  const [name] = names;
  const region = names.size === 1 && regionName.test(name) && safe(name) ? title(name) : null;
  if (address && !words(place).length) invalid.push("city");
  if (names.size > 1) invalid.push("region");

  if (point.invalid) invalid.push("branch");
  const destination = { city, region, branch: point.display ?? null, kind: point.kind ?? null };
  const values = {
    city: place || null, region: name ? title(name) : null, branch: point.branch ?? null,
    kind: point.comparisonKind ?? destination.kind,
  };
  return { destination, values, invalid };
};

const compareCity = (left, right) => {
  const expected = words(left);
  const actual = words(right);
  if (expected.length !== actual.length) return "mismatch";
  let result = "matched";
  for (const [index, word] of expected.entries()) {
    if (actual[index] === word) continue;
    if (!spellingVariant(word, actual[index])) return "mismatch";
    result = "variant";
  }
  return result;
};

const compare = (original, { values, invalid = [] }, previous) => {
  const checks = {};
  for (const [field, value] of Object.entries(values)) {
    const expected = previous?.[field] ?? original[field];
    if (invalid.includes(field) || (previous && value && !expected)) checks[field] = "mismatch";
    else if (!value || !expected) checks[field] = "missing";
    else if (field === "city") checks.city = compareCity(expected, value);
    else checks[field] = value === expected ? "matched" : "mismatch";
  }
  return checks;
};

const differences = (checks) => Object.keys(checks).filter((field) => checks[field] === "mismatch");

const retiredPoint = ({ phase, destination, summary }) => {
  // A disrupted return to the order point still needs a distinct comparison for the next question.
  if (summary?.previous && !differences(compare(summary.order, { values: destination })).length) return summary.previous;
  return { phase, destination };
};

const destinationChecks = (order, row, previous) => {
  const { name, lastName } = deliveryRecipient(order);
  const contacts = new Set([order.name, order.lastName, name, lastName, row.RecipientFullName, row.RecipientFullNameEW].flatMap(words));
  const isOrderCity = (prefix) => {
    const city = cityOf(typeof order.address === "string" ? order.address : "");
    return isCityLabel(city) && compareCity(city, cityOf(prefix.split(",").at(-1))) !== "mismatch";
  };
  const point = branchEvidence(order.department, { ordered: true, isOrderCity, deliveryType: order.deliveryType });
  const ordered = location(order.address, point, contacts);
  const recipient = branchEvidence(row.WarehouseRecipient, { number: row.WarehouseRecipientNumber });
  const actual = location(row.CityRecipient, recipient, contacts);
  const { destination, values, invalid } = actual;
  if (point.uncertain) invalid.push("branch");
  const originalChecks = compare(ordered.values, actual);
  const checks = previous ? compare(ordered.values, actual, previous) : originalChecks;
  const changes = differences(checks);
  const confirmedChange = changes.some((field) =>
    !invalid.includes(field) && destination[field] && (previous?.[field] ?? ordered.destination[field]));
  const fromOriginal = differences(originalChecks);
  const disputed = fromOriginal.length ? fromOriginal : changes;
  const cityKnown = !!destination.city || (checks.city === "matched" && isCityLabel(values.city));
  const visible = disputed.every((field) => destination[field] && (!ordered.values[field] || ordered.destination[field]));
  const complete = !invalid.length && visible && cityKnown && (!values.region || !!destination.region) &&
    (!!destination.branch || (!ordered.values.branch && order.deliveryType !== "warehouse"));
  const omitted = previous && Object.entries(previous).some(([field, value]) => value && !destination[field]);
  const branch = values.branch ?? previous?.branch ?? ordered.values.branch;
  return {
    original: ordered.destination, destination, checks, branch, disputed, changed: changes.length > 0,
    confirmedChange, canAsk: complete && disputed.length > 0 && (!omitted || changes.length > 0),
    exact: complete && !changes.length && !omitted && checks.city === "matched",
  };
};

module.exports = { destinationChecks, retiredPoint, words };
