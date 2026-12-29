const { catalogExecution } = require("../src/storefront/catalog-execution");
const {
  MAX_GRAPHQL_DEPTH,
  MAX_GRAPHQL_TOKENS,
  graphqlCostRule,
  graphqlGuard,
} = require("../src/storefront/graphql-limits");
const { parseFailure } = require("../src/net/body-limits");
const { PARSER_LIMIT } = require("../src/net/request-gate");
const { BREAKPOINTS } = require("../src/media/image-sizes");
const { MAX_INPUT_PIXELS } = require("../src/media/image-limits");

module.exports = ({ env }) => {
  const jwtSecret = env("JWT_SECRET");
  if (!jwtSecret && env("NODE_ENV") === "production") {
    throw new Error("JWT_SECRET is required when NODE_ENV=production");
  }

  const rootPath = (env("AWS_ROOT_PATH") || "").replace(/^\/+|\/+$/g, "");

  return {
    upload: {
      config: {
        provider: "aws-s3",
        providerOptions: {
          ...(rootPath ? { rootPath } : {}),
          s3Options: {
            credentials: {
              accessKeyId: env("AWS_ACCESS_KEY_ID"),
              secretAccessKey: env("AWS_ACCESS_SECRET"),
            },
            region: env("AWS_REGION"),
            params: {
              ACL: env("AWS_ACL", "public-read"),
              signedUrlExpires: env("AWS_SIGNED_URL_EXPIRES", 15 * 60),
              Bucket: env("AWS_BUCKET"),
            },
          },
        },
        actionOptions: {
          upload: {},
          uploadStream: {},
          delete: {},
        },
        security: {
          allowedTypes: ["image/*"],
        },
        breakpoints: BREAKPOINTS,
        // One libvips thread and no cache: image work shares 1 vCPU and 2 GB with the CMS.
        sharp: { concurrency: 1, cache: false, limitInputPixels: MAX_INPUT_PIXELS },
      },
    },
    graphql: {
      config: {
        endpoint: "/graphql",
        shadowCRUD: true,
        v4CompatibilityMode: true,
        landingPage: env.bool("GRAPHQL_LANDING_PAGE", false),
        depthLimit: MAX_GRAPHQL_DEPTH,
        maxLimit: 250,
        apolloServer: {
          introspection: env.bool("GRAPHQL_INTROSPECTION", false),
          plugins: [graphqlGuard, catalogExecution],
          parseOptions: { maxTokens: MAX_GRAPHQL_TOKENS },
          validationRules: [graphqlCostRule()],
          // Apollo reads /graphql with a parser of its own, not with strapi::body.
          bodyParserConfig: {
            jsonLimit: PARSER_LIMIT,
            onerror(error) {
              throw parseFailure(error);
            },
          },
        },
      },
    },
    "users-permissions": {
      config: {
        jwtSecret,
      },
    },
  };
};
