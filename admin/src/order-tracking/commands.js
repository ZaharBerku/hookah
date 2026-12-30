"use strict";

const { ttnLabel, ttnAttemptLabel } = require("./uk");

const operation = /^(?:replace|remove|resume|verify|total|confirm)(?:\s+|$)/;
const proposalCode = /(?<![\p{L}\p{N}])(?=\d*[a-f])[a-f0-9]{12}(?![\p{L}\p{N}])/iu;
const brokenWaybill = /(?:\p{N}{4}[\s./\p{Pd}−]+){2}\p{N}{4}|\p{N}(?:\p{L}?\p{N}){12}/u;
const numericGroup = /\p{N}+(?:(?:\s+|[\p{Pd}−])\p{N}+)*/gu;
const datedTime = /^(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4}) \d{1,2}$/;
const containsTrackingData = (text, operand = false) => {
  if (proposalCode.test(text)) return true;
  const box = text.indexOf("📦");
  if (box !== -1) {
    const input = text.slice(box + "📦".length).replace(/^[\uFE0E\uFE0F]?\s*/, "");
    if (operation.test(input) || brokenWaybill.test(text)) return true;
  }
  for (const match of text.matchAll(numericGroup)) {
    const [group] = match;
    const digits = group.replace(/[^\p{N}]/gu, "");
    if (digits.length >= 13) return true;
    if (digits.length === 12) {
      const phone = digits.startsWith("380") && (box === -1 || text[match.index - 1] === "+");
      if (operand || !phone) return true;
    } else if (box !== -1 && digits.length >= 10 && !/^0\d{9}$/.test(digits) && !datedTime.test(group)) return true;
  }
  return false;
};

const parcel = /^(replace\s+)?(?:([1-9]\d?)\/([1-9]\d?)\s+)?([^:\r\n]+)(?::(.*))?$/;
const remove = /^remove\s+([1-9]\d?)$/;
const verify = /^verify\s+([1-9]\d?)\s+([1-9]\d{13})$/;
const total = /^total\s+([1-9]\d?)$/;
const confirm = /^confirm\s+([a-f0-9]{12})$/;

const parsePositions = (list) => {
  const positions = new Set();
  const items = list.trim().replace(/\s*[-–—−]\s*/g, "-");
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
  if (/[\r\n\u2028\u2029]/.test(text)) return null;
  if (text === "resume") return { type: "tracking", kind: "resume" };
  const shipment = parcel.exec(text);
  if (shipment) {
    const [, replace, position, count, input, list] = shipment;
    const ttn = input.replace(ttnLabel, "").replace(/\p{Zs}/gu, "");
    const slot = Number(position ?? 1);
    const total = Number(count ?? 1);
    if (/^[1-9]\d{13}$/.test(ttn) && slot <= total && (!replace || position)) {
      const command = { type: "tracking", kind: replace ? "replace" : "add", slot, total, ttn };
      if (list === undefined) return command;
      if (/[\p{L}\p{Extended_Pictographic}]/u.test(list)) return null;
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
  const operands = text.replace(operation, "").replace(ttnAttemptLabel, "");
  const numeric = /\p{N}/u.test(operands) && /^[\p{N}\s.,?!:/+№#–—−-]+$/u.test(operands);
  if (!numeric && !(operation.test(text) && !operands) && !/^confirm\s+[a-fA-F0-9]+$/.test(text)) return null;
  return { type: "tracking", kind: "invalid" };
};

module.exports = { containsTrackingData, parseTracking };
