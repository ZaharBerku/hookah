const { parseFailure, refuseExtraFiles } = require("../src/net/body-limits");
const { BODY_LIMIT, PARSER_LIMIT, UPLOAD_LIMIT } = require("../src/net/request-gate");

module.exports = [
  "strapi::logger",
  "strapi::errors",
  "global::entry-guard",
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
      jsonLimit: PARSER_LIMIT,
      formLimit: PARSER_LIMIT,
      textLimit: PARSER_LIMIT,
      formidable: {
        maxFileSize: UPLOAD_LIMIT,
        maxFiles: 10,
        maxFieldsSize: BODY_LIMIT,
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
