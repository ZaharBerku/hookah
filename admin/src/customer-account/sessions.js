"use strict";

const { randomUUID } = require("node:crypto");
const { AccountError, CUSTOMER, USER, SESSION, CHALLENGE, enabled } = require("./types");

const LIFETIME = 30 * 24 * 60 * 60_000;
const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

const lockUser = async (strapi, trx, userId) => {
  await trx(strapi.db.metadata.get(USER).tableName).where({ id: userId }).forUpdate().first("id");
  return strapi.db.query(USER).findOne({ where: { id: userId } });
};

const readSession = (strapi, sessionDigest, db = strapi.db.connection, lock = false) => {
  const table = (uid) => strapi.db.metadata.get(uid).tableName;
  const query = db({ s: table(SESSION) })
    .join({ u: table(USER) }, "u.id", "s.user_id")
    .join({ c: table(CUSTOMER) }, "c.user_id", "s.user_id")
    .where({ "s.session_digest": sessionDigest, "u.confirmed": true, "u.blocked": false })
    .where("s.expires_at", ">", Date.now())
    .first({ customerId: "c.customer_id", sessionVersion: "s.session_version", userId: "u.id" });
  return lock ? query.forUpdate("s") : query;
};

async function resolveCustomer(strapi, sessionDigest) {
  if (!enabled(strapi) || !isDigest(sessionDigest)) return null;
  const session = await readSession(strapi, sessionDigest);
  return session ? { customerId: session.customerId, sessionVersion: session.sessionVersion } : null;
}

// Lock the user before the session, then the challenge, in every authenticated write.
async function requireSession(strapi, trx, sessionDigest) {
  const session = isDigest(sessionDigest) && await readSession(strapi, sessionDigest, trx);
  const user = session && await lockUser(strapi, trx, session.userId);
  const current = user && await readSession(strapi, sessionDigest, trx, true);
  if (!current || current.sessionVersion !== session.sessionVersion) throw new AccountError(401, "SIGNED_OUT");
  return { user, customerId: current.customerId, sessionVersion: current.sessionVersion };
}

const revokeSession = async (strapi, sessionDigest) => {
  if (!isDigest(sessionDigest)) return;
  await strapi.db.query(SESSION).deleteMany({ where: { sessionDigest } });
  await strapi.db.query(CHALLENGE).deleteMany({ where: { purpose: "changeEmail", binding: sessionDigest } });
};

const revokeAll = async (strapi, userId) => {
  await strapi.db.query(SESSION).deleteMany({ where: { userId } });
  await strapi.db.query(CHALLENGE).deleteMany({ where: { userId } });
};

async function issueSession(strapi, userId, { sessionDigest, newSessionDigest }) {
  if (!isDigest(newSessionDigest) || newSessionDigest === sessionDigest) throw new AccountError(400, "INVALID_INPUT");
  await revokeSession(strapi, sessionDigest);
  await strapi.db.query(SESSION).create({
    data: { sessionDigest: newSessionDigest, userId, sessionVersion: randomUUID(), expiresAt: Date.now() + LIFETIME },
  });
  return { authenticated: true };
}

function revokeBlockedSessions(strapi) {
  const identify = async (event) => {
    if (event.params.data.blocked !== true && event.params.data.confirmed !== false) return;
    event.state.users = await strapi.db.query(USER).findMany({ select: ["id"], where: event.params.where });
  };
  const revoke = async (event) => {
    for (const { id } of event.state.users ?? []) await revokeAll(strapi, id);
  };
  strapi.db.lifecycles.subscribe({
    models: [USER],
    beforeUpdate: identify, afterUpdate: revoke, beforeUpdateMany: identify, afterUpdateMany: revoke,
  });
}

module.exports = {
  isDigest, issueSession, lockUser, readSession, requireSession, resolveCustomer,
  revokeAll, revokeBlockedSessions, revokeSession,
};
