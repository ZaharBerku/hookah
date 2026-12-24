"use strict";

const { entryPrefix, failOpen, kindOf, normalise, readEntryMode } = require("../net/entry-guard");
const {
  PASS_COOKIE,
  PASS_HEADER,
  PASS_LIFETIME_MS,
  createAdminPass,
  passPage,
  passScript,
} = require("../net/admin-pass");
const { LOG_EVERY_MS, createFailureLog, createRefusalCounter, readBearer } = require("../net/request-gate");

const PASS_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
};
const SCRIPT_HEADERS = { "Content-Type": "text/javascript; charset=utf-8" };
const REFRESH_COOKIE = "strapi_admin_refresh=";

const readMode = (log, passOn) => {
  const value = process.env.ENTRY_GUARD_MODE?.trim();
  const { mode, recognised } = readEntryMode(value);
  if (!recognised) {
    log.warn(`ENTRY_GUARD_MODE ${JSON.stringify(value.slice(0, 20))} is not recognised, the entry guard will enforce`);
  }
  log.info(`Entry guard mode: ${mode}, admin pass ${passOn ? "on" : "off"}`);
  if (!passOn && mode !== "off" && process.env.NODE_ENV === "production") {
    log.warn("ADMIN_PASS_SECRET is not set or does not fit its format, the admin panel is not behind a pass");
  }
  return mode;
};

const answerMalformed = (ctx, status) => {
  ctx.set("Cache-Control", "no-store");
  ctx.status = status;
  ctx.body = "";
};

const answer = (ctx, status, headers = {}) => {
  for (const [name, value] of Object.entries({ ...PASS_HEADERS, ...headers })) ctx.set(name, value);
  ctx.status = status;
};

const answerPage = (ctx, status) => {
  answer(ctx, status, PAGE_HEADERS);
  ctx.body = passPage();
};

const answerScript = (ctx) => {
  answer(ctx, 200, SCRIPT_HEADERS);
  ctx.body = passScript();
};

// Not a 401: the admin panel answers that one by refreshing its session and asking again.
const forbid = (ctx, message) => {
  answer(ctx, 403);
  ctx.body = { data: null, error: { status: 403, name: "ForbiddenError", message, details: {} } };
};

const isNavigation = ({ method, headers }) =>
  (method === "GET" || method === "HEAD") && String(headers.accept ?? "").toLowerCase().includes("text/html");

const isSignedIn = ({ cookie, authorization }) =>
  String(cookie ?? "").includes(REFRESH_COOKIE) || readBearer(authorization) !== null;

const createPassChecks = (pass, count) => {
  const giveCookie = (ctx) =>
    ctx.cookies.set(PASS_COOKIE, pass.issue(), {
      signed: false,
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: ctx.secure,
      maxAge: PASS_LIFETIME_MS,
    });
  const readPass = ({ headers }) =>
    pass.matchesSecret(headers[PASS_HEADER]) ? { valid: true, renew: false } : pass.read(headers.cookie);
  const countMissing = ({ headers }, route) =>
    count(isSignedIn(headers) ? "no admin pass, signed-in caller" : "no admin pass", route);
  const inBothModes = (handle) => ({ enforce: handle, observe: handle });

  return {
    admin: {
      enforce(ctx, next, { route }) {
        const { valid, renew } = readPass(ctx);
        if (valid) {
          if (renew && isNavigation(ctx)) giveCookie(ctx);
          return next();
        }
        countMissing(ctx, route);
        if (isNavigation(ctx)) answerPage(ctx, 403);
        else forbid(ctx, "Open your access link to use the admin panel");
      },
      observe(ctx, next, { route }) {
        if (!readPass(ctx).valid) countMissing(ctx, route);
        return next();
      },
    },
    "pass-page": inBothModes((ctx) => answerPage(ctx, 200)),
    "pass-script": inBothModes(answerScript),
    "pass-exchange": inBothModes((ctx) => {
      if (!pass.matchesSecret(ctx.headers[PASS_HEADER])) return forbid(ctx, "The access code did not fit");
      giveCookie(ctx);
      answer(ctx, 204);
    }),
  };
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
  const checks = pass.on ? createPassChecks(pass, count) : {};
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
