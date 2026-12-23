const { parseFailure, refuseExtraFiles } = require("../src/net/body-limits");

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
      jsonLimit: "256kb",
      formLimit: "256kb",
      textLimit: "256kb",
      formidable: {
        maxFileSize: 15 * 1024 * 1024,
        maxFiles: 10,
        maxFieldsSize: 256 * 1024,
        onFileBegin: refuseExtraFiles,
      },
      onError(error, ctx) {
        // The strict JSON parser rejects scalars before the webhook can authenticate and ignore them.
        if (ctx.method !== "POST" || ctx.path !== "/api/order-tracking/webhook" ||
          !(error instanceof SyntaxError) || error.status !== 400) throw parseFailure(error);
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
