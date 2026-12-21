"use strict";

const { phoneOf } = require("./nova");
const { recipientKey } = require("./store");
const {
  cityPrefix, branchNumber, spellingVariant, deliveryLabel, returnLabel, refusalLabel, redirectLabel, problemLabel,
} = require("./uk");

const ACCEPTED = new Set(["4", "41", "5", "6", "7", "8", "101"]);
const RECEIVED = new Set(["9", "10", "11"]);
const BLOCKED = new Set(["mismatch", "old", "return", "refused", "deleted", "redirected"]);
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
].some(filled) || Object.entries(row).some(([field, value]) =>
  /^(?:OwnerDocument|CreatedOnTheBasis|LastCreatedOnTheBasis|Redelivery|UndeliveryReasons)/.test(field) && filled(value));

const words = (value) => String(value ?? "").toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const city = (value) => words(String(value ?? "").split(/[,(]/)[0].trim().replace(cityPrefix, ""));
const branch = (value) => branchNumber.exec(value)?.[1];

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

const compareWords = (expected, value, ordered = false) => {
  if (!expected.length || value == null || value === "") return "missing";
  if (typeof value !== "string") return "mismatch";
  const actual = ordered ? city(value) : words(value);
  if (!actual.length) return "mismatch";
  if (ordered && expected.length !== actual.length) return "mismatch";
  let result = "matched";
  for (const [index, word] of expected.entries()) {
    const options = ordered ? [actual[index]] : actual;
    if (options.includes(word)) continue;
    if (!options.some((other) => spellingVariant(word, other))) return "mismatch";
    result = "variant";
  }
  return result;
};

const recipientChecks = (order, row) => {
  const phone = phoneOf(order.phoneNumber);
  const name = [...words(order.name), ...words(order.lastName)];
  const number = branch(order.department);
  const branches = [row.WarehouseRecipientNumber, branch(row.WarehouseRecipient)].filter(filled);
  return {
    phone: comparePhone(phone, row.PhoneRecipient),
    trustee: !filled(row.TrusteeRecipientPhone) ? "missing" :
      phone && phoneOf(row.TrusteeRecipientPhone) === phone ? "matched" : "mismatch",
    name: compareWords(name, row.RecipientFullName),
    nameEW: compareWords(name, row.RecipientFullNameEW),
    city: compareWords(city(order.address), row.CityRecipient, true),
    branch: !number || !branches.length ? "missing" :
      branches.every((value) => number === String(value)) ? "matched" : "mismatch",
  };
};

const stageOf = (order, row, now) => {
  const code = typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode) ? String(row.StatusCode) : "";
  const label = typeof row.Status === "string" ? row.Status : "";
  if (code === "102" || code === "103" || refusalLabel.test(label)) return "refused";
  if (code === "2") return "deleted";
  if (code === "104" || redirectLabel.test(label)) return "redirected";
  if (code === "105" || code === "106" || returned(row) || returnLabel.test(label)) return "return";
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  if (created < Math.floor(placed / 1000) * 1000) return "old";
  if (indirect(row) || problemLabel.test(label)) return "linked";
  if (!Number.isFinite(placed) || !Number.isFinite(created) || created > now ||
    row.OwnerDocumentType !== "" || row.LastCreatedOnTheBasisDocumentType !== "" ||
    (row.Status != null && typeof row.Status !== "string")) return "unknown";
  if (RECEIVED.has(code)) {
    const collected = carrierTime(row.RecipientDateTime);
    if (!(collected > created && collected <= now) || (row.Status != null && !deliveryLabel.test(row.Status))) {
      return "unknown";
    }
    return "delivered";
  }
  if (filled(row.RecipientDateTime) || deliveryLabel.test(row.Status)) return "unknown";
  if (code === "1") return "created";
  return ACCEPTED.has(code) ? "accepted" : "unknown";
};

const assess = (order, row, now, previous, key = recipientKey(order)) => {
  const mismatch = previous?.stage === "mismatch";
  if (!row) return mismatch ? previous : { stage: "retry" };
  const stage = stageOf(order, row, now);
  if (BLOCKED.has(stage)) return { stage };
  const direct = ["created", "accepted", "delivered"].includes(stage);
  const checks = recipientChecks(order, row);
  const conflicts = mismatch ? { ...(previous.conflicts ?? { phone: previous.recipientKey }) } : {};
  for (const [field, result] of Object.entries(checks)) {
    if (result === "mismatch") conflicts[field] = key;
    // Only new, direct evidence for the disputed field can clear a conflict after a recipient edit.
    const compatible = result === "matched" || (result === "variant" && checks.phone === "matched");
    if (direct && compatible && conflicts[field] !== key) delete conflicts[field];
  }
  if (Object.keys(conflicts).length) return { stage: "mismatch", identity: "mismatch", conflicts };
  if (!direct) return { stage };
  const variant = Object.values(checks).includes("variant");
  if (variant && checks.phone !== "matched") return { stage: "unknown" };
  return { stage, identity: variant ? "missing" : checks.phone };
};

const observe = (shipment, order, rows, key, checkedAt) => {
  const previous = shipment.carrier;
  const permanent = BLOCKED.has(previous?.stage) && previous.stage !== "mismatch";
  const result = permanent ? previous : assess(order, rows?.get(shipment.ttn), checkedAt, previous, key);
  const confirmedFor = !BLOCKED.has(result.stage) && shipment.confirmedFor === key ? key : null;
  return {
    ...shipment,
    confirmedFor,
    carrier: { ...result, identity: result.identity ?? null, recipientKey: key, checkedAt },
  };
};

module.exports = { assess, observe, BLOCKED };
