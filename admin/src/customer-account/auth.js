"use strict";

const { randomBytes, randomUUID } = require("node:crypto");
const { yup } = require("@strapi/utils");
const { AccountError, CHALLENGE, CUSTOMER, USER, PENDING } = require("./types");
const { challengeFor, checkCooldown, consumeChallenge, issueChallenge, requestSlot, sendMail } = require("./email");
const { limitAddress, limitIp, lockEmail } = require("./limits");
const { isDigest, issueSession, lockUser, readSession, requireSession, revokeAll, revokeSession } = require("./sessions");
const passwords = require("./translations/passwords.json");

const invalidCode = () => new AccountError(400, "INVALID_CODE");
const invalidLogin = () => new AccountError(401, "INVALID_CREDENTIALS");
const signedOut = { authenticated: false };
const userService = (strapi) => strapi.plugin("users-permissions").service("user");
const fallbackPasswords = new WeakMap();
const emailSchema = yup.string().email().min(6).max(254).required();

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!emailSchema.isValidSync(email) || !email.split("@")[1].includes(".")) throw new AccountError(400, "INVALID_EMAIL");
  return email;
}

const fitsBcrypt = (value) => typeof value === "string" && value.isWellFormed() &&
  !value.includes("\0") && Buffer.byteLength(value) <= 72;

const sequences = [...passwords.sequences, "1234567890".repeat(8)];

function checkPassword(value) {
  if (!fitsBcrypt(value) || [...value].length < 15) throw new AccountError(400, "WEAK_PASSWORD");
  const plain = value.normalize("NFKC").toLowerCase().replace(/\s/gu, "");
  const stem = plain.replace(/@/g, "a").replace(/[^\p{L}\p{N}]/gu, "").replace(/\p{N}+$/u, "");
  const chars = [...plain];
  const reversed = [...chars].reverse().join("");
  const nearRepeat = chars.slice(0, 2).some((char) => chars.filter((other) => other !== char).length <= 1);
  if (!plain || nearRepeat || /^(.{1,12})\1+$/u.test(plain) ||
    sequences.some((sequence) => sequence.includes(plain) || sequence.includes(reversed)) ||
    passwords.words.some((word) => stem === word || stem === word + word)) {
    throw new AccountError(400, "WEAK_PASSWORD");
  }
}

const findUser = async (strapi, email) => {
  const matches = strapi.db.getConnection(strapi.db.metadata.get(USER).tableName)
    .select("id")
    .where({ customer_login: email })
    .orWhereRaw("lower(trim(email)) = ? or lower(trim(username)) = ?", [email, email]);
  const users = await strapi.db.query(USER).findMany({
    where: { id: { $in: matches } }, limit: 2,
  });
  return users.length === 0 ? null : users.length === 1 ? users[0] : false;
};

const loginFields = (email) => ({ email, username: email, customerLogin: email });
const managed = (user, email) => user && user.customerLogin === email && user.email === email && user.username === email;
const active = (user, email) => managed(user, email) &&
  user.provider === "local" && user.confirmed && !user.blocked;

async function verifyPassword(strapi, user, password) {
  const service = userService(strapi);
  if (!fallbackPasswords.has(strapi)) {
    fallbackPasswords.set(strapi, service.ensureHashedPasswords({ password: randomBytes(32).toString("hex") }));
  }
  const fallback = await fallbackPasswords.get(strapi);
  if (!fitsBcrypt(password) || !await service.validatePassword(password, user?.password || fallback.password) ||
    !user?.password) throw invalidLogin();
}

async function login(strapi, input, context) {
  const email = normalizeEmail(input.email);
  await limitAddress(strapi, "password", email);
  const candidate = await findUser(strapi, email);
  await verifyPassword(strapi, candidate, input.password);
  if (!active(candidate, email)) throw invalidLogin();
  return strapi.db.transaction(async ({ trx }) => {
    const user = await lockUser(strapi, trx, candidate.id);
    if (!active(user, email) || user.password !== candidate.password ||
      !await strapi.db.query(CUSTOMER).findOne({ where: { userId: user.id } })) throw invalidLogin();
    return issueSession(strapi, user.id, context);
  });
}

async function reauthenticate(strapi, sessionDigest, password) {
  const session = isDigest(sessionDigest) && await readSession(strapi, sessionDigest);
  if (!session) throw new AccountError(401, "SIGNED_OUT");
  const user = await strapi.db.query(USER).findOne({ where: { id: session.userId } });
  if (!user) throw new AccountError(401, "SIGNED_OUT");
  await limitAddress(strapi, "password", user.email);
  await verifyPassword(strapi, user, password);
  return user;
}

async function pendingUser(strapi, current, email, password) {
  const service = userService(strapi);
  if (current === null) {
    const role = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "authenticated" } });
    return service.add({
      ...loginFields(email), password, role: role.id, provider: PENDING, blocked: false, confirmed: false,
    });
  }
  if (managed(current, email) && current.provider === PENDING && !current.blocked && !current.confirmed) {
    return service.edit(current.id, { password });
  }
  // A duplicate signup costs a password check too, without changing the existing account.
  await verifyPassword(strapi, current, password).catch((error) => {
    if (!(error instanceof AccountError)) throw error;
  });
  return null;
}

async function initiate(strapi, purpose, input, context) {
  const { registrationDigest, sessionDigest } = context;
  const email = normalizeEmail(input.email);
  if (purpose === "register") {
    checkPassword(input.password);
    if (!isDigest(registrationDigest)) throw new AccountError(400, "INVALID_INPUT");
  }
  const owner = purpose === "changeEmail" && await reauthenticate(strapi, sessionDigest, input.password);
  await limitAddress(strapi, "mail", email);
  return strapi.db.transaction(async ({ trx }) => {
    await lockEmail(trx, email);
    const where = { slot: requestSlot(strapi, email, purpose) };
    const challenges = strapi.db.query(CHALLENGE);
    const previous = await challenges.findOne({ where });
    checkCooldown(previous);
    const current = await findUser(strapi, email);
    let userId = null;
    let binding = null;
    if (purpose === "register") {
      const pending = await pendingUser(strapi, current, email, input.password);
      userId = pending?.id ?? null;
      binding = registrationDigest;
    } else if (purpose === "forgot" && active(current, email)) {
      const user = await lockUser(strapi, trx, current.id);
      if (active(user, email) && await strapi.db.query(CUSTOMER).findOne({ where: { userId: user.id } })) userId = user.id;
    } else if (purpose === "changeEmail") {
      const { user } = await requireSession(strapi, trx, sessionDigest);
      if (owner.password !== user.password || owner.id !== user.id) throw invalidLogin();
      await challenges.deleteMany({ where: { purpose, userId: user.id, slot: { $ne: where.slot } } });
      userId = current === null ? user.id : null;
      binding = sessionDigest;
    }
    return issueChallenge(strapi, { email, purpose, userId, binding }, previous);
  });
}

const bindingFor = (purpose, context) => {
  if (purpose === "register") return context.registrationDigest;
  if (purpose === "changeEmail") return context.sessionDigest;
  return null;
};

/** Without the proof of its browser a registration can only be started again, so no attempt is spent on it. */
function checkRegistration({ purpose, binding }, { registrationDigest }) {
  if (purpose === "register" && binding !== registrationDigest) throw new AccountError(409, "REGISTRATION_LOST");
}

async function resend(strapi, { requestId }, context) {
  const original = await challengeFor(strapi, requestId);
  if (!original) throw invalidCode();
  checkRegistration(original, context);
  await limitAddress(strapi, "mail", original.email);
  return strapi.db.transaction(async ({ trx }) => {
    await lockEmail(trx, original.email);
    if (original.purpose === "changeEmail") await requireSession(strapi, trx, context.sessionDigest);
    else if (original.userId) await lockUser(strapi, trx, original.userId);
    const challenge = await challengeFor(strapi, requestId);
    if (!challenge || challenge.binding !== bindingFor(challenge.purpose, context) ||
      Number(challenge.expiresAt) <= Date.now()) throw invalidCode();
    checkCooldown(challenge);
    return issueChallenge(strapi, challenge, challenge);
  });
}

const purposes = { confirm: "register", reset: "forgot", confirmEmailChange: "changeEmail" };

async function complete(strapi, action, input, context) {
  const purpose = purposes[action];
  if (action === "reset") checkPassword(input.password);
  const original = await challengeFor(strapi, input.requestId);
  if (!original || original.purpose !== purpose) throw invalidCode();
  checkRegistration(original, context);
  await limitAddress(strapi, "code", original.email);
  const result = await strapi.db.transaction(async ({ trx }) => {
    await lockEmail(trx, original.email);
    const user = original.userId && await lockUser(strapi, trx, original.userId);
    const challenge = await challengeFor(strapi, input.requestId);
    const actor = action === "confirmEmailChange" && challenge?.binding === context.sessionDigest &&
      await requireSession(strapi, trx, context.sessionDigest);
    // A rejected code must commit the attempt counter.
    if (!await consumeChallenge(strapi, challenge, input, bindingFor(purpose, context))) return null;
    if (!user || user.blocked) return null;
    const service = userService(strapi);
    if (action === "confirm") {
      if (user.provider !== PENDING || user.confirmed || !managed(user, original.email) ||
        (await findUser(strapi, original.email))?.id !== user.id) return null;
      await service.edit(user.id, { confirmed: true, provider: "local" });
      await strapi.db.query(CUSTOMER).create({ data: { userId: user.id, customerId: randomUUID() } });
      return issueSession(strapi, user.id, context);
    }
    if (!active(user, user.email)) return null;
    if (action === "reset") {
      if (user.email !== original.email || (await findUser(strapi, original.email))?.id !== user.id) return null;
      await service.edit(user.id, { password: input.password, resetPasswordToken: null });
    } else {
      if (!actor || actor.user.id !== user.id || await findUser(strapi, original.email) !== null) return null;
      await service.edit(user.id, loginFields(original.email));
    }
    await revokeAll(strapi, user.id);
    return { previous: user.email };
  });
  if (!result) throw invalidCode();
  if (action === "confirmEmailChange") void sendMail(strapi, context.locale, result.previous, "changed");
  return action === "confirm" ? result : signedOut;
}

async function endSession(strapi, action, input, { sessionDigest }, onClose) {
  if (action === "close" && input.consent !== true) throw new AccountError(400, "CONSENT_REQUIRED");
  const owner = action === "close" && await reauthenticate(strapi, sessionDigest, input.password);
  return strapi.db.transaction(async ({ trx }) => {
    if (action === "logout") {
      await revokeSession(strapi, sessionDigest);
      return signedOut;
    }
    const { user, customerId } = await requireSession(strapi, trx, sessionDigest);
    if (owner && (user.password !== owner.password || user.id !== owner.id)) throw invalidLogin();
    await revokeAll(strapi, user.id);
    if (action === "close") {
      await onClose({ strapi, trx, customerId });
      await userService(strapi).remove({ id: user.id });
    }
    return signedOut;
  });
}

async function runAuth(strapi, action, context, onClose) {
  const { input, ip, locale } = context;
  if (["logout", "logoutAll", "close"].includes(action)) {
    if (action === "close") await limitIp(strapi, "password", ip);
    return endSession(strapi, action, input, context, onClose);
  }
  if (action === "login") {
    await limitIp(strapi, "password", ip);
    return login(strapi, input, context);
  }
  if (Object.hasOwn(purposes, action)) {
    await limitIp(strapi, "code", ip);
    return complete(strapi, action, input, context);
  }
  await limitIp(strapi, "mail", ip);
  const delivery = action === "resend" ? await resend(strapi, input, context) : await initiate(strapi, action, input, context);
  if (delivery.code) void sendMail(strapi, locale, delivery.email, delivery.purpose, delivery.code);
  return { requestId: delivery.requestId };
}

module.exports = { runAuth };
