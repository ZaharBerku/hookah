"use strict";

const { createHash } = require("node:crypto");

const REVISION_HEADER = "x-catalog-revision";
const SHARED_HEADER = "x-catalog-shared";
const MAX_REVISION_LENGTH = 200;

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

/**
 * Identical storefront catalog reads for the same publication revision share one execution, so
 * concurrent fills from different storefront workers reach the database once. A read that finds no
 * finished shared answer runs normally, through the catalog admission queue.
 */
module.exports = () => {
  const flights = new Map();

  return async (ctx, next) => {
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
