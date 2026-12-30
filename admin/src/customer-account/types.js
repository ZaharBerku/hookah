"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { errors } = require("@strapi/utils");

const USER = "plugin::users-permissions.user";
const PENDING = "customer-pending";
const CUSTOMER = "api::customer.customer";
const SESSION = "api::customer-session.customer-session";
const CHALLENGE = "api::customer-email-challenge.customer-email-challenge";
const LIMIT = "api::customer-auth-limit.customer-auth-limit";
const AVATAR = "api::customer-avatar.customer-avatar";
const CLAIM = "api::customer-claim.customer-claim";
const AUDIT = "api::customer-audit.customer-audit";
const QUOTE = "api::customer-quote.customer-quote";
const PROPOSAL = "api::order-proposal.order-proposal";
const PACKING = "api::order-packing.order-packing";
const PRICING = "api::order-pricing.order-pricing";
const PRICE_RULE = "api::customer-price-rule.customer-price-rule";
const ELIGIBILITY = "api::customer-price-eligibility.customer-price-eligibility";
const { PRIVATE_TYPES: ORDER_TYPES, enabled: portalEnabled } = require("../order-portal/types");
const PRIVATE_TYPES = [CUSTOMER, SESSION, CHALLENGE, LIMIT, AVATAR, CLAIM, AUDIT, PRICE_RULE, ELIGIBILITY, QUOTE, PRICING, PACKING, PROPOSAL, ...ORDER_TYPES];
const guardedTypes = [...PRIVATE_TYPES, USER];

const access = new AsyncLocalStorage();
const withCustomerAccess = (action) => access.run(guardedTypes, action);
const withEligibilityAccess = (action) => access.run([ELIGIBILITY], action);
const roleMemberAccess = (_ctx, next) => access.run([USER], next);

const guardCustomerData = (strapi) => {
  const guard = ({ model }) => {
    if (strapi.requestContext.get() && !access.getStore()?.includes(model.uid)) throw new errors.ForbiddenError();
  };
  strapi.db.lifecycles.subscribe({
    models: guardedTypes,
    beforeFindOne: guard,
    beforeFindMany: guard,
    beforeCount: guard,
    beforeCreate: guard,
    beforeCreateMany: guard,
    beforeUpdate: guard,
    beforeUpdateMany: guard,
    beforeDelete: guard,
    beforeDeleteMany: guard,
  });
};

class AccountError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

const enabled = (strapi) => {
  const config = strapi.config.get("customer-account");
  return Boolean(config?.enabled === true && config.secret?.length >= 32 && config.from?.trim() &&
    strapi.config.get("plugin::email.provider") === "nodemailer");
};

const customerKey = (id) => typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

function accountCapabilities({ strapi, customerId }) {
  const account = enabled(strapi) && portalEnabled(strapi);
  const { pilotIds, claimsEnabled, percentEnabled, atCostEnabled } = strapi.config.get("customer-account") ?? {};
  const eligible = account && customerKey(customerId) && (pilotIds === undefined ||
    (Array.isArray(pilotIds) && pilotIds.every(customerKey) && pilotIds.includes(customerId)));
  return {
    account,
    claims: eligible && claimsEnabled === true,
    percent: eligible && percentEnabled === true,
    atCost: eligible && atCostEnabled === true,
  };
}

module.exports = {
  USER, CUSTOMER, SESSION, CHALLENGE, LIMIT, AVATAR, CLAIM, AUDIT, PRICE_RULE, ELIGIBILITY, QUOTE, PRICING, PACKING, PROPOSAL, PENDING, PRIVATE_TYPES,
  AccountError, enabled, accountCapabilities, guardCustomerData, roleMemberAccess, withCustomerAccess, withEligibilityAccess,
};
