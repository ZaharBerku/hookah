"use strict";

const MAX_NAME = 50;
const MAX_TEXT = 1000;
const MAX_OD_ID = 2 ** 31 - 1;
const UA_PHONE = /^380[1-9]\d{8}$/;
const NAME_CONTROL = /[\u0000-\u001f\u007f]/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const normalizePhone = (input) => {
  if (typeof input !== "string") return null;
  const digits = input.replace(/\D/g, "");
  const full =
    digits.length === 10 && digits.startsWith("0")
      ? `38${digits}`
      : digits.length === 11 && digits.startsWith("80")
        ? `3${digits}`
        : digits;
  return UA_PHONE.test(full) ? full : null;
};

const parseName = (value) => {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= MAX_NAME && !NAME_CONTROL.test(name) ? name : null;
};

const parseText = (value) => {
  if (value === undefined || value === null) return { ok: true, text: null };
  if (typeof value !== "string") return { ok: false };
  const text = value.trim();
  if (text.length > MAX_TEXT || TEXT_CONTROL.test(text)) return { ok: false };
  return { ok: true, text: text === "" ? null : text };
};

const parseReviewInput = (body) => {
  const input = body && typeof body === "object" ? body : {};
  const fields = [];
  const { odId, rating } = input;
  if (!Number.isInteger(odId) || odId < 1 || odId > MAX_OD_ID) fields.push("odId");
  const firstName = parseName(input.firstName);
  if (firstName === null) fields.push("firstName");
  const lastName = parseName(input.lastName);
  if (lastName === null) fields.push("lastName");
  const phone = normalizePhone(input.phone);
  if (phone === null) fields.push("phone");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fields.push("rating");
  const text = parseText(input.text);
  if (!text.ok) fields.push("text");
  if (fields.length > 0) return { ok: false, fields };
  return { ok: true, value: { odId, firstName, lastName, phone, rating, text: text.text } };
};

module.exports = { normalizePhone, parseReviewInput };
