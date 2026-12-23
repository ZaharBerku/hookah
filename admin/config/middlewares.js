module.exports = [
  "strapi::logger",
  "strapi::errors",
  "global::request-gate",
  {
    name: "strapi::security",
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          "connect-src": ["'self'", "https:"],
          "img-src": [
            "'self'",
            "data:",
            "blob:",
            "dl.airtable.com",
            `${process.env.AWS_BUCKET}.s3.${process.env.AWS_REGION}.amazonaws.com`,
          ],
          "media-src": [
            "'self'",
            "data:",
            "blob:",
            "dl.airtable.com",
            `${process.env.AWS_BUCKET}.s3.${process.env.AWS_REGION}.amazonaws.com`,
          ],
          upgradeInsecureRequests: null,
        },
      },
    },
  },
  "strapi::cors",
  "strapi::query",
  {
    name: "strapi::body",
    config: {
      onError(error, ctx) {
        // The strict JSON parser rejects scalars before the webhook can authenticate and ignore them.
        if (ctx.method !== "POST" || ctx.path !== "/api/order-tracking/webhook" ||
          !(error instanceof SyntaxError) || error.status !== 400) throw error;
        ctx.request.body = {};
      },
    },
  },
  "global::catalog-flights",
  "global::catalog-reads",
  "strapi::session",
  "strapi::favicon",
  "strapi::public",
];
