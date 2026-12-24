"use strict";

const { entryPrefix, failOpen, kindOf, normalise, readEntryMode } = require("../net/entry-guard");
const { createAdminPass } = require("../net/admin-pass");
const { createPassChecks } = require("../net/admin-pass-checks");
const { createMcpChecks } = require("../net/mcp-checks");
const { getMcpTokens } = require("../net/mcp-tokens");
const { createPublicChecks } = require("../net/public-checks");
const { LOG_EVERY_MS, createFailureLog, createRefusalCounter } = require("../net/request-gate");
const { createWebhookChecks } = require("../net/webhook-checks");

const readMode = (log, passOn) => {
  const value = process.env.ENTRY_GUARD_MODE?.trim();
  const { mode, recognised } = readEntryMode(value);
  if (!recognised) {
    log.warn(`ENTRY_GUARD_MODE ${JSON.stringify(value.slice(0, 20))} is not recognised, the entry guard will enforce`);
  }
  if (mode === "off") {
    log.info("Entry guard mode: off");
    return mode;
  }
  log.info(`Entry guard mode: ${mode}, admin pass ${passOn ? "on" : "off"}`);
  if (!passOn && process.env.NODE_ENV === "production") {
    log.warn("ADMIN_PASS_SECRET is not set or does not fit its format, the admin panel is not behind a pass");
  }
  return mode;
};

const answerMalformed = (ctx, status) => {
  ctx.set("Cache-Control", "no-store");
  ctx.status = status;
  ctx.body = "";
};

// Decides on a request by its path, before its body is read and before the request gate.
module.exports = (_config, { strapi }) => {
  const pass = createAdminPass({ secret: process.env.ADMIN_PASS_SECRET });
  const mode = readMode(strapi.log, pass.on);
  if (mode === "off") return (_ctx, next) => next();

  const mcpOn = strapi.config.get("server.mcp.enabled", false) === true;
  const refusals = createRefusalCounter({ prefix: entryPrefix });
  const outcome = mode === "log" ? "would have refused" : "refused";
  let summary = null;
  const reportFault = createFailureLog(strapi, "The entry guard failed on a request it let through");
  const reportFailedCheck = createFailureLog(strapi, "The entry guard refused MCP requests whose token it could not check");

  const count = (reason, route) => {
    refusals.add(reason, route);
    if (summary) return;
    summary = setTimeout(() => {
      summary = null;
      strapi.log.warn(`In the last minute the entry guard ${outcome} ${refusals.take()}`);
    }, LOG_EVERY_MS);
    summary.unref();
  };

  /** By kind: `{ enforce(ctx, next, request), observe(ctx, next, request) }`; a kind without a check passes. */
  const checks = {
    ...(pass.on && createPassChecks({ pass, count })),
    ...(mcpOn && createMcpChecks({ tokens: getMcpTokens(strapi), pass, count, reportFailedCheck })),
    ...createWebhookChecks({ strapi, count }),
    ...createPublicChecks({ count }),
  };
  const handler = mode === "log" ? "observe" : "enforce";

  const read = (ctx) => {
    const { route, malformed } = normalise(ctx.path);
    if (malformed) {
      count("malformed path", null);
      return { malformed };
    }
    return { route, kind: kindOf(ctx.method, route, { passOn: pass.on, mcpOn }) };
  };

  return (ctx, next) => {
    let request;
    try {
      request = read(ctx);
    } catch (error) {
      reportFault(error);
      return next();
    }
    if (request.malformed) return mode === "log" ? next() : answerMalformed(ctx, request.malformed);
    const check = checks[request.kind];
    return check ? failOpen(check[handler], reportFault)(ctx, next, request) : next();
  };
};
