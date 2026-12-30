/** @type {import('next').NextConfig} */
import createNextIntlPlugin from "next-intl/plugin";
import { fileURLToPath } from "node:url";

import { legacyRedirects } from "./redirects.mjs";

const withNextIntl = createNextIntlPlugin();

const nextConfig = {
  reactStrictMode: false,
  webpack(config) {
    const fileLoaderRule = config.module.rules.find((rule) =>
      rule.test?.test?.(".svg")
    );
    config.module.rules.push(
      {
        ...fileLoaderRule,
        test: /\.svg$/i,
        resourceQuery: /url/ // *.svg?url
      },
      // Convert all other *.svg imports to React components
      {
        test: /\.svg$/i,
        issuer: fileLoaderRule.issuer,
        resourceQuery: { not: [...fileLoaderRule.resourceQuery.not, /url/] },
        use: ["@svgr/webpack"]
      }
    );

    fileLoaderRule.exclude = /\.svg$/i;

    config.module.rules.push({ test: /\.html$/, type: "asset/source" });

    config.module.rules.push({
      test: /\.inline-css$/,
      use: [
        fileURLToPath(
          new URL("./scripts/inline-css-loader.cjs", import.meta.url)
        )
      ]
    });

    return config;
  },
  images: {
    unoptimized: true,
    domains: [
      "strapi-hookah-images.s3.us-east-1.amazonaws.com",
      "d2l5za98n7intq.cloudfront.net"
    ]
  },
  async headers() {
    return [
      {
        source: "/fonts/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" }
        ]
      }
    ];
  },
  async redirects() {
    return legacyRedirects;
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://eu-assets.i.posthog.com/static/:path*"
      },
      {
        source: "/ingest/:path*",
        destination: "https://eu.i.posthog.com/:path*"
      }
    ];
  }
};

export default withNextIntl(nextConfig);
