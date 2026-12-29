"use strict";

const { destinationChecks, words } = require("./destination");
const { phoneOf } = require("./nova");
const { recipientKey } = require("./store");
const {
  spellingVariant, deliveryLabel, acceptanceLabel, isTransitCity, matchTransitLabel,
  returnLabel, refusalLabel, redirectLabel, problemLabel,
} = require("./uk");

const ACCEPTED = new Set(["4", "41", "5", "6", "7", "8", "101"]);
const RECEIVED = new Set(["9", "10", "11"]);
const MAX_DAY = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const TERMINAL = new Set(["old", "return", "refused", "deleted"]);
const BLOCKED = new Set(["mismatch", ...TERMINAL, "redirected"]);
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
  return {
    phone: comparePhone(phone, row.PhoneRecipient),
    name: compareName(name, row.RecipientFullName),
    nameEW: compareName(name, row.RecipientFullNameEW),
  };
};

const corroboratesAcceptance = (branch, code, label) => {
  if (acceptanceLabel.test(label)) return true;
  const match = matchTransitLabel(code, label);
  if (!match) return false;
  const [, place, number, day, month] = match;
  if (place && !isTransitCity(place)) return false;
  if (!number) return true;
  return Number(day) > 0 && Number(day) <= MAX_DAY[Number(month)] && (!branch || number === branch);
};

const statusOf = (row) => {
  const code = typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode) ? String(row.StatusCode) : "";
  const label = typeof row.Status === "string" ? row.Status.trim().replace(/\s+/g, " ") : "";
  return { code, label, redirect: code === "104" || redirectLabel.test(label) };
};

const stageOf = (order, row, now, branch, { code, label, redirect }) => {
  if (code === "102" || code === "103" || refusalLabel.test(label)) return "refused";
  if (code === "2") return "deleted";
  if (code === "105" || returned(row) || returnLabel.test(label)) return "return";
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  if (created < Math.floor(placed / 1000) * 1000) return "old";
  if (code === "106" || indirect(row) || (!redirect && problemLabel.test(label))) return "linked";
  if (!Number.isFinite(placed) || !Number.isFinite(created) || created > now ||
    row.OwnerDocumentType !== "" || row.LastCreatedOnTheBasisDocumentType !== "" ||
    (row.Status != null && typeof row.Status !== "string")) return "unknown";
  if (redirect) return "redirected";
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
  return ACCEPTED.has(code) && (row.Status == null || corroboratesAcceptance(branch, code, label))
    ? "accepted" : "unknown";
};

const evaluate = (order, row, now, previous, key, review) => {
  const scoped = ["pending", "approved"].includes(review?.phase) && review.destination?.city && review.disputed?.length
    ? review : null;
  const notice = (phase, disputed = []) =>
    review?.phase === phase && review.disputed?.join() === disputed.join() ? review :
      { phase, recipientKey: key, disputed, destination: null, summary: null };
  const conflicts = { ...(previous?.conflicts ?? (previous?.stage === "mismatch" ? { phone: previous.recipientKey } : {})) };
  // A trustee phone is never recipient evidence, even in previously stored conflicts.
  delete conflicts.trustee;
  for (const field of scoped?.disputed ?? []) conflicts[field] = key;
  const masked = new Set(previous?.masked);
  const result = (carrier, next = null) => ({
    carrier: masked.size ? { ...carrier, masked: [...masked] } : carrier,
    review: next,
  });
  const address = destinationChecks(order, row ?? {}, scoped);
  const { original, destination } = address;
  const status = statusOf(row ?? {});
  const branch = destination.branch ?? scoped?.destination.branch ?? original.branch;
  const stage = TERMINAL.has(previous?.stage) ? previous.stage : row ? stageOf(order, row, now, branch, status) : "retry";
  if (TERMINAL.has(stage)) return result({ stage }, ["old", "deleted"].includes(stage) ? notice(stage) : null);

  const direct = ["created", "accepted", "delivered"].includes(stage);
  const person = recipientChecks(order, row ?? {});
  const checks = { ...person, ...address.checks };
  for (const [field, check] of Object.entries(checks)) {
    if (check === "mismatch") conflicts[field] = key;
    if (check === "masked") masked.add(field);
    if (direct && check === "matched") masked.delete(field);
    // Only new, direct evidence for the disputed field can clear a conflict after a recipient edit.
    const compatible = check === "matched" || (check === "variant" && person.phone === "matched");
    if (direct && compatible && conflicts[field] !== key) delete conflicts[field];
  }
  const disputed = Object.keys(conflicts);
  const identity = Object.keys(person).filter((field) => Object.hasOwn(conflicts, field));
  const redirected = status.redirect || (!scoped && previous?.stage === "redirected");
  const mismatch = (next) =>
    result({ stage: redirected ? "redirected" : "mismatch", identity: "mismatch", conflicts }, next);
  if (identity.length) return mismatch(notice("identity", identity));

  const variant = Object.values(checks).includes("variant");
  const unknownName = Object.values(person).includes("unknown");
  const uncertain = unknownName || (variant && person.phone !== "matched");
  const changed = Object.values(address.checks).includes("mismatch");
  const complete = address.complete && !uncertain && disputed.every((field) => destination[field]);
  let next = !changed && !unknownName ? scoped : null;
  if (changed && complete && (direct || stage === "redirected")) {
    const verifyRecipient = person.phone !== "matched" || variant || masked.size > 0 ||
      (person.name === "missing" && person.nameEW === "missing");
    next = {
      phase: "pending", recipientKey: key, destination, disputed,
      summary: { order: original, carrier: destination, verifyRecipient },
    };
  }
  if (redirected) {
    const blocked = disputed.length ? { stage: "redirected", conflicts } : { stage: "redirected" };
    return result(blocked, next ?? notice("redirected"));
  }
  const approved = next?.phase === "approved";
  const missingPoint = approved && Object.entries(next.destination).some(([field, value]) => value && !destination[field]);
  if (approved && (!direct || !complete || missingPoint)) {
    // A retry cannot establish a new receipt or revoke an independently proven one.
    return result({ stage: direct ? "unknown" : stage, conflicts }, next);
  }
  if (disputed.length && !approved) return mismatch(next);
  if (!direct) return result({ stage });
  if (uncertain) return result({ stage: "unknown" });
  const evidence = { stage, identity: variant || masked.size ? "missing" : person.phone };
  if (approved) evidence.destinationApproved = true;
  return result(evidence, next);
};

const assess = (order, row, now, previous, key = recipientKey(order)) =>
  evaluate(order, row, now, previous, key, null).carrier;

const reviewObservation = (shipment, order, rows, key, checkedAt, review) => {
  const row = rows?.get(shipment.ttn);
  const { carrier, review: next } = evaluate(order, row?.Number === shipment.ttn ? row : null,
    checkedAt, shipment.carrier, key, review?.recipientKey === key ? review : null);
  const confirmedFor = !BLOCKED.has(carrier.stage) && shipment.confirmedFor === key ? key : null;
  return {
    shipment: {
      ...shipment, confirmedFor,
      carrier: { ...carrier, identity: carrier.identity ?? null, recipientKey: key, checkedAt },
    },
    review: next,
  };
};

const observe = (shipment, order, rows, key, checkedAt) =>
  reviewObservation(shipment, order, rows, key, checkedAt, null).shipment;

const verifiedRecipient = ({ carrier, confirmedFor }, key) => {
  if (carrier.destinationApproved && carrier.recipientKey !== key) return false;
  return carrier.identity === "matched" ||
    (carrier.identity === "missing" && (confirmedFor === key || carrier.destinationApproved === true));
};

const provenReceipt = (shipment, key) =>
  shipment.carrier.stage === "delivered" && verifiedRecipient(shipment, key);

module.exports = { assess, observe, reviewObservation, BLOCKED, verifiedRecipient, provenReceipt };
