"use strict";

const { timingSafeEqual } = require("node:crypto");
const { readOrderTelegramConfig } = require("../order-telegram/settings");
const { pushConfig } = require("../order-tracking/push");
const { WEBHOOK_HEADERS } = require("./request-gate");

/** The secret of each webhook in WEBHOOK_HEADERS, null while the webhook is not configured. */
const SECRET_READERS = {
  "/api/order-telegram/webhook": (strapi) => {
    const { ready, webhookSecret } = readOrderTelegramConfig(strapi);
    return ready ? webhookSecret : null;
  },
  "/api/order-tracking/webhook": (strapi) => {
    const { enabled, secret } = pushConfig(strapi);
    return enabled ? secret : null;
  },
};

function secretMatches(received, expected) {
  if (typeof received !== "string" || !expected) return false;
  const given = Buffer.from(received);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** "match", "mismatch" or "unconfigured", by the same settings and comparison the webhook's handler uses. */
function webhookVerdict(strapi, route, headers) {
  const secret = SECRET_READERS[route](strapi);
  if (secret === null) return "unconfigured";
  return secretMatches(headers[WEBHOOK_HEADERS.get(route)], secret) ? "match" : "mismatch";
}

module.exports = { secretMatches, webhookVerdict };
