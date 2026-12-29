"use strict";

const { webhookVerdict } = require("./webhook-secrets");

// The answer the webhooks' handlers give to a wrong secret.
const refuse = (ctx) => {
  ctx.set("Cache-Control", "no-store");
  ctx.status = 401;
  ctx.body = { error: "UNAUTHORIZED" };
};

/** The entry guard's check of the webhooks, `{ enforce, observe }`; `count(reason, route)` records a refusal. */
function createWebhookChecks({ strapi, count }) {
  const requireSecret = (handleWrong) => (ctx, next, { route }) => {
    if (webhookVerdict(strapi, route, ctx.headers) !== "mismatch") return next();
    count("wrong webhook secret", route);
    return handleWrong(ctx, next);
  };

  return { webhook: { enforce: requireSecret(refuse), observe: requireSecret((_ctx, next) => next()) } };
}

module.exports = { createWebhookChecks };
