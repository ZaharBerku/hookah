"use strict";

const { legacyNote } = require("./uk");

const parcel = /^(replace\s+)?(?:([1-9]\d?)\/([1-9]\d?)\s+)?([1-9]\d{13})$/;
const verify = /^verify\s+([1-9]\d?)\s+([1-9]\d{13})$/;
const total = /^total\s+([1-9]\d?)$/;
const confirm = /^confirm\s+([a-f0-9]{12})$/;

const parseTracking = (rest) => {
  const text = rest.trim();
  if (!text || legacyNote.test(text) || /^\p{Script=Cyrillic}[^\p{N}/]*$/u.test(text)) return null;
  const shipment = parcel.exec(text);
  if (shipment) {
    const [, replace, position, count, ttn] = shipment;
    const slot = Number(position ?? 1);
    const total = Number(count ?? 1);
    if (slot <= total && (!replace || position)) {
      return { type: "tracking", kind: replace ? "replace" : "add", slot, total, ttn };
    }
  }
  const identity = verify.exec(text);
  if (identity) return { type: "tracking", kind: "verify", slot: Number(identity[1]), ttn: identity[2] };
  const count = total.exec(text);
  if (count) return { type: "tracking", kind: "total", total: Number(count[1]) };
  const confirmation = confirm.exec(text);
  if (confirmation) return { type: "tracking", kind: "confirm", token: confirmation[1] };
  return { type: "tracking", kind: "invalid" };
};

module.exports = { parseTracking };
