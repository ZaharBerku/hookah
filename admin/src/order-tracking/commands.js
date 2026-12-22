"use strict";

const { ttnLabel, resumeLayout } = require("./uk");

const trackingStart = /^[^\p{L}\p{N}]*(?:\p{N}|replace|remove|resume|verify|total|confirm)/iu;
const slotArgument = /^[^\p{L}\p{N}]*\p{L}+[^\p{L}\p{N}]*\p{N}+(?:\/\p{N}+)?[^\p{L}\p{N}]*$/u;
const latinSlotStart = /^[^\p{L}\p{N}]*[a-z]+[^\p{L}\p{N}]*\p{N}/iu;
const tokenArgument = /(?:^|[^\p{L}\p{N}])[a-f0-9]{12}(?![\p{L}\p{N}])/iu;
const parcel = /^(replace\s+)?(?:([1-9]\d?)\/([1-9]\d?)\s+)?([^:\r\n]+)(?::(.*))?$/;
const remove = /^remove\s+([1-9]\d?)$/;
const verify = /^verify\s+([1-9]\d?)\s+([1-9]\d{13})$/;
const total = /^total\s+([1-9]\d?)$/;
const confirm = /^confirm\s+([a-f0-9]{12})$/;

const withinEdits = (word, target, left) => {
  if (!left) return word === target;
  if (Math.abs(word.length - target.length) > left) return false;
  if (!word || !target) return true;
  if (word[0] === target[0]) return withinEdits(word.slice(1), target.slice(1), left);
  return withinEdits(word.slice(1), target.slice(1), left - 1) ||
    withinEdits(word.slice(1), target, left - 1) || withinEdits(word, target.slice(1), left - 1);
};

const resemblesResume = (text) => {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!words) return false;
  return [words[0], words.join("")].some((word) => resumeLayout.test(word) || withinEdits(word, "resume", 2));
};

const parsePositions = (list) => {
  const positions = new Set();
  const items = list.trim().replace(/,$/, "").trimEnd().replace(/\s*[-–—−]\s*/g, "-");
  for (const item of items.split(/\s*,\s*|\s+/)) {
    const range = /^([1-9]\d?)(?:-([1-9]\d?))?$/.exec(item);
    if (!range) return null;
    const first = Number(range[1]);
    const last = Number(range[2] ?? range[1]);
    if (first > last) return null;
    for (let n = first; n <= last; n++) positions.add(n);
  }
  return [...positions].sort((a, b) => a - b);
};

const parseTracking = (rest) => {
  const text = rest.trim();
  if (text === "resume") return { type: "tracking", kind: "resume" };
  const looksLikeCommand = trackingStart.test(text) || resemblesResume(text) || tokenArgument.test(text) ||
    latinSlotStart.test(text) || (slotArgument.test(text) && !ttnLabel.test(text));
  const shipment = parcel.exec(text);
  if (!looksLikeCommand && (text.match(/\p{N}/gu)?.length ?? 0) < 10 &&
    !(ttnLabel.test(text) && shipment?.[5] && parsePositions(shipment[5]))) return null;
  if (shipment) {
    const [, replace, position, count, input, list] = shipment;
    const ttn = input.replace(ttnLabel, "").replace(/\p{Zs}/gu, "");
    const slot = Number(position ?? 1);
    const total = Number(count ?? 1);
    if (/^[1-9]\d{13}$/.test(ttn) && slot <= total && (!replace || position)) {
      const command = { type: "tracking", kind: replace ? "replace" : "add", slot, total, ttn };
      if (list === undefined) return command;
      const positions = parsePositions(list);
      if (positions) return { ...command, positions };
      return { type: "tracking", kind: "invalid", reason: "positions" };
    }
  }
  const removal = remove.exec(text);
  if (removal) return { type: "tracking", kind: "remove", slot: Number(removal[1]) };
  const identity = verify.exec(text);
  if (identity) return { type: "tracking", kind: "verify", slot: Number(identity[1]), ttn: identity[2] };
  const count = total.exec(text);
  if (count) return { type: "tracking", kind: "total", total: Number(count[1]) };
  const confirmation = confirm.exec(text);
  if (confirmation) return { type: "tracking", kind: "confirm", token: confirmation[1] };
  return { type: "tracking", kind: "invalid" };
};

module.exports = { parseTracking };
