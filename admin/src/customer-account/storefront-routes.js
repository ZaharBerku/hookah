"use strict";

const { isIP } = require("node:net");
const { isApiToken } = require("../net/request-gate");
const { AccountError, CUSTOMER, enabled, withCustomerAccess } = require("./types");
const { isDigest } = require("./sessions");
const { runAuth } = require("./auth");

const fields = {
  register: ["email", "password"],
  confirm: ["requestId", "code"],
  resend: ["requestId"],
  login: ["email", "password"],
  forgot: ["email"],
  reset: ["requestId", "code", "password"],
  changeEmail: ["email", "password"],
  confirmEmailChange: ["requestId", "code"],
  logout: [],
  logoutAll: [],
  close: ["password", "consent"],
};
const digests = ["sessionDigest", "registrationDigest", "newSessionDigest"];
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value, names) => record(value) && Object.keys(value).every((key) => names.includes(key));

function validateAction(action, body) {
  if (!Object.hasOwn(fields, action)) throw new AccountError(404, "UNAVAILABLE");
  if (!only(body, ["ip", "locale", "input", ...digests]) || !isIP(body.ip) || !["uk", "ru"].includes(body.locale) ||
    digests.some((key) => body[key] !== undefined && !isDigest(body[key])) || !only(body.input, fields[action]) ||
    !fields[action].every((key) => key === "consent" || typeof body.input[key] === "string")) {
    throw new AccountError(400, "INVALID_INPUT");
  }
  const { requestId, code } = body.input;
  if ((requestId !== undefined && !isDigest(requestId)) || (code !== undefined && !/^\d{8}$/.test(code))) {
    throw new AccountError(400, "INVALID_CODE");
  }
}

async function closeCustomer({ strapi, customerId }) {
  await strapi.db.query(CUSTOMER).delete({ where: { customerId } });
}

async function authenticate(strapi, ctx) {
  ctx.set("Cache-Control", "private, no-store");
  const { action } = ctx.params;
  try {
    if (!isApiToken(ctx.state.auth) || ctx.state.auth.credentials?.type !== "custom") throw new AccountError(403, "FORBIDDEN");
    if (action !== "logout" && action !== "logoutAll" && !enabled(strapi)) throw new AccountError(404, "UNAVAILABLE");
    validateAction(action, ctx.request.body);
    ctx.body = await withCustomerAccess(() => runAuth(strapi, action, ctx.request.body, closeCustomer));
  } catch (error) {
    const known = error instanceof AccountError;
    if (!known) strapi.log.error("Customer account operation failed");
    ctx.status = known ? error.status : 503;
    ctx.body = { error: known ? error.message : "UNAVAILABLE" };
  }
}

module.exports = { authenticate };
