"use strict";

const { CHALLENGE, LIMIT, PENDING, QUOTE, SESSION, USER } = require("./types");
const { ATTEMPT, SESSION: GUEST_SESSION } = require("../order-portal/types");
const { lockEmail } = require("./limits");

async function purgeExpired(strapi) {
  const expired = { expiresAt: { $lte: Date.now() } };
  // Keep proof of an unused checkout for a day after its submission window closes.
  await strapi.db.query(ATTEMPT).deleteMany({ where: { expiresAt: { $lte: Date.now() - 86400000 } } });
  for (const uid of [LIMIT, SESSION, GUEST_SESSION, QUOTE]) {
    await strapi.db.query(uid).deleteMany({ where: expired });
  }
  const challenges = strapi.db.query(CHALLENGE);
  const stale = await challenges.findMany({ where: expired, select: ["requestId", "email"], limit: 500 });
  for (const { requestId, email } of stale) {
    await strapi.db.transaction(async ({ trx }) => {
      await lockEmail(trx, email);
      const old = await challenges.delete({ where: { requestId, ...expired } });
      if (old?.purpose !== "register" || !old.userId) return;
      const pending = { id: old.userId, confirmed: false, provider: PENDING, email, customerLogin: email };
      if (!await challenges.count({ where: { userId: old.userId, purpose: "register" } })) {
        await strapi.db.query(USER).delete({ where: pending });
      }
    });
  }
}

function scheduleExpiry(strapi) {
  strapi.cron.add({
    customerAuthExpiry: {
      task: () => purgeExpired(strapi).catch(() => strapi.log.warn("Customer credential cleanup deferred")),
      options: { rule: "*/5 * * * *" },
    },
  });
}

module.exports = { purgeExpired, scheduleExpiry };
