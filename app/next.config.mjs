/** @type {import('next').NextConfig} */
import createNextIntlPlugin from "next-intl/plugin";

import { legacyRedirects } from "./redirects.mjs";

const withNextIntl = createNextIntlPlugin();

const nextConfig = {
  reactStrictMode: false,
  webpack(config, { isServer }) {
    if (isServer) {
      // GramJS pulls in store2 for StoreSession only; store2 reads localStorage on load.
      config.resolve.alias = { ...config.resolve.alias, store2: false };
    }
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

    return config;
  },
  images: {
    domains: [
      "strapi-hookah-images.s3.us-east-1.amazonaws.com",
      "d2l5za98n7intq.cloudfront.net"
    ]
  },
  async redirects() {
    return legacyRedirects;
  }
};

export default withNextIntl(nextConfig);
