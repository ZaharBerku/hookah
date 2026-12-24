"use strict";

const { UnauthorizedError } = require("@strapi/utils").errors;
const { PASS_HEADER } = require("./admin-pass");
const { readBearer } = require("./request-gate");

/** What Strapi's MCP server answers without a valid token. */
const UNAUTHORIZED = { status: 401, message: "Authentication required" };
const UNAVAILABLE = {
  status: 503,
  message: "Service temporarily unavailable",
  headers: { "Cache-Control": "no-store", "Retry-After": "1" },
};
const NO_TOKEN = { reason: "no mcp token", answer: UNAUTHORIZED };
const UNKNOWN_TOKEN = { reason: "unknown mcp token", answer: UNAUTHORIZED };
const BUSY = { reason: "credential check busy", answer: UNAVAILABLE };
const CHECK_FAILED = { reason: "credential check failed", answer: UNAVAILABLE };

const send = (ctx, { status, message, headers = {} }) => {
  for (const [name, value] of Object.entries({ "Content-Type": "application/json", ...headers })) ctx.set(name, value);
  ctx.status = status;
  ctx.body = JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
};

// Only a POST is answered by the MCP server itself; a CORS preflight succeeds with any bearer.
const isServed = ({ method, status }) => method === "POST" && status < 400;

/**
 * The entry guard's check of `/mcp`, `{ enforce, observe }`; `tokens` is what `getMcpTokens` returns and
 * `pass` the admin pass, whose header spares a bearer the shared check. `count(reason, route)` records
 * a refusal and `reportFailedCheck(error)` a token that could not be checked.
 */
function createMcpChecks({ tokens: { registry, check }, pass, count, reportFailedCheck }) {
  const checkUnknown = async (ctx, bearer) => {
    if (!bearer) return NO_TOKEN;
    try {
      const { accepted, busy } = await check(ctx, bearer);
      if (accepted) return null;
      return busy ? BUSY : UNKNOWN_TOKEN;
    } catch (error) {
      reportFailedCheck(error);
      return CHECK_FAILED;
    }
  };

  const enforce = async (ctx, next, { route }) => {
    const bearer = readBearer(ctx.headers.authorization);
    const admitted = bearer && (registry.isKnown(bearer) || pass.matchesSecret(ctx.headers[PASS_HEADER]));
    const refusal = admitted ? null : await checkUnknown(ctx, bearer);
    if (ctx.res.destroyed) return;
    if (refusal) {
      count(refusal.reason, route);
      send(ctx, refusal.answer);
      return;
    }
    await next();
    if (ctx.status === 401) registry.reject(bearer);
    else if (isServed(ctx)) registry.accept(bearer);
  };

  const observe = async (ctx, next, { route }) => {
    const bearer = readBearer(ctx.headers.authorization);
    if (!bearer) {
      count(NO_TOKEN.reason, route);
      return next();
    }
    const known = registry.isKnown(bearer);
    const learnRefused = () => (known ? registry.reject(bearer) : count(UNKNOWN_TOKEN.reason, route));
    try {
      await next();
    } catch (error) {
      if (error instanceof UnauthorizedError) learnRefused();
      throw error;
    }
    if (ctx.status === 401) learnRefused();
    else if (isServed(ctx)) registry.accept(bearer);
  };

  return { mcp: { enforce, observe } };
}

module.exports = { createMcpChecks };
