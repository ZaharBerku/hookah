"use strict";

const { createHash } = require("node:crypto");
const { createLaneCheck, getRegistry, readBearer } = require("../net/request-gate");
const { createReadQueue, queueLimit, MAX_WAIT_MS } = require("../storefront/read-queue");

const REVISION_HEADER = "x-catalog-revision";
const SHARED_HEADER = "x-catalog-shared";
const MAX_REVISION_LENGTH = 200;
const STATE_PATH = "/api/storefront/catalog-state";

const header = (ctx, name) => ctx.get?.(name) ?? "";

// The revision keeps a read made after a publication from joining one that started before it.
const flightKey = (ctx, revision, authorization) =>
  createHash("sha256")
    .update(authorization)
    .update("\n")
    .update(revision)
    .update("\n")
    .update(JSON.stringify(ctx.request?.body ?? null))
    .digest("base64url");

const captureResponse = (ctx) =>
  ctx.status === 200 && typeof ctx.body === "string" && !ctx.res.destroyed
    ? { body: ctx.body, type: ctx.response.get("content-type") }
    : null;

// Identical catalog reads for one publication revision share one execution, so concurrent fills
// reach the database once. Publication state reads have a small queue of their own.
module.exports = (_config, { strapi }) => {
  const registry = getRegistry(strapi);
  const checkUnknown = createLaneCheck(strapi);
  const flights = new Map();
  const stateReads = createReadQueue({
    maxActive: 2,
    maxWaiting: queueLimit("STOREFRONT_STATE_QUEUE_MAX_WAITING", 32),
    waitMs: queueLimit("STOREFRONT_STATE_QUEUE_WAIT_MS", 2000, MAX_WAIT_MS),
  });

  return async (ctx, next) => {
    if (ctx.path === STATE_PATH && ctx.method === "GET") {
      const bearer = readBearer(header(ctx, "authorization"));
      const { busy, refusal } = registry.isKnown(bearer) ? {} : await checkUnknown(ctx, bearer);
      if (refusal) {
        ctx.set("Cache-Control", "no-store");
        return ctx.unauthorized(...refusal);
      }
      if (busy || !(await stateReads.acquire(ctx.res))) {
        ctx.set("Cache-Control", "no-store");
        ctx.set("Retry-After", "1");
        ctx.status = 503;
        ctx.body = { error: "BUSY" };
        return;
      }
      try {
        const result = await next();
        if (ctx.status === 401) registry.reject(bearer);
        return result;
      } finally {
        stateReads.release();
      }
    }
    if (ctx.path !== "/graphql" || ctx.query.storefront !== "catalog" || ctx.method !== "POST") {
      return next();
    }
    const revision = header(ctx, REVISION_HEADER);
    const authorization = header(ctx, "authorization");
    if (!revision || revision.length > MAX_REVISION_LENGTH || !authorization) return next();
    const key = flightKey(ctx, revision, authorization);
    const running = flights.get(key);
    if (running) {
      const shared = await running;
      if (shared && !ctx.res.destroyed) {
        ctx.status = 200;
        if (shared.type) ctx.set("Content-Type", shared.type);
        ctx.set(SHARED_HEADER, "1");
        ctx.body = shared.body;
        return;
      }
      if (flights.has(key)) return next();
    }
    const flight = Promise.withResolvers();
    flights.set(key, flight.promise);
    try {
      await next();
    } finally {
      flights.delete(key);
      flight.resolve(captureResponse(ctx));
    }
  };
};
