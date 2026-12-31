"use strict";

module.exports = ({ env }) => ({
  enabled: env.bool("CUSTOMER_ACCOUNT_ENABLED", false),
  claimsEnabled: env.bool("CUSTOMER_HISTORY_CLAIMS_ENABLED", false),
  percentEnabled: env.bool("CUSTOMER_PERCENT_ENABLED", false),
  atCostEnabled: env.bool("CUSTOMER_AT_COST_ENABLED", false),
  pilotIds: env("CUSTOMER_PILOT_IDS")?.split(",").map((id) => id.trim().toLowerCase()),
  secret: env("CUSTOMER_ACCOUNT_SECRET", ""),
  from: env("CUSTOMER_EMAIL_FROM", ""),
});
