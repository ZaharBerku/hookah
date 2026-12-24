"use strict";

const { createHash, timingSafeEqual } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { createReadQueue } = require("../storefront/read-queue");

const BODY_LIMIT = 256 * 1024;
/** BODY_LIMIT as the body parsers take it. */
const PARSER_LIMIT = `${BODY_LIMIT / 1024}kb`;
const UPLOAD_LIMIT = 15 * 1024 * 1024;
const GRAPHQL_PATH = "/graphql";
const API_PREFIX = "/api/";
const UPLOAD_PATH = "/api/upload";
const STATE_PATH = "/api/storefront/catalog-state";
/** The one list of webhooks: by route, the header that carries the secret. */
const WEBHOOK_HEADERS = new Map([
  ["/api/order-tracking/webhook", "x-np-key"],
  ["/api/order-telegram/webhook", "x-telegram-bot-api-secret-token"],
]);

const digest = (value) => createHash("sha256").update(value).digest();

const KEEP_MS = 24 * 60 * 60_000;

/** API tokens Strapi has accepted, kept as digests; seeded secrets are always known. */
function createCredentialRegistry({ now = Date.now, maxEntries = 64, keepMs = KEEP_MS, seed = [] } = {}) {
  const seeded = seed.filter(Boolean).map(digest);
  // Ordered from the least to the most recently accepted.
  const accepted = new Map();

  const isSeeded = (hash) => seeded.reduce((found, secret) => timingSafeEqual(secret, hash) || found, false);

  return {
    isKnown(bearer) {
      if (!bearer) return false;
      const hash = digest(bearer);
      if (isSeeded(hash)) return true;
      const key = hash.toString("base64url");
      const acceptedAt = accepted.get(key);
      if (acceptedAt === undefined) return false;
      if (now() - acceptedAt <= keepMs) return true;
      accepted.delete(key);
      return false;
    },
    accept(bearer) {
      if (!bearer) return;
      const hash = digest(bearer);
      if (isSeeded(hash)) return;
      const key = hash.toString("base64url");
      accepted.delete(key);
      accepted.set(key, now());
      if (accepted.size > maxEntries) accepted.delete(accepted.keys().next().value);
    },
    reject(bearer) {
      if (bearer) accepted.delete(digest(bearer).toString("base64url"));
    },
    size: () => accepted.size,
  };
}

const registries = new WeakMap();

function getRegistry(strapi) {
  let registry = registries.get(strapi);
  if (!registry) {
    const secret = String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();
    registry = createCredentialRegistry({ seed: [secret] });
    registries.set(strapi, registry);
  }
  return registry;
}

/** Only an API token makes its bearer a known caller; anyone can hold a user token. */
const isApiToken = (auth) => auth?.strategy?.name === "content-api-token";

const LOG_EVERY_MS = 60_000;

/** Logs `message` and the kind of an error at most once a minute; the error's text may quote a credential. */
function createFailureLog(strapi, message) {
  let loggedAt = -Infinity;
  return (error) => {
    if (Date.now() - loggedAt < LOG_EVERY_MS) return;
    loggedAt = Date.now();
    strapi.log.error(`${message}: ${error?.code ?? error?.name}`);
  };
}

const INVALID_CREDENTIALS = "Missing or invalid credentials";
const MAX_CALLERS_PER_CHECK = 64;
const ACCEPTED = { accepted: true };
const BUSY = { busy: true };

/**
 * Checks callers the registry does not know, one at a time for the whole application. Requests
 * with one bearer share its check, up to MAX_CALLERS_PER_CHECK of them. Resolves to `{ accepted }`,
 * `{ busy }` or `{ refusal }`; rejects for every caller when the check itself fails.
 */
function createCredentialCheck({ registry, authenticate }) {
  const queue = createReadQueue({ maxActive: 1, maxWaiting: 8, waitMs: 1000 });
  const checks = new Map();

  const run = async (ctx, bearer, callers) => {
    if (!(await queue.acquire(callers))) return BUSY;
    try {
      if (registry.isKnown(bearer)) return ACCEPTED;
      const verdict = await authenticate(ctx, bearer);
      if (verdict.accepted) registry.accept(bearer);
      return verdict;
    } finally {
      queue.release();
    }
  };

  return async (ctx, bearer) => {
    if (ctx.res.destroyed) return BUSY;
    const key = digest(bearer).toString("base64url");
    let check = checks.get(key);
    if (check?.count >= MAX_CALLERS_PER_CHECK) return BUSY;
    const forget = () => {
      if (checks.get(key) === check) checks.delete(key);
    };
    if (!check) {
      check = { callers: new EventEmitter(), count: 0 };
      checks.set(key, check);
      check.verdict = run(ctx, bearer, check.callers).finally(forget);
    }
    const left = Promise.withResolvers();
    const leave = () => {
      left.resolve(BUSY);
      check.count--;
      // The queue listens only while the check waits for its place; a started check runs to its end.
      if (check.count === 0 && check.callers.emit("close")) forget();
    };
    check.count++;
    ctx.res.once("close", leave);
    try {
      return await Promise.race([check.verdict, left.promise]);
    } finally {
      ctx.res.off("close", leave);
    }
  };
}

const credentialChecks = new WeakMap();

function getCredentialCheck(strapi) {
  let check = credentialChecks.get(strapi);
  if (!check) {
    // Runs on a stand-in context, so a refusal here writes no answer of its own.
    const authenticate = async (ctx) => {
      let refusal = [INVALID_CREDENTIALS];
      const probe = Object.create(ctx, {
        state: { value: { route: { info: { type: "content-api" } } } },
        unauthorized: {
          value: (...reason) => {
            refusal = reason;
          },
        },
      });
      await strapi.auth.authenticate(probe, () => true);
      return isApiToken(probe.state.auth) ? ACCEPTED : { refusal };
    };
    check = createCredentialCheck({ registry: getRegistry(strapi), authenticate });
    credentialChecks.set(strapi, check);
  }
  return check;
}

/** The credential check for a storefront lane: no bearer is a refusal and a failed check is a busy one. */
function createLaneCheck(strapi) {
  const checkCredential = getCredentialCheck(strapi);
  const reportFailure = createFailureLog(strapi, "A storefront lane could not check a credential");
  return async (ctx, bearer) => {
    if (!bearer) return { refusal: [INVALID_CREDENTIALS] };
    return checkCredential(ctx, bearer).catch((error) => {
      reportFailure(error);
      return BUSY;
    });
  };
}

/** The token Strapi would read from an Authorization header, or null. */
function readBearer(authorization) {
  const parts = String(authorization ?? "").split(/\s+/);
  return parts.length === 2 && parts[0].toLowerCase() === "bearer" && parts[1] ? parts[1] : null;
}

const readLength = (value) => (/^\d+$/.test(value ?? "") ? Number(value) : null);

function readLane(method, path, query) {
  if (path === GRAPHQL_PATH && (query?.storefront === "catalog" || query?.storefront === "checkout")) {
    return query.storefront;
  }
  return path === STATE_PATH && method === "GET" ? "state" : "plain";
}

function classify({ method, path: target, query, headers }) {
  // Null for a request target without a path, such as `x://y`.
  const path = target ?? "";
  // The router ignores letter case and a trailing slash; the storefront lanes match exactly.
  const route = path.toLowerCase().replace(/(?!^)\/$/, "");
  const gated = route === GRAPHQL_PATH || path.toLowerCase().startsWith(API_PREFIX);
  const webhookHeader = method === "POST" ? WEBHOOK_HEADERS.get(route) : undefined;
  return {
    gated,
    graphql: route === GRAPHQL_PATH,
    lane: gated ? readLane(method, path, query) : null,
    webhook: Boolean(webhookHeader && headers[webhookHeader]),
    bearer: readBearer(headers.authorization),
    declaredLength: readLength(headers["content-length"]),
    sizeLimit: route === UPLOAD_PATH ? UPLOAD_LIMIT : BODY_LIMIT,
  };
}

const MAX_COUNTED_PATHS = 40;

const pathPrefix = (path) => {
  const [, root, segment] = path.toLowerCase().split("/");
  if (root !== "api") return GRAPHQL_PATH;
  return /^[a-z0-9-]{1,40}$/.test(segment) ? API_PREFIX + segment : `${API_PREFIX}*`;
};

/** Counts refused requests by reason and path prefix; `take` returns their summary and starts over. */
function createRefusalCounter({ prefix = pathPrefix } = {}) {
  let counts = new Map();
  return {
    add(reason, path) {
      let key = `${reason} ${prefix(path)}`;
      if (!counts.has(key) && counts.size >= MAX_COUNTED_PATHS) key = `${reason} other paths`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    take() {
      if (counts.size === 0) return null;
      const entries = [...counts];
      counts = new Map();
      const total = entries.reduce((sum, [, count]) => sum + count, 0);
      return `${total} requests: ${entries.map(([key, count]) => `${key} ${count}`).join(", ")}`;
    },
  };
}

module.exports = {
  BODY_LIMIT,
  INVALID_CREDENTIALS,
  LOG_EVERY_MS,
  PARSER_LIMIT,
  UPLOAD_LIMIT,
  WEBHOOK_HEADERS,
  classify,
  createCredentialCheck,
  createCredentialRegistry,
  createFailureLog,
  createLaneCheck,
  createRefusalCounter,
  getCredentialCheck,
  getRegistry,
  isApiToken,
  readBearer,
};
