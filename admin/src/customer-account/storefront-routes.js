"use strict";

const { isIP } = require("node:net");
const { isApiToken } = require("../net/request-gate");
const { AccountError, AVATAR, CUSTOMER, accountCapabilities, withCustomerAccess } = require("./types");
const { isDigest, readSession, requireSession } = require("./sessions");
const { runAuth } = require("./auth");
const { quoteCart } = require("./quote");
const { limitIp, limitAddress, limitOrderReadIp, limitOrderReader } = require("./limits");
const { runTransaction } = require("../database/transaction");
const { attachGuestOrders, closeHistory, readHistory, requestHistoryReview } = require("./claims");
const { prepareAvatar, putAvatar, readAvatar, removeAvatar } = require("./avatar");
const { importDelivery } = require("./order-delivery");
const { removePriceRule } = require("./price-rules");
const { readProfile, updateProfile } = require("./profile");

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

function validateBody(body, names = [], proofs = digests) {
  if (!only(body, ["ip", "locale", "input", ...proofs]) || !isIP(body.ip) || !["uk", "ru"].includes(body.locale) ||
    proofs.some((key) => body[key] !== undefined && !isDigest(body[key])) || !only(body.input, names)) {
    throw new AccountError(400, "INVALID_INPUT");
  }
}

function validateAction(action, body) {
  if (!Object.hasOwn(fields, action)) throw new AccountError(404, "UNAVAILABLE");
  validateBody(body, fields[action]);
  if (!fields[action].every((key) => key === "consent" || typeof body.input[key] === "string")) {
    throw new AccountError(400, "INVALID_INPUT");
  }
  const { requestId, code } = body.input;
  if ((requestId !== undefined && !isDigest(requestId)) || (code !== undefined && !/^\d{8}$/.test(code))) {
    throw new AccountError(400, "INVALID_CODE");
  }
}

async function closeCustomer(actor) {
  const { strapi, customerId } = actor;
  await closeHistory(actor);
  await removePriceRule(actor);
  await strapi.db.query(AVATAR).deleteMany({ where: { customerId } });
  await strapi.db.query(CUSTOMER).delete({ where: { customerId } });
}

async function reader(strapi, { sessionDigest }) {
  const session = isDigest(sessionDigest) && await readSession(strapi, sessionDigest);
  if (!session) throw new AccountError(401, "SIGNED_OUT");
  return { strapi, ...session };
}

const change = (strapi, { sessionDigest, input, guestDigest }, action) => runTransaction(strapi, async (trx, onCommit) => {
  const { user, customerId, sessionVersion } = await requireSession(strapi, trx, sessionDigest);
  // The browser may have changed accounts since this form was filled in.
  if (input.sessionVersion !== sessionVersion) throw new AccountError(409, "SESSION_CHANGED");
  return action({ strapi, trx, onCommit, customerId, sessionVersion, userId: user.id, guestDigest });
});

const withSession = async (actor, profile) => ({ profile: await profile, sessionVersion: actor.sessionVersion });

const history = (action, fields = []) => ({
  fields: ["sessionVersion", ...fields, ...(action === readHistory ? [] : ["claimsVersion"])],
  proofs: ["sessionDigest", "guestDigest"],
  run: async (strapi, body) => {
    if (body.input.claimsVersion !== undefined && body.input.claimsVersion !== 1) throw new AccountError(400, "INVALID_INPUT");
    if (action !== readHistory) await limitIp(strapi, "history", body.ip);
    if (action === requestHistoryReview) {
      const actor = await reader(strapi, body);
      await limitAddress(strapi, "history", actor.customerId);
    }
    return change(strapi, body, (actor) => action(actor, ...fields.map((field) => body.input[field])));
  },
});

const operations = {
  readHistory: history(readHistory, ["eligibleOnly"]),
  requestHistory: history(requestHistoryReview),
  attachHistory: history(attachGuestOrders, ["refs", "phoneRevision"]),
  quoteCart: {
    fields: ["sessionVersion", "lines", "promocode", "delivery", "choice"],
    proofs: ["sessionDigest"],
    run: async (strapi, body) => {
      await limitOrderReadIp(strapi, body.ip);
      const actor = await reader(strapi, body);
      await limitOrderReader(strapi, "quote", actor.sessionVersion);
      return change(strapi, body, (current) => quoteCart(current, body.input));
    },
  },
  readProfile: {
    fields: [],
    run: async (strapi, body) => {
      const actor = await reader(strapi, body);
      return withSession(actor, readProfile(actor));
    },
  },
  updateProfile: {
    fields: ["sessionVersion", "expectedRevision", "patch", "fromOrder"],
    run: (strapi, body) => change(strapi, body, (actor) =>
      withSession(actor, body.input.fromOrder !== undefined
        ? importDelivery(actor, body.input)
        : updateProfile(actor, body.input.expectedRevision, body.input.patch))),
  },
  readAvatar: {
    fields: ["version"],
    run: async (strapi, body) => readAvatar(await reader(strapi, body), body.input.version),
  },
  putAvatar: {
    fields: ["sessionVersion", "expectedRevision", "image"],
    run: async (strapi, body) => {
      await reader(strapi, body);
      await limitIp(strapi, "avatar", body.ip);
      const image = await prepareAvatar(body.input.image);
      return change(strapi, body, (actor) => putAvatar(actor, body.input.expectedRevision, image));
    },
  },
  removeAvatar: {
    fields: ["sessionVersion", "expectedRevision"],
    run: (strapi, body) => change(strapi, body, (actor) => removeAvatar(actor, body.input.expectedRevision)),
  },
};

async function respond(strapi, ctx, available, action) {
  ctx.set("Cache-Control", "private, no-store");
  try {
    if (!isApiToken(ctx.state.auth) || ctx.state.auth.credentials?.type !== "custom") throw new AccountError(403, "FORBIDDEN");
    if (!available && !accountCapabilities({ strapi }).account) throw new AccountError(404, "UNAVAILABLE");
    ctx.body = await withCustomerAccess(action);
  } catch (error) {
    const known = error instanceof AccountError;
    if (!known) strapi.log.error("Customer account operation failed");
    ctx.status = known ? error.status : 503;
    ctx.body = { error: known ? error.message : "UNAVAILABLE" };
  }
}

function authenticate(strapi, ctx) {
  const { action } = ctx.params;
  const { body } = ctx.request;
  return respond(strapi, ctx, action === "logout" || action === "logoutAll", async () => {
    validateAction(action, body);
    return runAuth(strapi, action, body, closeCustomer);
  });
}

const accountHandlers = (strapi) => Object.fromEntries(Object.entries(operations).map(([name, { fields: names, proofs, run }]) => [
  name,
  (ctx) => respond(strapi, ctx, false, async () => {
    validateBody(ctx.request.body, names, proofs);
    return run(strapi, ctx.request.body);
  }),
]));

module.exports = { accountHandlers, authenticate };
