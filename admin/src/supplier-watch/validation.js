"use strict";

const { errors } = require("@strapi/utils");

const UNIQUE_VIOLATION_CODES = new Set(["23505", "SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE", "ER_DUP_ENTRY"]);

const isUniqueViolation = (error, pattern) =>
  UNIQUE_VIOLATION_CODES.has(String(error?.code)) && pattern.test(`${error.constraint ?? ""} ${error.message ?? ""}`);

/** Throws the way Strapi's own validation does, so the Content Manager marks the field. */
const reject = (path, message, details = {}) => {
  throw new errors.ValidationError(message, { ...details, errors: [{ path: [path], message, name: "ValidationError" }] });
};

/** A trimmed note, null for an empty one, undefined when left out; `refuse` is called for a non-string. */
const cleanNote = (value, refuse) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") refuse("note must be a string or null");
  const note = value.trim();
  return note === "" ? null : note;
};

module.exports = { UNIQUE_VIOLATION_CODES, cleanNote, isUniqueViolation, reject };
