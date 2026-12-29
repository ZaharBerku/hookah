module.exports = ({ env }) => ({
  mode: env("ORDER_TRACKING_MODE", "off"),
  apiKey: env("ORDER_TRACKING_NOVA_API_KEY", ""),
  verified: env("ORDER_TRACKING_VERIFIED", "") === "own-and-partner",
  webhookSecret: env("ORDER_TRACKING_WEBHOOK_SECRET", ""),
});
