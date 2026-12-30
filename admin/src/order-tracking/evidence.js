"use strict";

const { hash } = require("node:crypto");
const { deliveryRecipient } = require("../order-portal/recipient");
const { phoneOf } = require("./nova");
const { recipientKey } = require("./store");
const {
  cityPrefix, region, branchNumber, spellingVariant, deliveryLabel, acceptanceLabel, isTransitCity, matchTransitLabel,
  returnLabel, refusalLabel, redirectLabel, problemLabel,
} = require("./uk");

const ACCEPTED = new Set(["4", "41", "5", "6", "7", "8", "101"]);
const RECEIVED = new Set(["9", "10", "11"]);
const MAX_DAY = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const BLOCKED = new Set(["mismatch", "old", "return", "refused", "deleted", "redirected"]);
const permanent = (stage) => BLOCKED.has(stage) && stage !== "mismatch";
const SETTLED = new Set(["created", "accepted", "delivered"]);
const kyiv = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", dateStyle: "short", timeStyle: "medium" });

const carrierTime = (value) => {
  if (typeof value !== "string") return NaN;
  const local = value.replace(/^(\d{2})([.-])(\d{2})\2(\d{4}) /, "$4-$3-$1 ");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(local)) return NaN;
  const epoch = Date.parse(local.replace(" ", "T") + "Z");
  if (!Number.isFinite(epoch)) return NaN;
  // Reject skipped and repeated hours at Kyiv's daylight saving boundaries.
  const matches = [2, 3].map((hours) => epoch - hours * 3_600_000).filter((time) => kyiv.format(time) === local);
  return matches.length === 1 ? matches[0] : NaN;
};

const filled = (value) => ![undefined, null, "", false, 0, "0", "false"].includes(value);
const positive = (value) => [true, 1, "1", "true"].includes(value);
const returned = (row) =>
  [row.LightReturnNumber, row.ReturnNumber].some((value) => typeof value === "string" && /^[1-9]\d{13}$/.test(value)) ||
  [row.IsLightReturn, row.IsReturn, row.PartialReturnGoods].some(positive) ||
  (Array.isArray(row.PartialReturnGoods) && row.PartialReturnGoods.length > 0);
const indirect = (row) => [
  row.LightReturnNumber, row.ReturnNumber, row.IsLightReturn, row.IsReturn,
  Array.isArray(row.PartialReturnGoods) ? row.PartialReturnGoods.length : row.PartialReturnGoods,
].some(filled) || Object.entries(row).some(([field, value]) => {
  if (field === "CreatedOnTheBasis") return !Array.isArray(value) || value.length !== 0;
  if (field === "UndeliveryReasons" && Array.isArray(value)) return value.length !== 0;
  return /^(?:OwnerDocument|CreatedOnTheBasis|LastCreatedOnTheBasis|Redelivery|UndeliveryReasons)/.test(field) && filled(value);
});

const words = (value) => String(value ?? "").toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const city = (value) => words(String(value ?? "").split(/[,(]/)[0].trim().replace(cityPrefix, ""));
const branch = (value) => branchNumber.exec(value)?.[1];
const recipientBranches = (row) => [row.WarehouseRecipientNumber, branch(row.WarehouseRecipient)].filter(filled);

const comparePhone = (phone, value) => {
  if (value == null || value === "") return "missing";
  if (typeof value === "string" && value.includes("*")) {
    const mask = value.replace(/[\s()+-]/g, "").replace(/^0/, "380");
    if (phone && /^[\d*]{12}$/.test(mask) &&
      [...mask].every((char, index) => char === "*" || char === phone[index])) return "missing";
    return "mismatch";
  }
  return phone && phoneOf(value) === phone ? "matched" : "mismatch";
};

const compareCity = (expected, value) => {
  if (!expected.length || value == null || value === "") return "missing";
  if (typeof value !== "string") return "mismatch";
  const actual = city(value);
  if (expected.length !== actual.length) return "mismatch";
  let result = "matched";
  for (const [index, word] of expected.entries()) {
    if (actual[index] === word) continue;
    if (!spellingVariant(word, actual[index])) return "mismatch";
    result = "variant";
  }
  return result;
};

const compatibleMask = (word, token) => {
  if (token.length === 1 && token !== "*") return word.startsWith(token) || spellingVariant(word[0], token);
  const [start, end] = token.split(/\*+/);
  return word.startsWith(start) && word.endsWith(end);
};

const compareName = (expected, value) => {
  if (value == null || value === "") return "missing";
  if (typeof value !== "string" || !/^[\p{L}’'ʼ.*\s-]+$/u.test(value)) return "unknown";
  const tokens = value.toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}*]+/gu) ?? [];
  if (!tokens.length || tokens.some((token) => /\*\p{L}+\*/u.test(token))) return "unknown";
  const partial = [];
  const remaining = [...expected];
  let unmatched = false;
  let result = "matched";
  for (const token of tokens) {
    if (token.includes("*") || token.length === 1) {
      partial.push(token);
      continue;
    }
    let index = remaining.indexOf(token);
    if (index < 0) {
      index = remaining.findIndex((word) => spellingVariant(word, token));
      if (index < 0) {
        unmatched = true;
        continue;
      }
      result = "variant";
    }
    remaining.splice(index, 1);
  }
  if (!expected.length) return partial.length ? "masked" : "missing";
  if (!partial.length) return remaining.length ? "mismatch" : result;
  if (remaining.length && unmatched) return "mismatch";
  if (!remaining.length) return "masked";
  const choices = partial.slice(0, remaining.length)
    .map((token) => remaining.filter((word) => compatibleMask(word, token)));
  for (const options of choices.sort((a, b) => a.length - b.length)) {
    if (!options.length) return "mismatch";
    const index = remaining.findIndex((word) => options.includes(word));
    if (index < 0) return "unknown";
    remaining.splice(index, 1);
  }
  return "masked";
};

const recipientChecks = (order, row) => {
  const phone = phoneOf(order.phoneNumber);
  const name = [...words(order.name), ...words(order.lastName)];
  const number = branch(order.department);
  const branches = recipientBranches(row);
  const expectedRegion = region(order.address);
  const actualRegion = region(row.CityRecipient);
  return {
    phone: comparePhone(phone, row.PhoneRecipient),
    name: compareName(name, row.RecipientFullName),
    nameEW: compareName(name, row.RecipientFullNameEW),
    city: compareCity(city(order.address), row.CityRecipient),
    region: !expectedRegion || !actualRegion ? "missing" : expectedRegion === actualRegion ? "matched" : "mismatch",
    branch: !number || !branches.length ? "missing" :
      branches.every((value) => number === String(value)) ? "matched" : "mismatch",
  };
};

const corroboratesAcceptance = (order, row, code, label) => {
  if (acceptanceLabel.test(label)) return true;
  const match = matchTransitLabel(code, label);
  if (!match) return false;
  const [, place, number, day, month] = match;
  if (place && !isTransitCity(place)) return false;
  if (!number) return true;
  const branches = [branch(order.department), ...recipientBranches(row)].filter(filled);
  return Number(day) > 0 && Number(day) <= MAX_DAY[Number(month)] && branches.every((value) => number === String(value));
};

const stageOf = (order, row, now) => {
  const code = typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode) ? String(row.StatusCode) : "";
  const label = typeof row.Status === "string" ? row.Status.trim().replace(/\s+/g, " ") : "";
  if (code === "102" || code === "103" || refusalLabel.test(label)) return "refused";
  if (code === "2") return "deleted";
  if (code === "104" || redirectLabel.test(label)) return "redirected";
  if (code === "105" || returned(row) || returnLabel.test(label)) return "return";
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  if (created < Math.floor(placed / 1000) * 1000) return "old";
  if (code === "106" || indirect(row) || problemLabel.test(label)) return "linked";
  if (!Number.isFinite(placed) || !Number.isFinite(created) || created > now ||
    row.OwnerDocumentType !== "" || row.LastCreatedOnTheBasisDocumentType !== "" ||
    (row.Status != null && typeof row.Status !== "string")) return "unknown";
  if (RECEIVED.has(code)) {
    const collected = carrierTime(row.RecipientDateTime);
    if (!(collected > created && collected <= now)) return "unknown";
    const receipt = deliveryLabel.exec(label);
    if (row.Status != null && !receipt) return "unknown";
    if (receipt?.[1] && !row.RecipientDateTime.startsWith(receipt[1])) return "unknown";
    return "delivered";
  }
  if (filled(row.RecipientDateTime) || deliveryLabel.test(label)) return "unknown";
  if (code === "1") return "created";
  return ACCEPTED.has(code) && (row.Status == null || corroboratesAcceptance(order, row, code, label))
    ? "accepted" : "unknown";
};

const assess = (order, row, now, previous, key = recipientKey(order)) => {
  const mismatch = previous?.stage === "mismatch";
  const conflicts = mismatch ? { ...(previous.conflicts ?? { phone: previous.recipientKey }) } : {};
  // A trustee phone is never recipient evidence, even in previously stored conflicts.
  delete conflicts.trustee;
  const masked = new Set(previous?.masked);
  const withMasks = (result) => masked.size ? { ...result, masked: [...masked] } : result;
  if (!row) return Object.keys(conflicts).length ? { ...previous, conflicts } : withMasks({ stage: "retry" });
  const stage = stageOf(order, row, now);
  if (BLOCKED.has(stage)) return { stage };
  const direct = SETTLED.has(stage);
  const checks = recipientChecks(deliveryRecipient(order), row);
  for (const [field, result] of Object.entries(checks)) {
    if (result === "mismatch") conflicts[field] = key;
    if (result === "masked") masked.add(field);
    if (direct && result === "matched") masked.delete(field);
    // Only new, direct evidence for the disputed field can clear a conflict after a recipient edit.
    const compatible = result === "matched" || (result === "variant" && checks.phone === "matched");
    if (direct && compatible && conflicts[field] !== key) delete conflicts[field];
  }
  if (Object.keys(conflicts).length) return withMasks({ stage: "mismatch", identity: "mismatch", conflicts });
  if (!direct) return withMasks({ stage });
  const variant = Object.values(checks).includes("variant");
  if (Object.values(checks).includes("unknown") || (variant && checks.phone !== "matched")) {
    return withMasks({ stage: "unknown" });
  }
  return withMasks({ stage, identity: variant || masked.size ? "missing" : checks.phone });
};

const verifiedRecipient = ({ carrier, confirmedFor }, key) =>
  carrier.identity === "matched" || (carrier.identity === "missing" && confirmedFor === key);

const dated = (at, now) => Number.isSafeInteger(at) && at > 0 && at <= now;
const parcelKey = (shipment, key) => hash("sha256", key + ":" + shipment.ttn);
const inTransit = (observation) => ["accepted", "delivered"].includes(observation?.stage) &&
  ["matched", "missing"].includes(observation.identity);

// A recipient edit invalidates display and handoff evidence, but cannot rule out goods on this label.
function movementAt(shipment, now) {
  const { carrier } = shipment;
  if (!carrier?.recipientKey || !dated(carrier.checkedAt, now)) return null;
  if (inTransit(carrier)) return carrier.checkedAt;
  const saved = carrier.earlierMovement ??
    (carrier.stage === "retry" && inTransit(carrier.lastVerified) ? carrier.lastVerified : null);
  return saved && dated(saved.checkedAt, carrier.checkedAt) && saved.parcelKey === parcelKey(shipment, carrier.recipientKey)
    ? saved.checkedAt : null;
}

const uncertainContents = (shipment, now) => {
  const { carrier } = shipment;
  if (["return", "refused", "redirected", "linked"].includes(carrier?.stage)) {
    return dated(carrier.checkedAt, now);
  }
  return movementAt(shipment, now) != null;
};

const buyerObservation = (shipment, key, now) => {
  const carrier = shipment?.carrier;
  if (carrier?.recipientKey !== key || !dated(carrier.checkedAt, now)) return null;
  if (carrier.stage !== "retry") return carrier;
  const saved = carrier.lastVerified;
  if (!SETTLED.has(saved?.stage) || !dated(saved.checkedAt, carrier.checkedAt) ||
      saved.parcelKey !== parcelKey(shipment, key) ||
      !verifiedRecipient({ carrier: saved, confirmedFor: shipment.confirmedFor }, key)) return null;
  return saved;
};

const observe = (shipment, order, rows, key, checkedAt) => {
  const previous = shipment.carrier;
  if (permanent(previous?.stage)) return { ...shipment, confirmedFor: null };
  const row = rows?.get(shipment.ttn);
  const result = assess(order, row, checkedAt, previous, key);
  const confirmedFor = !BLOCKED.has(result.stage) && shipment.confirmedFor === key ? key : null;
  if (!row && result.stage === "mismatch") return { ...shipment, confirmedFor, carrier: result };
  const carrier = { ...result, identity: result.identity ?? null, recipientKey: key, checkedAt };
  if (!permanent(carrier.stage) && !inTransit(carrier)) {
    const earlier = movementAt(shipment, checkedAt);
    if (earlier != null) carrier.earlierMovement = { parcelKey: parcelKey(shipment, key), checkedAt: earlier };
  }
  if (result.stage === "retry") {
    const last = buyerObservation(shipment, key, checkedAt);
    if (SETTLED.has(last?.stage) && verifiedRecipient({ carrier: last, confirmedFor }, key)) {
      // Keep one dated display fact. Only the top-level observation can drive a transition.
      carrier.lastVerified = {
        parcelKey: parcelKey(shipment, key), stage: last.stage, identity: last.identity, checkedAt: last.checkedAt,
      };
    }
  }
  return { ...shipment, confirmedFor, carrier };
};

function uncertainMovement({ ttn, carrier }, order, rows, now) {
  if (!["linked", "unknown"].includes(carrier.stage)) return false;
  const row = rows?.get(ttn);
  if (!row || !(typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode))) return false;
  const code = String(row.StatusCode);
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  return (ACCEPTED.has(code) || RECEIVED.has(code)) && created >= Math.floor(placed / 1000) * 1000 && created <= now;
}

const provenReceipt = (shipment, key) =>
  shipment.carrier.stage === "delivered" && verifiedRecipient(shipment, key);

module.exports = { assess, observe, BLOCKED, SETTLED, buyerObservation, verifiedRecipient, provenReceipt, uncertainContents, uncertainMovement };
