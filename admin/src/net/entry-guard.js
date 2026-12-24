"use strict";

const MODES = ["enforce", "log", "off"];
const MCP_PATH = "/mcp";
const PASS_PATH = "/admin-pass";
const PASS_SCRIPT_PATH = "/admin-pass.js";
const WEBHOOK_PATHS = new Set(["/api/order-tracking/webhook", "/api/order-telegram/webhook"]);
const REGISTER_PATH = "/register";
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Open to anyone for READ_METHODS, as is everything under /uploads/. */
const PUBLIC_PATHS = new Set([
  "/",
  "/_health",
  "/favicon.ico",
  "/robots.txt",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
]);
const PUBLIC_REQUESTS = new Set([
  "GET /content-manager/preview/script",
  "HEAD /content-manager/preview/script",
]);
const COUNTED_ROOTS = new Set([
  "/admin",
  "/content-manager",
  "/content-type-builder",
  "/upload",
  "/i18n",
  "/users-permissions",
  "/email",
  "/storefront",
  "/supplier-watch",
  "/compatibility",
  "/companions",
  MCP_PATH,
]);

function readEntryMode(value) {
  const mode = value?.trim().toLowerCase() || "enforce";
  return MODES.includes(mode) ? { mode, recognised: true } : { mode: "enforce", recognised: false };
}

const isServable = (target) => {
  if (target.startsWith("//")) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return false;
  }
  return !/[\0\\]/.test(decoded) && !decoded.split("/").includes("..");
};

/** The path as the router compares it, or the status for a target that no route can serve. */
function normalise(target) {
  if (!target?.startsWith("/")) return { malformed: 400 };
  if (!isServable(target)) return { malformed: 404 };
  return { route: target.toLowerCase().replace(/(?!^)\/$/, "") };
}

const passKind = (method, route) => {
  const reads = method === "GET" || method === "HEAD";
  if (route === PASS_PATH && reads) return "pass-page";
  if (route === PASS_SCRIPT_PATH && reads) return "pass-script";
  return route === PASS_PATH && method === "POST" ? "pass-exchange" : null;
};

/** What a request asks for; anything not named here belongs to the admin panel. */
function kindOf(method, route, { passOn, mcpOn }) {
  if (method === "POST" && WEBHOOK_PATHS.has(route)) return "webhook";
  if (route === "/graphql" || route.startsWith("/api/")) return "gated";
  if (mcpOn && route === MCP_PATH) return "mcp";
  if (mcpOn && method === "POST" && route === REGISTER_PATH) return "oauth-register";
  if (PUBLIC_PATHS.has(route) || route.startsWith("/uploads/")) return READ_METHODS.has(method) ? "public" : "method-not-allowed";
  if (PUBLIC_REQUESTS.has(`${method} ${route}`)) return "public";
  return (passOn && passKind(method, route)) || "admin";
}

/** The name a refusal is counted under, from a set no caller can extend; a request without a route is "other". */
function entryPrefix(route) {
  if (route === null) return "other";
  if (WEBHOOK_PATHS.has(route)) return route;
  const root = `/${route.split("/")[1]}`;
  return COUNTED_ROOTS.has(root) ? root : "other";
}

/** Runs a check so that its own failure lets the request through, while an error from behind it goes on up. */
function failOpen(check, reportFault) {
  return async (ctx, next, request) => {
    let passedOn = false;
    const passOn = () => {
      passedOn = true;
      return next();
    };
    try {
      return await check(ctx, passOn, request);
    } catch (error) {
      if (passedOn) throw error;
      reportFault(error);
      return next();
    }
  };
}

module.exports = { PASS_PATH, PASS_SCRIPT_PATH, READ_METHODS, entryPrefix, failOpen, kindOf, normalise, readEntryMode };
