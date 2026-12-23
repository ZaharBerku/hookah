"use strict";

const { createHash, timingSafeEqual } = require("node:crypto");

const BODY_LIMIT = 256 * 1024;
const UPLOAD_LIMIT = 15 * 1024 * 1024;
const GRAPHQL_PATH = "/graphql";
const API_PREFIX = "/api/";
const UPLOAD_PATH = "/api/upload";
const STATE_PATH = "/api/storefront/catalog-state";
const WEBHOOK_HEADERS = new Map([
  ["/api/order-tracking/webhook", "x-np-key"],
  ["/api/order-telegram/webhook", "x-telegram-bot-api-secret-token"],
]);

const digest = (value) => createHash("sha256").update(value).digest();

/** Credentials Strapi has accepted, kept as digests; seeded secrets are always known. */
function createCredentialRegistry({
  now = Date.now,
  maxEntries = 64,
  freshMs = 300_000,
  staleMs = 1_800_000,
  seed = [],
} = {}) {
  const keepMs = Math.max(freshMs, staleMs);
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

function classify({ method, path, query, headers }) {
  // The router ignores letter case and a trailing slash; the storefront lanes match exactly.
  const route = path.toLowerCase().replace(/(?!^)\/$/, "");
  const gated = route === GRAPHQL_PATH || path.toLowerCase().startsWith(API_PREFIX);
  const webhookHeader = method === "POST" ? WEBHOOK_HEADERS.get(route) : undefined;
  return {
    gated,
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
function createRefusalCounter() {
  let counts = new Map();
  return {
    add(reason, path) {
      let key = `${reason} ${pathPrefix(path)}`;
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

module.exports = { classify, createCredentialRegistry, createRefusalCounter, getRegistry, readBearer };
