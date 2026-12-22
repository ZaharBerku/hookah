"use strict";

const { timingSafeEqual } = require("node:crypto");
const { pushConfig } = require("./push");
const { checkTracking } = require("./scheduler");

const latestHint = (history) => {
  if (!Array.isArray(history)) return null;
  let latest;
  let latestTime = -Infinity;
  for (const entry of history) {
    if (typeof entry?.date !== "string") continue;
    const time = Date.parse(entry.date);
    if (time > latestTime || (time === latestTime && entry.date > latest.date)) {
      latestTime = time;
      latest = entry;
    }
  }
  const code = latest?.code;
  return typeof code === "string" || Number.isInteger(code) ? String(code) : null;
};

const registerOrderTrackingRoutes = (strapi) => {
  strapi.server.routes({
    type: "content-api",
    routes: [{
      method: "POST",
      path: "/order-tracking/webhook",
      config: { auth: false },
      handler: (ctx) => {
        ctx.set("Cache-Control", "no-store");
        const config = pushConfig(strapi);
        if (!config.enabled) {
          ctx.status = 503;
          ctx.body = { error: "NOT_CONFIGURED" };
          return;
        }
        const given = Buffer.from(ctx.get("x-np-key") ?? "");
        const expected = Buffer.from(config.secret);
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
          ctx.status = 401;
          ctx.body = { error: "UNAUTHORIZED" };
          return;
        }
        ctx.status = 200;
        ctx.body = { ok: true };
        const body = ctx.request.body;
        const ttn = body?.number;
        if (typeof ttn === "string" && /^[1-9]\d{13}$/.test(ttn)) {
          checkTracking(strapi, { ttn, hint: latestHint(body.history_tracking) });
        }
      },
    }],
  });
};

module.exports = { registerOrderTrackingRoutes };
