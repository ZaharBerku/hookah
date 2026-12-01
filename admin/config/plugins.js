module.exports = ({ env }) => ({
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
    },
  },
  graphql: {
    config: {
      endpoint: "/graphql",
      shadowCRUD: true,
      v4CompatibilityMode: true,
      landingPage: env.bool("GRAPHQL_LANDING_PAGE", false),
      depthLimit: 15,
      apolloServer: {
        introspection: env.bool("GRAPHQL_INTROSPECTION", false),
      },
    },
  },
  "users-permissions": {
    config: {
      jwtSecret: env("JWT_SECRET", "your-generated-jwt-secret"),
    },
  },
});
