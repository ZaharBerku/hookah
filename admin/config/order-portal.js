"use strict";

module.exports = ({ env }) => ({
  enabled: env.bool("ORDER_PORTAL_ENABLED", false),
  indexSecret: env("CUSTOMER_ORDER_INDEX_SECRET", ""),
  keyVersion: env.int("CUSTOMER_ORDER_INDEX_VERSION", 1),
});
