module.exports = ({ env }) => ({
  revalidateUrl: env("STOREFRONT_REVALIDATE_URL", ""),
  revalidateSecret: env("STOREFRONT_REVALIDATE_SECRET", ""),
  revalidateTimeoutMs: env.int("STOREFRONT_REVALIDATE_TIMEOUT_MS", 8000),
  siteUrl: env("STOREFRONT_SITE_URL", "https://hookahstore.com.ua"),
});
