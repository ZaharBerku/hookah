"use strict";

const { timingSafeEqual } = require("node:crypto");
const { readOrderTelegramConfig } = require("../order-telegram/settings");
const { pushConfig } = require("../order-tracking/push");

/** By route: the header that carries the secret and the secret itself, null while the webhook is not configured. */
const WEBHOOKS = {
  "/api/order-telegram/webhook": {
    header: "x-telegram-bot-api-secret-token",
    readSecret: (strapi) => {
      const { ready, webhookSecret } = readOrderTelegramConfig(strapi);
      return ready ? webhookSecret : null;
    },
  },
  "/api/order-tracking/webhook": {
    header: "x-np-key",
    readSecret: (strapi) => {
      const { enabled, secret } = pushConfig(strapi);
      return enabled ? secret : null;
    },
  },
};

function secretMatches(received, expected) {
  if (typeof received !== "string") return false;
  const given = Buffer.from(received);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** "match", "mismatch" or "unconfigured", by the same settings and comparison the webhook's handler uses. */
function webhookVerdict(strapi, route, headers) {
  const { header, readSecret } = WEBHOOKS[route];
  const secret = readSecret(strapi);
  if (secret === null) return "unconfigured";
  return secretMatches(headers[header], secret) ? "match" : "mismatch";
}

module.exports = { secretMatches, webhookVerdict };
