"use strict";

const { hasBearerSecret } = require("../storefront/catalog-routes");
const { createAttemptLimiter } = require("./attempts");
const { createReview } = require("./create");
const { parseReviewInput } = require("./input");
const { sendReviewMessage } = require("./telegram");

const ANSWERS = {
  "product-not-found": [404, "PRODUCT_NOT_FOUND"],
  "too-many": [429, "TOO_MANY"],
  "no-order": [403, "NO_ORDER"],
  duplicate: [409, "DUPLICATE"],
};

const readSecret = (strapi) =>
  String(strapi.config.get("storefront.revalidateSecret", "") || "").trim();

const registerReviewRoutes = (strapi) => {
  const limiter = createAttemptLimiter();
  const notify = (review, product) => {
    sendReviewMessage(strapi, review, product).catch((error) =>
      strapi.log.error(`Review ${review.id} was not posted to Telegram: ${error?.message ?? error}`)
    );
  };
  strapi.server.routes({
    type: "content-api",
    routes: [
      {
        method: "POST",
        path: "/storefront/reviews",
        handler: async (ctx) => {
          ctx.set("Cache-Control", "no-store");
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
          const input = parseReviewInput(ctx.request.body);
          if (!input.ok) {
            ctx.status = 400;
            ctx.body = { error: "INVALID", fields: input.fields };
            return;
          }
          const result = await createReview(strapi, input.value, { limiter, notify });
          if (result.outcome === "created") {
            ctx.status = 201;
            ctx.body = { review: result.review };
            return;
          }
          const [status, error] = ANSWERS[result.outcome];
          ctx.status = status;
          ctx.body = { error };
        },
        config: { auth: false },
      },
    ],
  });
};

module.exports = { registerReviewRoutes };
