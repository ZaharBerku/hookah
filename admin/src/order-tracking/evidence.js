"use strict";

const { destinationChecks, retiredPoint, words } = require("./destination");
const { hash } = require("node:crypto");
const { deliveryRecipient } = require("../order-portal/recipient");
const { phoneOf } = require("./nova");
const { recipientKey } = require("./store");
const { spellingVariant, statusLabel, redirectLabel, differentDeliveryBranch, statusConflict } = require("./uk");

const ACCEPTED = new Set(["4", "41", "5", "6", "7", "8", "101"]);
const RECEIVED = new Set(["9", "10", "11"]);
const TERMINAL = new Set(["old", "return", "refused", "deleted"]);
const BLOCKED = new Set(["mismatch", ...TERMINAL, "redirected"]);
const REDIRECT_FIELDS = new Set([
  "LastCreatedOnTheBasisDocumentType", "LastCreatedOnTheBasisDateTime", "LastCreatedOnTheBasisPayerType",
]);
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
const indirect = (row, redirectLink) => [
  row.LightReturnNumber, row.ReturnNumber, row.IsLightReturn, row.IsReturn,
  Array.isArray(row.PartialReturnGoods) ? row.PartialReturnGoods.length : row.PartialReturnGoods,
].some(filled) || Object.entries(row).some(([field, value]) => {
  if (redirectLink && REDIRECT_FIELDS.has(field) && typeof value !== "object") return false;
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

const statusOf = (row) => {
  const code = typeof row.StatusCode === "string" || Number.isInteger(row.StatusCode) ? String(row.StatusCode) : "";
  const label = statusLabel(row.Status);
  return { code, label, redirect: code === "104" || (code !== "106" && redirectLabel.test(label)) };
};

const stageOf = (order, row, now, branch, { code, label, redirect }) => {
  if (code === "102" || code === "103") return "refused";
  if (code === "2") return "deleted";
  if (code === "105" || returned(row)) return "return";
  const created = carrierTime(row.DateCreated);
  const placed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  if (created < Math.floor(placed / 1000) * 1000) return "old";
  const redirectLink = redirect && row.LastCreatedOnTheBasisDocumentType === "Redirecting";
  if (code === "106" || indirect(row, redirectLink)) return "linked";
  if (!Number.isFinite(placed) || !Number.isFinite(created) || created > now ||
    row.OwnerDocumentType !== "" || (!redirectLink && row.LastCreatedOnTheBasisDocumentType !== "") ||
    (row.Status != null && typeof row.Status !== "string")) return "unknown";
  if (redirect) return "redirected";
  const receipt = RECEIVED.has(code);
  if (receipt) {
    const collected = carrierTime(row.RecipientDateTime);
    if (!(collected > created && collected <= now)) return "unknown";
  } else {
    if (filled(row.RecipientDateTime)) return "unknown";
    if (code === "1") return "created";
    if (!ACCEPTED.has(code) || (code === "6" && differentDeliveryBranch(label, branch))) return "unknown";
  }
  if (statusConflict(label, receipt)) return "linked";
  return receipt ? "delivered" : "accepted";
};

const question = (address, key, previousPoint, verifyRecipient) => {
  const { original, destination, disputed, changed } = address;
  const summary = { order: original, carrier: destination, verifyRecipient };
  if (previousPoint && changed) summary.previous = previousPoint;
  return { phase: "pending", recipientKey: key, destination, disputed, summary };
};

const evaluate = (order, row, now, previous, key, review) => {
  const scoped = ["pending", "approved"].includes(review?.phase) && Array.isArray(review.disputed) && review.disputed.length &&
    review.disputed.every((field) => review.destination?.[field]) ? review : null;
  const previousPoint = scoped ? { phase: scoped.phase, destination: scoped.destination } :
    previous?.recipientKey === key ? previous.previousPoint : null;
  const notice = (phase, disputed = []) =>
    review?.phase === phase && review.disputed?.join() === disputed.join() ? review :
      { phase, recipientKey: key, disputed, destination: null, summary: null };
  const conflicts = { ...(previous?.conflicts ?? (previous?.stage === "mismatch" ? { phone: previous.recipientKey } : {})) };
  // A trustee phone is never recipient evidence, even in previously stored conflicts.
  delete conflicts.trustee;
  for (const field of scoped?.disputed ?? []) conflicts[field] = key;
  const masked = new Set(previous?.masked);
  const address = destinationChecks(order, row ?? {}, previousPoint?.destination);
  const status = statusOf(row ?? {});
  const stage = TERMINAL.has(previous?.stage) ? previous.stage : row ? stageOf(order, row, now, address.branch, status) : "retry";
  // A poll can change the stage while the redirect still needs consent and direct proof.
  const redirectOpen = status.redirect || previous?.stage === "redirected" || previous?.redirectOpen === true;
  const result = (carrier, next = null) => {
    if (redirectOpen && !carrier.destinationApproved && !TERMINAL.has(stage)) carrier.redirectOpen = true;
    if (masked.size) carrier.masked = [...masked];
    return { carrier, review: next };
  };
  if (TERMINAL.has(stage)) return result({ stage }, ["old", "deleted"].includes(stage) ? notice(stage) : null);

  const direct = SETTLED.has(stage);
  const person = recipientChecks(deliveryRecipient(order), row ?? {});
  const checks = { ...person, ...address.checks };
  for (const [field, check] of Object.entries(checks)) {
    if (check === "mismatch") conflicts[field] = key;
    if (check === "masked") masked.add(field);
    if (direct && check === "matched") masked.delete(field);
    // Only new, direct evidence for the disputed field can clear a conflict after a recipient edit.
    const compatible = check === "matched" || (check === "variant" && person.phone === "matched");
    if (direct && compatible && conflicts[field] !== key) delete conflicts[field];
  }
  const unresolved = Object.keys(conflicts);
  const identity = Object.keys(person).filter((field) => Object.hasOwn(conflicts, field));
  const redirected = status.redirect || (!scoped && redirectOpen);
  const blocked = (next) => {
    const carrier = { stage: redirected ? "redirected" : "mismatch" };
    if (unresolved.length) carrier.conflicts = conflicts;
    if (!redirected || identity.length) carrier.identity = "mismatch";
    if (!next && previousPoint) carrier.previousPoint = scoped ? retiredPoint(scoped) : previousPoint;
    if (next) return result(carrier, next);
    if (redirected) return result(carrier, notice("redirected"));
    const partial = direct && address.confirmedChange && !address.canAsk;
    return result(carrier, partial || review?.phase === "mismatch" ? notice("mismatch") : null);
  };
  if (identity.length) return blocked(notice("identity", identity));

  const variant = Object.values(checks).includes("variant");
  const unknownName = Object.values(person).includes("unknown");
  const incompleteLegacy = !previousPoint && unresolved.some((field) => !address.destination[field]) &&
    address.disputed.every((field) => previous?.conflicts?.[field]);
  let next = address.changed ? null : scoped;
  if (!next && address.canAsk && !incompleteLegacy && (direct || stage === "redirected")) {
    const verifyRecipient = person.phone !== "matched" || variant || unknownName || masked.size > 0 ||
      (person.name === "missing" && person.nameEW === "missing");
    next = question(address, key, previousPoint, verifyRecipient);
  }
  const approved = next?.phase === "approved";
  if (redirected || (unresolved.length && !approved)) return blocked(next);
  if (approved && (!direct || !address.exact || unknownName)) {
    // A retry cannot establish a new receipt or revoke an independently proven one.
    return result({ stage: direct ? "unknown" : stage, conflicts }, next);
  }
  if (!direct) return result({ stage });
  if (!approved && (unknownName || (variant && person.phone !== "matched"))) return result({ stage: "unknown" });
  const evidence = { stage, identity: variant || masked.size ? "missing" : person.phone };
  if (approved) evidence.destinationApproved = true;
  return result(evidence, next);
};

const assess = (order, row, now, previous, key = recipientKey(order)) =>
  evaluate(order, row, now, previous, key, null).carrier;

const verifiedRecipient = ({ carrier, confirmedFor }, key) => {
  if (carrier.destinationApproved && carrier.recipientKey !== key) return false;
  return carrier.identity === "matched" ||
    (carrier.identity === "missing" && (confirmedFor === key || carrier.destinationApproved === true));
};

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

const reviewObservation = (shipment, order, rows, key, checkedAt, review) => {
  const row = rows?.get(shipment.ttn);
  const { carrier: result, review: next } = evaluate(order, row?.Number === shipment.ttn ? row : null,
    checkedAt, shipment.carrier, key, review?.recipientKey === key ? review : null);
  const confirmedFor = !BLOCKED.has(result.stage) && shipment.confirmedFor === key ? key : null;
  if (TERMINAL.has(shipment.carrier?.stage) || (!row && BLOCKED.has(result.stage) && shipment.carrier?.stage === result.stage)) {
    return { shipment: { ...shipment, confirmedFor }, review: next };
  }
  const carrier = { ...result, identity: result.identity ?? null, recipientKey: key, checkedAt };
  if (!TERMINAL.has(carrier.stage) && !inTransit(carrier)) {
    const earlier = movementAt(shipment, checkedAt);
    if (earlier != null) carrier.earlierMovement = { parcelKey: parcelKey(shipment, key), checkedAt: earlier };
  }
  if (result.stage === "retry") {
    const last = buyerObservation(shipment, key, checkedAt);
    if (SETTLED.has(last?.stage) && verifiedRecipient({ carrier: last, confirmedFor }, key)) {
      // Keep one dated display fact. Only the top-level observation can drive a transition.
      carrier.lastVerified = {
        parcelKey: parcelKey(shipment, key), stage: last.stage, identity: last.identity, checkedAt: last.checkedAt,
        ...(last.destinationApproved && { destinationApproved: true, recipientKey: key }),
      };
    }
  }
  return { shipment: { ...shipment, confirmedFor, carrier }, review: next };
};

const observe = (shipment, order, rows, key, checkedAt) =>
  reviewObservation(shipment, order, rows, key, checkedAt, null).shipment;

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

module.exports = { assess, observe, reviewObservation, BLOCKED, SETTLED, buyerObservation, verifiedRecipient, provenReceipt, uncertainContents, uncertainMovement };
