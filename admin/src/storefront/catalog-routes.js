"use strict";

const { createHash, timingSafeEqual } = require("node:crypto");
const {
  catalogStateTag,
  publishCatalog,
  readCatalogState,
  readCatalogStateVersion,
} = require("./catalog-state");

const MAX_BODY_PRODUCTS = 200;

const digest = (value) => createHash("sha256").update(value).digest();

const hasBearerSecret = (authorization, secret) =>
  timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${secret}`));

const noStore = (ctx) => ctx.set("Cache-Control", "no-store");

const readSecret = (strapi) =>
  String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();

const shared = new WeakMap();

const versionOf = (state) => ({ revision: state.revision, ms: Date.parse(state.publishedAt) });

// Concurrent readers share one database read; a reader whose version check saw a newer publication
// than the shared read returned reads again.
const readStateOnce = async (strapi, minimum) => {
  let running = shared.get(strapi);
  if (!running) {
    running = readCatalogState(strapi).finally(() => {
      if (shared.get(strapi) === running) shared.delete(strapi);
    });
    shared.set(strapi, running);
  }
  const state = await running;
  const version = versionOf(state);
  return version.revision >= minimum.revision && version.ms >= minimum.ms
    ? state
    : readCatalogState(strapi);
};

/**
 * Content API routes for the storefront: the current publication state for catalog readers
 * (API tokens that can read products) and a publication entry point for the storefront's own
 * refresh route, authenticated with the shared refresh secret.
 */
const registerStorefrontCatalogRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [
      {
        method: "GET",
        path: "/storefront/catalog-state",
        handler: async (ctx) => {
          noStore(ctx);
          if (ctx.state.auth?.strategy?.name !== "content-api-token") {
            ctx.status = 403;
            ctx.body = { error: "FORBIDDEN" };
            return;
          }
          const current = await readCatalogStateVersion(strapi);
          const tag = catalogStateTag(current);
          if (ctx.get("if-none-match") === tag) {
            ctx.set("ETag", tag);
            ctx.status = 304;
            return;
          }
          const requested = Number(ctx.query.revision);
          const state = await readStateOnce(strapi, {
            revision: Math.max(current.revision, Number.isInteger(requested) ? requested : 0),
            ms: current.ms,
          });
          ctx.set("ETag", catalogStateTag(versionOf(state)));
          ctx.body = state;
        },
        config: { auth: { scope: ["api::product.product.find"] } },
      },
      {
        method: "POST",
        path: "/storefront/catalog-publications",
        handler: async (ctx) => {
          noStore(ctx);
          const secret = readSecret(strapi);
          if (!secret) {
            ctx.status = 503;
            ctx.body = { error: "NOT_CONFIGURED" };
            return;
          }
          if (!hasBearerSecret(ctx.get("authorization"), secret)) {
            ctx.status = 401;
            ctx.body = { error: "UNAUTHORIZED" };
            return;
          }
          const body = ctx.request.body ?? {};
          const products = Array.isArray(body.products)
            ? body.products.slice(0, MAX_BODY_PRODUCTS + 1)
            : undefined;
          const { scope, state } = await publishCatalog(strapi, {
            all: body.all === true || !products,
            products,
          });
          ctx.body = { scope, state };
        },
        config: { auth: false },
      },
    ],
  });
};

module.exports = { hasBearerSecret, registerStorefrontCatalogRoutes };
