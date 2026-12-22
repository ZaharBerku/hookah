module.exports = ({ env }) => ({
  activeIndex: env("ORDER_TELEGRAM_ACTIVE_INDEX", "false") === "true",
  pinOrders: env("ORDER_TELEGRAM_PIN_ORDERS", "false") === "true",
  botToken: env("ORDER_TELEGRAM_BOT_TOKEN", ""),
  webhookSecret: env("ORDER_TELEGRAM_WEBHOOK_SECRET", ""),
  channelId: env("ORDER_TELEGRAM_CHANNEL_ID", ""),
  groupId: env("ORDER_TELEGRAM_GROUP_ID", ""),
  publicUrl: env("ORDER_TELEGRAM_PUBLIC_URL", ""),
  timeoutMs: env.int("ORDER_TELEGRAM_TIMEOUT_MS", 10 * 1000),
});
