"use strict";

const { phoneOf } = require("./nova");
const { cityPrefix, deliveryLabel, problemLabel } = require("./uk");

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
const indirect = (row) => [
  row.OwnerDocumentType, row.OwnerDocumentNumber, row.CreatedOnTheBasis,
  row.LastCreatedOnTheBasisDocumentType, row.LastCreatedOnTheBasisNumber, row.LastCreatedOnTheBasisDateTime,
  row.Redelivery, row.RedeliveryNum, row.LightReturnNumber, row.IsLightReturn,
  Array.isArray(row.PartialReturnGoods) ? row.PartialReturnGoods.length : row.PartialReturnGoods,
  row.ReturnNumber, row.IsReturn, row.UndeliveryReasons, row.UndeliveryReasonsSubtypeDescription,
].some(filled);

const words = (value) => String(value ?? "").toLowerCase().replace(/[’'ʼ]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const city = (value) => words(String(value).split(/[,(]/)[0].trim().replace(cityPrefix, "")).join(" ");
const branch = (value) => /(?:№\s*|^)(\d+)/u.exec(value)?.[1];

const recipientIdentity = (order, row) => {
  for (const value of [row.RecipientFullName, row.RecipientFullNameEW]) {
    if (!value) continue;
    const name = words(value);
    const expected = [...words(order.name), ...words(order.lastName)];
    if (!name.length || expected.some((word) => !name.includes(word))) return "mismatch";
  }
  if (row.CityRecipient && order.address && city(order.address) !== city(row.CityRecipient)) return "mismatch";
  const number = branch(order.department);
  if (number && [row.WarehouseRecipientNumber, branch(row.WarehouseRecipient)]
    .some((value) => filled(value) && number !== String(value))) return "mismatch";

  const phone = phoneOf(order.phoneNumber);
  if (filled(row.TrusteeRecipientPhone) && (!phone || phoneOf(row.TrusteeRecipientPhone) !== phone)) return "mismatch";
  const returned = row.PhoneRecipient;
  if (returned == null || returned === "") return "missing";
  if (typeof returned === "string" && returned.includes("*")) {
    const mask = returned.replace(/[\s()+-]/g, "").replace(/^0/, "380");
    if (phone && /^[\d*]{12}$/.test(mask) &&
      [...mask].every((char, index) => char === "*" || char === phone[index])) return "missing";
    return "mismatch";
  }
  return phone && phoneOf(returned) === phone ? "matched" : "mismatch";
};

const assess = (order, row, now) => {
  if (!row) return { stage: "retry" };
  const code = typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode) ? String(row.StatusCode) : "";
  if (code === "102" || code === "103") return { stage: "refused" };
  if (code === "2") return { stage: "deleted" };
  if (code === "104") return { stage: "redirected" };
  if (code === "105" || code === "106" || indirect(row) || problemLabel.test(row.Status)) return { stage: "return" };
  const identity = recipientIdentity(order, row);
  if (identity === "mismatch") return { stage: "mismatch", identity };
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  if (created < Math.floor(placed / 1000) * 1000) return { stage: "old" };
  if (!Number.isFinite(placed) || !Number.isFinite(created) || created > now ||
    row.OwnerDocumentType !== "" || row.LastCreatedOnTheBasisDocumentType !== "" ||
    (row.Status != null && typeof row.Status !== "string")) return { stage: "unknown" };
  if (RECEIVED.has(code)) {
    const collected = carrierTime(row.RecipientDateTime);
    if (!(collected > created && collected <= now) || (row.Status != null && !deliveryLabel.test(row.Status))) {
      return { stage: "unknown" };
    }
    return { stage: "delivered", identity };
  }
  if (filled(row.RecipientDateTime) || deliveryLabel.test(row.Status)) return { stage: "unknown" };
  if (code === "1") return { stage: "created", identity };
  if (ACCEPTED.has(code)) return { stage: "accepted", identity };
  return { stage: "unknown" };
};

const observe = (shipment, order, rows, recipientKey, checkedAt) => {
  const previous = shipment.carrier;
  const result = BLOCKED.has(previous?.stage) ? previous : assess(order, rows?.get(shipment.ttn), checkedAt);
  const confirmedFor = !BLOCKED.has(result.stage) && shipment.confirmedFor === recipientKey ? recipientKey : null;
  return {
    ...shipment,
    confirmedFor,
    carrier: { stage: result.stage, identity: result.identity ?? null, recipientKey, checkedAt },
  };
};

module.exports = { assess, observe, BLOCKED };
