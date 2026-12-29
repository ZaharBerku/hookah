"use strict";

module.exports = ({ env }) => ({
  enabled: env.bool("CUSTOMER_ACCOUNT_ENABLED", false),
  secret: env("CUSTOMER_ACCOUNT_SECRET", ""),
  from: env("CUSTOMER_EMAIL_FROM", ""),
});
