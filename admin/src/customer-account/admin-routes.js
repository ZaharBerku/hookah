"use strict";

const { AccountError, CUSTOMER, USER, enabled, withCustomerAccess } = require("./types");
const { enabled: portalEnabled } = require("../order-portal/types");
const { normalizeBuyerPhone } = require("./phone");
const { readClaim, decideClaim, revokeClaim, lookupLegacyOrder } = require("./claims");

const { priceCard, setPriceRule } = require("./price-rules");
const { managePayment } = require("../order-portal/manage-payments");
const { findProducts, setEligibility } = require("./eligibility");

const READ = "admin::customer-account.read";
const ARCHIVE = "admin::customer-account.archive";
const PERCENT = "admin::customer-account.percent";
const AT_COST = "admin::customer-account.at-cost";
const ELIGIBILITY = "admin::customer-account.eligibility";

function registerCustomerPermissions(strapi) {
  return strapi.service("admin::permission").actionProvider.registerMany([
    { uid: "customer-account.payments", displayName: "Record order payments, returns and packing expenses" },
    { uid: "customer-account.read", displayName: "Find customers" },
    { uid: "customer-account.percent", displayName: "Change percentage discounts" },
    { uid: "customer-account.at-cost", displayName: "Change maximum discounts" },
    { uid: "customer-account.eligibility", displayName: "Review individual products for customer prices" },
    { uid: "customer-account.archive", displayName: "Review and revoke purchase history" },
  ].map((action) => ({
    ...action, pluginName: "admin", section: "settings", category: "Customers", subCategory: "Customer accounts",
  })));
}

async function customers({ strapi, canReview }, { query, page = 1 }, queue) {
  const db = strapi.db.connection;
  const { attributes, tableName } = strapi.db.metadata.get(CUSTOMER);
  const phone = "c." + attributes.phoneE164.columnName;
  const rows = db({ c: tableName }).join({ u: strapi.db.metadata.get(USER).tableName }, "u.id", "c.user_id")
    .where({ "u.confirmed": true })
    .select({ customerId: "c.customer_id", name: "c.name", lastName: "c.last_name", email: "u.email", phone });
  if (queue || !canReview) rows.where("u.blocked", false);
  else rows.select({ blocked: "u.blocked" });
  if (queue) {
    rows.join({ p: "customer_claims" }, "p.customer_id", "c.customer_id").whereNotNull("p.requested_at")
      .select({ requestedAt: "p.requested_at" }).orderBy("p.requested_at");
  } else {
    if (typeof query !== "string" || !query.trim() || query.length > 254) throw new AccountError(400, "INVALID_INPUT");
    const number = normalizeBuyerPhone(query);
    if (number) rows.where(phone, number);
    else rows.where("u.email", query.trim().toLowerCase());
  }
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new AccountError(400, "INVALID_INPUT");
  const result = await rows.orderBy("c.id").offset((page - 1) * 20).limit(21);
  return { customers: result.slice(0, 20), more: result.length > 20, canReview };
}

function registerCustomerRoutes(strapi) {
  const permissions = {
    "order-money": ["admin::customer-account.payments"],
    search: [READ],
    "price-rule": [READ],
    "set-price-rule": [READ],
    eligibility: [READ, ELIGIBILITY],
    "set-eligibility": [READ, ELIGIBILITY],
  };
  const operations = {
    "order-money": managePayment,
    "price-rule": (manager, { customerId }) => priceCard(manager, customerId),
    "set-price-rule": (manager, input) => setPriceRule(manager, input.customerId, input.expectedVersion, input),
    eligibility: findProducts,
    "set-eligibility": setEligibility,
    search: (manager, input) => customers(manager, input, false),
    claims: (manager, input) => customers(manager, input, true),
    detail: (manager, { customerId }) => {
      if (typeof customerId !== "string") throw new AccountError(400, "INVALID_INPUT");
      return readClaim(manager, customerId);
    },
    lookup: (manager, { claimId, expectedRevision, number }) => lookupLegacyOrder(manager, claimId, expectedRevision, number),
    decide: (manager, { claimId, expectedRevision, orderIds, decision, reason }) =>
      decideClaim(manager, claimId, expectedRevision, orderIds, decision, reason),
    revoke: (manager, { orderId, expectedRevision, reason }) => revokeClaim(manager, orderId, expectedRevision, reason),
  };
  strapi.server.routes({
    type: "admin",
    prefix: "/customers",
    routes: Object.entries(operations).map(([name, run]) => ({
      method: "POST",
      path: "/" + name,
      config: {
        policies: ["admin::isAuthenticatedAdmin", {
          name: "admin::hasPermissions", config: { actions: permissions[name] ?? [READ, ARCHIVE] },
        }],
      },
      handler: async (ctx) => {
        ctx.set("Cache-Control", "private, no-store");
        const staffId = ctx.state.user?.id;
        if (!staffId) return ctx.forbidden();
        if (!portalEnabled(strapi) || (name !== "order-money" && !enabled(strapi))) return ctx.notFound();
        const ability = ctx.state.userAbility;
        const manager = {
          strapi, staffId, ability, canRead: ability.can(READ), canReview: ability.can(ARCHIVE),
          canPercent: ability.can(PERCENT), canAtCost: ability.can(AT_COST), canReviewProducts: ability.can(ELIGIBILITY),
        };
        try {
          ctx.body = { data: await withCustomerAccess(() => run(manager, ctx.request.body ?? {})) };
        } catch (error) {
          if (!(error instanceof AccountError)) throw error;
          ctx.status = error.status;
          ctx.body = { error: { code: error.message, message: error.message } };
        }
      },
    })),
  });
}

module.exports = { registerCustomerPermissions, registerCustomerRoutes };
