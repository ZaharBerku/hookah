"use strict";

const { READ_METHODS } = require("./entry-guard");

const refuseMethod = (ctx) => {
  ctx.set("Allow", [...READ_METHODS].join(", "));
  ctx.set("Cache-Control", "no-store");
  ctx.status = 405;
  ctx.body = "";
};

// The answer Strapi's MCP server gives to a client that tries to register for OAuth.
const answerRegistration = (ctx) => {
  ctx.status = 404;
  ctx.set("Content-Type", "application/json");
  ctx.body = { error: "not_found", error_description: "OAuth is not supported" };
};

/** The entry guard's checks of the paths open to anyone, `{ enforce, observe }`; `count(reason, route)` records a refusal. */
function createPublicChecks({ count }) {
  const refuseWrite = (handleRefused) => (ctx, next, { route }) => {
    count("method not allowed", route);
    return handleRefused(ctx, next);
  };
  const passOn = (_ctx, next) => next();

  return {
    "method-not-allowed": { enforce: refuseWrite(refuseMethod), observe: refuseWrite(passOn) },
    "oauth-register": { enforce: answerRegistration, observe: passOn },
  };
}

module.exports = { createPublicChecks };
