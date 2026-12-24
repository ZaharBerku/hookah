"use strict";

const { createLaneCheck, getRegistry, isApiToken, readBearer } = require("../net/request-gate");
const { createReadQueue, queueLimit, MAX_WAIT_MS } = require("../storefront/read-queue");
const { trackCatalogFields } = require("../storefront/catalog-execution");

async function renewTokenForRead(strapi, auth) {
  const { credentials } = auth;
  const cutoff = new Date(Date.now() - 50 * 60_000);
  // GraphQL authenticates again inside the read-only transaction.
  if (isApiToken(auth) && Date.parse(credentials.lastUsedAt) <= cutoff.getTime()) {
    await strapi.db.query("admin::api-token").updateMany({
      where: { id: credentials.id, lastUsedAt: { $lte: cutoff } },
      data: { lastUsedAt: new Date() },
    });
  }
  return true;
}

module.exports = (_config, { strapi }) => {
  const registry = getRegistry(strapi);
  const checkUnknown = createLaneCheck(strapi);
  const poolMax = strapi.config.get("database.connection.pool.max", 10);
  const reserved = poolMax > 2 ? 2 : 1;
  const catalogQueue = createReadQueue({
    maxActive: Math.max(0, Math.min(3, poolMax - reserved)),
    // A storefront read has a 20 s budget: two full waits and its backoff fit in it.
    maxWaiting: queueLimit("STOREFRONT_CATALOG_QUEUE_MAX_WAITING", 48),
    waitMs: queueLimit("STOREFRONT_CATALOG_QUEUE_WAIT_MS", 8000, MAX_WAIT_MS),
  });
  const checkoutQueue = poolMax > 2
    ? createReadQueue({ maxActive: 1, maxWaiting: 4, waitMs: 1000 })
    : catalogQueue;

  const transaction = (readOnly, run) =>
    strapi.db.transaction(async ({ trx }) => {
      if (strapi.db.dialect.client === "postgres") {
        if (readOnly) await trx.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        await trx.raw("SET LOCAL statement_timeout = '15s'");
      }
      return run();
    });

  // Token authentication can write lastUsedAt. Finish it before holding a read transaction.
  const authenticate = async (ctx, bearer) => {
    ctx.state.route = { info: { type: "content-api" } };
    const authenticated = await transaction(false, () =>
      strapi.auth.authenticate(ctx, () => renewTokenForRead(strapi, ctx.state.auth))
    );
    if (authenticated !== true) registry.reject(bearer);
    else if (isApiToken(ctx.state.auth)) registry.accept(bearer);
    return authenticated === true;
  };

  return async (ctx, next) => {
    const lane = ctx.query.storefront;
    if (ctx.path !== "/graphql" || (lane !== "catalog" && lane !== "checkout")) return next();
    if (ctx.method !== "POST") return ctx.throw(405);
    const queue = lane === "checkout" ? checkoutQueue : catalogQueue;
    const bearer = readBearer(ctx.get("authorization"));
    const { busy, refusal } = registry.isKnown(bearer) ? {} : await checkUnknown(ctx, bearer);
    if (refusal) {
      ctx.set("Cache-Control", "no-store");
      return ctx.unauthorized(...refusal);
    }
    if (busy || !(await queue.acquire(ctx.res))) {
      ctx.set("Cache-Control", "no-store");
      ctx.set("Retry-After", "1");
      ctx.status = 503;
      ctx.body = { errors: [{ message: "Catalog temporarily unavailable" }] };
      return;
    }

    try {
      if (ctx.res.destroyed) return;
      if (!(await authenticate(ctx, bearer))) return;
      if (ctx.res.destroyed) return;
      await transaction(true, async () => {
        if (ctx.res.destroyed) return;
        const fields = trackCatalogFields(ctx.res);
        ctx.state.catalogFields = fields;
        try {
          await next();
        } finally {
          // GraphQL can return a non-null field error while sibling resolvers still run.
          await fields.finish();
        }
      });
    } finally {
      queue.release();
    }
  };
};
