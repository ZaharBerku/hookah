module.exports = ({ env }) => {
  const jwtSecret = env("JWT_SECRET");
  if (!jwtSecret && env("NODE_ENV") === "production") {
    throw new Error("JWT_SECRET is required when NODE_ENV=production");
  }

  return {
    upload: {
      config: {
        provider: "aws-s3",
        providerOptions: {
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
      },
    },
    graphql: {
      config: {
        endpoint: "/graphql",
        shadowCRUD: true,
        v4CompatibilityMode: true,
        landingPage: env.bool("GRAPHQL_LANDING_PAGE", false),
        depthLimit: 15,
        maxLimit: 250,
        apolloServer: {
          introspection: env.bool("GRAPHQL_INTROSPECTION", false),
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
