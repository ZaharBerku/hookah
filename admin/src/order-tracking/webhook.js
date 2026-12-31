"use strict";

const { withOrderAccess } = require("../order-portal/types");
const { WEBHOOK_HEADERS } = require("../net/request-gate");
const { secretMatches } = require("../net/webhook-secrets");
const { pushConfig, recordNotification } = require("./push");
const { checkTracking } = require("./scheduler");

const SECRET_HEADER = WEBHOOK_HEADERS.get("/api/order-tracking/webhook");
const conflicting = Symbol("conflicting");

const latestHint = (history) => {
  if (!Array.isArray(history)) return {};
  let latestTime = -Infinity;
  let latestFraction = "";
  let hint = null;
  for (const entry of history) {
    if (typeof entry?.date !== "string") continue;
    const time = Date.parse(entry.date);
    if (!Number.isFinite(time) || time < latestTime) continue;
    // Date.parse truncates the carrier's timestamps to milliseconds.
    const fraction = (entry.date.match(/\.(\d{1,6})/)?.[1] ?? "").padEnd(6, "0");
    const code = typeof entry.code === "string" || Number.isInteger(entry.code) ? String(entry.code) : null;
    if (time > latestTime || fraction > latestFraction) {
      latestTime = time;
      latestFraction = fraction;
      hint = code;
    } else if (fraction === latestFraction && code !== null) {
      hint = hint === null || hint === code ? code : conflicting;
    }
  }
  return { hint, at: Math.floor(latestTime / 1000) * 1_000_000 + Number(latestFraction) };
};

const registerOrderTrackingRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [{
      method: "POST",
      path: "/order-tracking/webhook",
      config: { auth: false },
      handler: async (ctx) => {
        ctx.set("Cache-Control", "no-store");
        const config = pushConfig(strapi);
        if (!config.enabled) {
          ctx.status = 503;
          ctx.body = { error: "NOT_CONFIGURED" };
          return;
        }
        if (!secretMatches(ctx.get(SECRET_HEADER), config.secret)) {
          ctx.status = 401;
          ctx.body = { error: "UNAUTHORIZED" };
          return;
        }
        const body = ctx.request.body;
        const ttn = body?.number;
        if (typeof ttn === "string" && /^[1-9]\d{13}$/.test(ttn)) {
          const { hint = null, at } = latestHint(body.history_tracking);
          const saved = await recordNotification(strapi, ttn, { code: typeof hint === "string" ? hint : "", at })
            .then(() => true, () => false);
          withOrderAccess(() => checkTracking(strapi, { ttn, hint }));
          if (!saved) {
            strapi.log.warn("Tracking notification was not saved");
            ctx.status = 503;
            ctx.body = { error: "UNAVAILABLE" };
            return;
          }
        }
        ctx.status = 200;
        ctx.body = { ok: true };
      },
    }],
  });
};

module.exports = { registerOrderTrackingRoutes };
