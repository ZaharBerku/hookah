"use strict";

const { cityPrefix, cityLabel, regionName, regions, warehousePoint, spellingVariant } = require("./uk");

const words = (value) => String(value ?? "").toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const title = (value) => value.toLowerCase().replace(/(^|[ -])\p{L}/gu, (letter) => letter.toUpperCase());

const location = (address, department, number, contacts) => {
  const invalid = [];
  const text = typeof address === "string" ? address.trim() : "";
  const place = text.split(/[,(]/)[0].trim().replace(cityPrefix, "").replace(/['ʼ]/gu, "’").replace(/\s+/gu, " ");
  const names = regions(text);
  const safe = (value) => !words(value).some((word) => contacts.has(word));
  const city = place.length <= 80 && cityLabel.test(place) && safe(place) ? title(place) : null;
  const [name] = names;
  const region = names.size === 1 && regionName.test(name) && safe(name) ? title(name) : null;
  if (address && !city) invalid.push("city");
  if (names.size && !region) invalid.push("region");

  const point = typeof department === "string" ? warehousePoint(department.trim()) : null;
  const supplied = number && number !== "0";
  const branch = supplied && (typeof number === "string" || Number.isInteger(number)) ? String(number) : null;
  if ((supplied && !/^[1-9]\d{0,5}$/.test(branch)) ||
    (department && !point) || (point?.branch && branch && point.branch !== branch)) invalid.push("branch");
  const destination = {
    city, region,
    branch: invalid.includes("branch") ? null : point?.branch ?? branch,
    kind: point?.kind ?? null,
  };
  return { destination, invalid };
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

const destinationChecks = (order, row, scoped) => {
  const contacts = new Set([order.name, order.lastName, row.RecipientFullName, row.RecipientFullNameEW].flatMap(words));
  const { destination: original } = location(order.address, order.department, null, contacts);
  const { destination, invalid } = location(row.CityRecipient, row.WarehouseRecipient, row.WarehouseRecipientNumber, contacts);
  const checks = {};
  for (const [field, value] of Object.entries(destination)) {
    const expected = scoped?.destination[field] ?? original[field];
    if (invalid.includes(field) || (scoped && value && !expected)) checks[field] = "mismatch";
    else if (!value || !expected) checks[field] = "missing";
    else if (field === "city") checks.city = compareCity(expected, value);
    else checks[field] = value === expected ? "matched" : "mismatch";
  }
  const complete = !invalid.length && !!destination.city &&
    (!!destination.branch || (!original.branch && order.deliveryType !== "warehouse"));
  return { original, destination, checks, complete };
};

module.exports = { destinationChecks, words };
