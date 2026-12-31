"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { createHash, randomBytes } = require("node:crypto");

const INDEX = "api::customer-order.customer-order";
const ACCESS = "api::order-access.order-access";
const SESSION = "api::order-session.order-session";
const ATTEMPT = "api::order-attempt.order-attempt";
const EVENT = "api::order-event.order-event";
const ACTION = "api::order-action.order-action";
const PAYMENT = "api::order-payment-entry.order-payment-entry";
const PRIVATE_TYPES = [INDEX, ACCESS, SESSION, ATTEMPT, EVENT, ACTION, PAYMENT];
const portalCall = new AsyncLocalStorage();
const withOrderAccess = (work) => portalCall.run(true, work);
const submission = new AsyncLocalStorage();
const secret = () => randomBytes(32).toString("base64url");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const indexReady = (strapi) => {
  const config = strapi.config.get("order-portal");
  return config?.indexSecret?.length >= 32 &&
    config.indexSecret !== strapi.config.get("customer-account.secret") &&
    Number.isSafeInteger(config.keyVersion) && config.keyVersion > 0;
};

const enabled = (strapi) => Boolean(strapi.config.get("order-portal.enabled") && indexReady(strapi));

class PortalError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.details = details;
  }
}
const denied = () => new PortalError(403, "ORDER_ACCESS");
const changed = () => new PortalError(409, "SESSION_CHANGED");

module.exports = {
  INDEX, ACCESS, SESSION, ATTEMPT, EVENT, ACTION, PAYMENT, PRIVATE_TYPES,
  portalCall, withOrderAccess, submission, secret, hash, enabled, indexReady, PortalError, denied, changed,
};
