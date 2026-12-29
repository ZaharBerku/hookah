"use strict";

const { PASS_COOKIE, PASS_HEADER, PASS_LIFETIME_MS, passPage, passScript } = require("./admin-pass");
const { readBearer } = require("./request-gate");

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

const refuse = (ctx) => {
  if (isNavigation(ctx)) answerPage(ctx, 403);
  else forbid(ctx, "Open your access link to use the admin panel");
};

const inBothModes = (handle) => ({ enforce: handle, observe: handle });

/** The entry guard's checks by request kind, each `{ enforce, observe }`; `count(reason, route)` records a refusal. */
function createPassChecks({ pass, count }) {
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

  const requirePass = (handleMissing) => (ctx, next, { route }) => {
    const { valid, renew } = readPass(ctx);
    if (valid) {
      if (renew && isNavigation(ctx)) giveCookie(ctx);
      return next();
    }
    count(isSignedIn(ctx.headers) ? "no admin pass, signed-in caller" : "no admin pass", route);
    return handleMissing(ctx, next);
  };

  return {
    admin: { enforce: requirePass(refuse), observe: requirePass((_ctx, next) => next()) },
    "pass-page": inBothModes((ctx) => answerPage(ctx, 200)),
    "pass-script": inBothModes(answerScript),
    "pass-exchange": inBothModes((ctx) => {
      if (!pass.matchesSecret(ctx.headers[PASS_HEADER])) return forbid(ctx, "The access code did not fit");
      giveCookie(ctx);
      answer(ctx, 204);
    }),
  };
}

module.exports = { createPassChecks };
