"use strict";

const { ttnLabel, ttnAttemptLabel, ttnWord } = require("./uk");

const shortcuts = { "🔁": "replace", "➖": "remove", "🔢": "total", "🔍": "verify", "▶": "resume" };
const attachedNumber = /^([🔁➖🔢🔍👍][\uFE0E\uFE0F]?)(?=\d)/u;
const shortcut = /^(\p{Extended_Pictographic})[\uFE0E\uFE0F]?(?=\s|$)/u;
const shortcutOperand = /📦[\s\p{M}\p{Cf}\p{Emoji_Modifier}]*[🔁➖🔢🔍▶👍][\uFE0E\uFE0F]?([^\p{L}📦]*)(\p{L}?)/gu;
const shortNoteNumber = /^\P{N}*(?:\d{1,3}(?:[.,]\d{1,2})?|\d{1,2}:\d{2})\P{N}*$/u;
const operation = /^(?:replace|remove|resume|verify|total|confirm)(?:\s+|$)/;
const proposalCode = /(?:confirm|(?<![\p{L}\p{N}])(?=\d{0,11}[a-f]))[a-f0-9]{12}(?![\p{L}\p{N}])/iu;
const numericProposalCode = /(?<![\p{L}\p{N}])confirm\s*\d(?:[+:]*\d){11}(?![\p{L}\p{N}])/iu;
const hasLongNumber = (text) => /\p{N}{12}/u.test(text.replace(/[\s\p{Pd}−\p{Cf}_]/gu, ""));
const compactNumber = /\p{N}(?:[+:]*\p{N}){11,}/gu;
const compactWaybill = /(?<!\d)[1-9](?:[+:]*\d){13}(?!\d)/;
const groupedWaybill = /(?<![+\d])[1-9]\d{3}(?: ?\d){10}(?!\d)/;
const waybillGap = String.raw`[\s\p{P}\p{Sm}\p{Cf}№]*`;
const shortSlot = String.raw`\d{1,2}(?:\s*/\s*\d{1,2})?(?!\d)`;
const labelledWaybill = new RegExp(
  String.raw`(?:📦[\uFE0E\uFE0F]?|${ttnWord.source})${waybillGap}(?:${shortSlot}${waybillGap})?` +
  String.raw`[1-9](?:${waybillGap}\d){13}(?!\d)`, "iu");
const phone = /(?<![\p{L}\p{N}]|\d-)(?:\+?38[ -]?)?(?:\(0\d\d\)|0[ -]?(?:\(\d\d\)|\d\d))[ -]?\d{3}[ -]?\d\d[ -]?\d\d(?!-?\d)/gu;
const day = /(?:0[1-9]|[12]\d|3[01])/;
const month = /(?:0[1-9]|1[0-2])/;
const date = new RegExp("(?<!\\d[./-]?)(?:20\\d{2}-" + month.source + "-" + day.source +
  "|" + day.source + "[./-]" + month.source + "[./-]20\\d{2})(?![./-]?\\d)", "g");
const time = /(?<!\p{N})(?:[01]?\d|2[0-3]):[0-5]\d(?!\p{N})/gu;

const containsTrackingData = (text, operand = false) => {
  if (proposalCode.test(text) || numericProposalCode.test(text) || labelledWaybill.test(text)) return true;
  for (const [, prefix, letter] of text.matchAll(shortcutOperand)) {
    if (letter && shortNoteNumber.test(prefix)) continue;
    if (/\p{N}/u.test(prefix)) return true;
  }
  const box = text.indexOf("📦");
  const strict = operand || box !== -1 || ttnWord.test(text);
  if (text.match(compactNumber)?.some((number) =>
    /[+:]/.test(number) && (strict || compactWaybill.test(number)))) return true;
  const note = operand ? text
    : text.replace(/\p{Zs}/gu, " ").replace(/[\p{Pd}−]/gu, "-").replace(date, "|").replace(time, "|");
  const separateFields = (value) => strict ? value : value.replace(/\p{P}\s|\s\p{P}/gu, "|");
  // A fourteen-digit waybill can end in a complete local phone number.
  const groups = separateFields(note).replace(/(?<=\d)\+(?=\d)|[\s\p{P}\p{Cf}−]+/gu, " ");
  if (groupedWaybill.test(groups) || groupedWaybill.test(groups.replaceAll(" ", ""))) return true;
  if (proposalCode.test(note.replace(/[\p{Cf}_./-]/gu, ""))) return true;
  if (operand) return hasLongNumber(text);

  const rest = note.replace(phone, (value) => box !== -1 && value.startsWith("38") ? value : "|");
  if (box !== -1) {
    const input = text.slice(box + "📦".length).replace(/^[\uFE0E\uFE0F]?\s*/, "");
    return operation.test(input) || (rest.match(/\p{N}/gu)?.length ?? 0) >= 10 ||
      /[a-f0-9]{12}/i.test(rest.replace(/[^\p{L}\p{N}]/gu, ""));
  }
  return hasLongNumber(separateFields(rest));
};

const parcel = /^(replace\s+)?(?:([1-9]\d?)\/([1-9]\d?)\s+)?([^:\r\n]+)(?::(.*))?$/;
const remove = /^remove\s+([1-9]\d?)$/;
const verify = /^verify\s+([1-9]\d?)\s+([1-9]\d{13})$/;
const total = /^total\s+([1-9]\d?)$/;
const confirm = /^confirm\s+([a-f0-9]{12})$/;
const decimalConfirm = /^👍[\uFE0E\uFE0F]?\s+(\d+)$/u;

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
  const text = rest.trim().replace(attachedNumber, "$1 ")
    .replace(shortcut, (match, symbol) => shortcuts[symbol] ?? match);
  if (/[\r\n\u2028\u2029]/.test(text)) return null;
  if (text === "resume") return { type: "tracking", kind: "resume" };
  const code = decimalConfirm.exec(text)?.[1];
  if (code) {
    const value = Number(code);
    if (code.length !== 15 || value >= 2 ** 48) return { type: "tracking", kind: "invalid" };
    return { type: "tracking", kind: "confirm", token: value.toString(16).padStart(12, "0") };
  }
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
