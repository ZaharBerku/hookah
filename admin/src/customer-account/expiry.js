"use strict";

const { CHALLENGE, LIMIT, PENDING, SESSION, USER, enabled } = require("./types");
const { lockEmail } = require("./limits");

async function purgeExpired(strapi) {
  const expired = { expiresAt: { $lte: Date.now() } };
  for (const uid of [LIMIT, SESSION]) {
    await strapi.db.query(uid).deleteMany({ where: expired });
  }
  const challenges = strapi.db.query(CHALLENGE);
  const stale = await challenges.findMany({ where: expired, select: ["requestId", "email"], limit: 500 });
  for (const { requestId, email } of stale) {
    await strapi.db.transaction(async ({ trx }) => {
      await lockEmail(trx, email);
      const old = await challenges.delete({ where: { requestId, ...expired } });
      if (old?.purpose !== "register" || !old.userId) return;
      const pending = { id: old.userId, confirmed: false, provider: PENDING, email };
      if (!await challenges.count({ where: { userId: old.userId, purpose: "register" } })) {
        await strapi.db.query(USER).delete({ where: pending });
      }
    });
  }
}

function scheduleExpiry(strapi) {
  if (!enabled(strapi)) return;
  strapi.cron.add({
    customerAuthExpiry: {
      task: () => purgeExpired(strapi).catch(() => strapi.log.warn("Customer credential cleanup deferred")),
      options: { rule: "*/5 * * * *" },
    },
  });
}

module.exports = { purgeExpired, scheduleExpiry };
