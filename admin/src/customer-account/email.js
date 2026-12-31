"use strict";

const { createHmac, randomBytes, randomInt, timingSafeEqual } = require("node:crypto");
const { AccountError, CHALLENGE } = require("./types");
const translations = { uk: require("./translations/uk.json"), ru: require("./translations/ru.json") };
const TTL = 15 * 60_000;

const fingerprint = (strapi, ...values) =>
  createHmac("sha256", strapi.config.get("customer-account.secret")).update(JSON.stringify(values)).digest("hex");

const sendMail = async (strapi, locale, to, purpose, code) => {
  const messages = translations[locale];
  const text = code ? [code, messages.instructions].join("\n\n") : messages.notice;
  try {
    await strapi.plugin("email").service("email").send({
      from: strapi.config.get("customer-account.from"), to, subject: messages[purpose], text,
    });
  } catch {
    strapi.log.warn("Customer email delivery failed");
  }
};

const requestSlot = (strapi, email, purpose) => fingerprint(strapi, "challenge", email, purpose);
const challengeFor = (strapi, requestId) => strapi.db.query(CHALLENGE).findOne({ where: { requestId } });

async function issueChallenge(strapi, { email, purpose, userId, binding }, previous) {
  const requestId = randomBytes(32).toString("hex");
  const code = String(randomInt(100_000_000)).padStart(8, "0");
  const sentAt = Date.now();
  const data = {
    requestId, email, purpose, binding, userId, slot: requestSlot(strapi, email, purpose),
    codeDigest: fingerprint(strapi, email, purpose, requestId, code), attempts: 0, sentAt, expiresAt: sentAt + TTL,
  };
  const challenges = strapi.db.query(CHALLENGE);
  // Revocation can delete the previous slot while issuance waits for the user lock.
  const updated = previous && await challenges.updateMany({ where: { slot: data.slot }, data });
  if (!updated?.count) await challenges.create({ data });
  return { requestId, email, purpose, code: userId ? code : null };
}

function checkCooldown(challenge) {
  if (challenge && Number(challenge.sentAt) + 60_000 > Date.now()) throw new AccountError(429, "RATE_LIMITED");
}

async function consumeChallenge(strapi, challenge, { code }, binding) {
  if (!challenge || challenge.attempts >= 5 || Number(challenge.expiresAt) <= Date.now()) return false;
  const { email, purpose, requestId, codeDigest } = challenge;
  const actual = fingerprint(strapi, email, purpose, requestId, code);
  const valid = timingSafeEqual(Buffer.from(actual), Buffer.from(codeDigest)) &&
    challenge.userId && challenge.binding === binding;
  if (valid) await strapi.db.query(CHALLENGE).delete({ where: { id: challenge.id } });
  else await strapi.db.query(CHALLENGE).update({
    where: { id: challenge.id }, data: { attempts: challenge.attempts + 1 },
  });
  return Boolean(valid);
}

module.exports = { challengeFor, checkCooldown, consumeChallenge, fingerprint, issueChallenge, requestSlot, sendMail };
