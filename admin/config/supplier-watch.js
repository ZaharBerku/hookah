const isProduction = (env) => env("NODE_ENV") === "production";

const schedulerEnabledIn = (env) => env.bool("SUPPLIER_WATCH_SCHEDULER", isProduction(env));

module.exports = ({ env }) => ({
  schedulerEnabled: schedulerEnabledIn(env),
  schedulerTickMs: env.int("SUPPLIER_WATCH_TICK_MS", 5 * 60 * 1000),
  schedulerStartDelayMs: env.int("SUPPLIER_WATCH_START_DELAY_MS", 60 * 1000),
  failedRetryMs: env.int("SUPPLIER_WATCH_FAILED_RETRY_MS", 24 * 60 * 60 * 1000),
  shutdownWaitMs: env.int("SUPPLIER_WATCH_SHUTDOWN_WAIT_MS", 10 * 1000),
  telegramBotToken: env("TELEGRAM_BOT_TOKEN", ""),
  telegramTimeoutMs: env.int("SUPPLIER_WATCH_TELEGRAM_TIMEOUT_MS", 10 * 1000),
  commandsEnabled: env.bool("SUPPLIER_WATCH_COMMANDS", isProduction(env) || schedulerEnabledIn(env)),
  commandPollMs: env.int("SUPPLIER_WATCH_COMMAND_POLL_MS", 30 * 1000),
  commandCooldownMs: env.int("SUPPLIER_WATCH_COMMAND_COOLDOWN_MS", 15 * 60 * 1000),
});
