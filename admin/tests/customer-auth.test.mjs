import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { CUSTOMER, CHALLENGE, USER, credentials, customerApp, digest, password } from "./support/customer.mjs";

let app;
before(async () => { app = await customerApp("customer_auth"); });
beforeEach(async () => {
  await app.strapi.db.query("api::customer-auth-limit.customer-auth-limit").deleteMany({ where: {} });
});
after(async () => app?.stop());

test("email only signup requires the original browser, creates one canonical account and accepts Unicode", async () => {
  const { strapi, post, ok, register, login } = app;
  const email = "signup@example.test";
  const { registrationDigest, ...input } = await register(" Signup@EXAMPLE.test ");
  const challenge = await strapi.db.query(CHALLENGE).findOne({ where: { requestId: input.requestId } });
  assert.equal(Object.values(challenge).includes(input.code), false);
  assert.equal((await post("login", credentials(email), { newSessionDigest: digest() })).status, 401);
  assert.equal((await post("confirm", input, { registrationDigest: digest(), newSessionDigest: digest() })).status, 409);
  const context = { registrationDigest, newSessionDigest: digest() };
  assert.deepEqual(await ok("confirm", input, context), { authenticated: true });
  assert.equal((await post("confirm", input, context)).status, 400);
  const second = await ok("register", credentials(email), { registrationDigest: digest() });
  assert.deepEqual(Object.keys(second), ["requestId"]);
  const registeredUsers = await strapi.db.query(USER).findMany({ where: { email }, populate: ["role"] });
  assert.equal(registeredUsers.length, 1);
  const [user] = registeredUsers;
  assert.equal(user.username, email);
  assert.equal(user.customerLogin, email);
  assert.equal(user.role.type, "authenticated");
  assert.equal(user.confirmed, true);
  assert.equal(user.blocked, false);
  assert.equal(await strapi.plugin("users-permissions").service("user").validatePassword(password, user.password), true);
  const profile = await strapi.db.query(CUSTOMER).findOne({ where: { userId: user.id } });
  assert.equal(profile.phoneE164, null);
  assert.equal(profile.defaultDelivery, null);
  await login("SIGNUP@example.test");
});

test("one use reset ends all sessions and never signs the customer in", async () => {
  const { signup, login, ok, code, post, messages } = app;
  const email = "reset@example.test";
  const sessions = [await signup(email), await login(email)];
  const offset = messages.length;
  const known = await ok("forgot", { email });
  const anonymous = await ok("forgot", { email: "absent@example.test" });
  assert.deepEqual(Object.keys(anonymous), Object.keys(known));
  assert.equal(anonymous.requestId.length, known.requestId.length);
  const input = { ...known, code: await code(email, offset), password: "This is a second phrase 19!" };
  const pair = await Promise.all([post("reset", input), post("reset", input)]);
  assert.deepEqual(pair.map((item) => item.status).sort(), [200, 400]);
  assert.deepEqual(pair.find((item) => item.status === 200).body, { authenticated: false });
  for (const sessionDigest of sessions) {
    assert.equal((await post("changeEmail", credentials("fresh@example.test"), { sessionDigest })).status, 401);
  }
  const failed = await post("login", credentials(email), { newSessionDigest: digest() });
  const missing = await post("login", credentials("absent@example.test"), { newSessionDigest: digest() });
  assert.equal(failed.status, 401);
  assert.deepEqual(missing.body, failed.body);
  await login(email, input.password);
});

test("password policy applies to registration and reset without truncation", async () => {
  const { post, ok, signup, messages, code } = app;
  const email = "policy@example.test";
  const weak = ["a".repeat(16), "password12345678", "😀".repeat(14), "🫐".repeat(19), "qwertyuiop12345"];
  for (const password of weak) {
    const result = await post("register", { email, password }, { registrationDigest: digest() });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "WEAK_PASSWORD");
  }
  await signup(email);
  const offset = messages.length;
  const challenge = await ok("forgot", { email });
  const input = { ...challenge, code: await code(email, offset) };
  const result = await post("reset", { ...input, password: weak[1] });
  assert.equal(result.body.error, "WEAK_PASSWORD");
  await ok("reset", { ...input, password: "🐟🍋".repeat(8) + "12345678" });
  const login = await post("login", { email, password: "🐟🍋".repeat(8) + "12345678a" }, { newSessionDigest: digest() });
  assert.equal(login.status, 401);
});

test("local keyboard runs, common stems with digits and near-repeats are weak without rejecting passphrases", async () => {
  const { post, ok, code, login } = app;
  const weak = [
    "пароль123456789", "йцукенгшщзхїфівап", "парольпароль123", "dragon123456789",
    "111111111111112", "hookahstore.com.ua", "йцукенгшщзхъфывап", "HookahStore2026",
  ];
  const context = { registrationDigest: digest() };
  const responses = await Promise.all(weak.map((password, index) =>
    post("register", { email: "weak" + index + "@example.test", password }, context)));
  assert.deepEqual(responses.map(({ body }) => body.error), weak.map(() => "WEAK_PASSWORD"));
  for (const [index, phrase] of ["Пароль від моєї старої скрині", "🐉 dragon літає вночі 27"].entries()) {
    const email = "phrase" + index + "@example.test";
    const request = await ok("register", { email, password: phrase }, context);
    await ok("confirm", { ...request, code: await code(email) }, { ...context, newSessionDigest: digest() });
    await login(email, phrase);
  }
});

test("resend replaces the code, enforces the cooldown and the fifth failure consumes the request", async () => {
  const { register, post, ok, code, messages, strapi } = app;
  const email = "retry@example.test";
  const { registrationDigest, ...input } = await register(email);
  const context = { registrationDigest, newSessionDigest: digest() };
  const challenge = { requestId: input.requestId };
  assert.equal((await post("resend", challenge, { registrationDigest })).status, 429);
  await strapi.db.query(CHALLENGE).update({ where: challenge, data: { sentAt: Date.now() - 61000 } });
  const offset = messages.length;
  const retry = await ok("resend", challenge, { registrationDigest });
  const current = await code(email, offset);
  assert.notEqual(retry.requestId, input.requestId);
  assert.equal((await post("confirm", input, context)).status, 400);
  const wrong = current === "11111111" ? "00000000" : "11111111";
  for (let index = 0; index < 5; index++) {
    assert.equal((await post("confirm", { ...retry, code: wrong }, context)).status, 400);
  }
  assert.equal((await post("confirm", { ...retry, code: current }, context)).status, 400);
});

test("a browser without its registration proof is told to start again and spends no attempt", async () => {
  const { strapi, register, ok, post, signup, messages } = app;
  const { registrationDigest, ...input } = await register("lost@example.test");
  await signup("taken@example.test");
  const taken = await ok("register", credentials("taken@example.test"), { registrationDigest: digest() });
  const sent = messages.length;
  const lost = { status: 409, body: { error: "REGISTRATION_LOST" } };
  for (let attempt = 0; attempt < 12; attempt++) {
    const proof = { newSessionDigest: digest(), ...(attempt % 2 && { registrationDigest: digest() }) };
    for (const [action, data] of [
      ["confirm", input],
      ["confirm", { ...taken, code: input.code }],
      ["resend", { requestId: input.requestId }],
      ["resend", taken],
    ]) {
      const { status, body } = await post(action, data, proof);
      assert.deepEqual({ status, body }, lost, action);
    }
  }
  for (const { requestId } of [input, taken]) {
    assert.equal((await strapi.db.query(CHALLENGE).findOne({ where: { requestId } })).attempts, 0);
  }
  assert.equal(messages.length, sent);
  await ok("confirm", input, { registrationDigest, newSessionDigest: digest() });
});

test("expired, wrong purpose and superseded challenges cannot grant access", async () => {
  const { register, post, strapi } = app;
  const { registrationDigest, ...input } = await register("expired@example.test");
  const context = { registrationDigest, newSessionDigest: digest() };
  assert.equal((await post("reset", { ...input, password })).status, 400);
  await strapi.db.query(CHALLENGE).update({ where: { requestId: input.requestId }, data: { expiresAt: Date.now() - 1 } });
  assert.equal((await post("confirm", input, context)).status, 400);
});

test("a restarted registration is bound to the latest browser and password", async () => {
  const { strapi, register, messages, ok, code, post, login } = app;
  const email = "restarted@example.test";
  const { registrationDigest, ...original } = await register(email);
  await strapi.db.query(CHALLENGE).update({
    where: { requestId: original.requestId }, data: { sentAt: Date.now() - 61000 },
  });
  const offset = messages.length;
  const next = { registrationDigest: digest(), newSessionDigest: digest() };
  const changed = { email, password: "Here is a different phrase" };
  const challenge = await ok("register", changed, { registrationDigest: next.registrationDigest });
  const input = { ...challenge, code: await code(email, offset) };
  const first = { registrationDigest, newSessionDigest: digest() };
  assert.equal((await post("confirm", original, first)).status, 400);
  assert.equal((await post("confirm", input, first)).status, 409);
  await ok("confirm", input, next);
  assert.equal((await post("login", credentials(email), { newSessionDigest: digest() })).status, 401);
  await login(email, changed.password);
});

test("mail failure leaves a retryable challenge and no duplicate profile", { timeout: 10000 }, async () => {
  const { strapi, ok, messages, code, rejectNext } = app;
  const email = "delivery@example.test";
  const registrationDigest = digest();
  const refused = rejectNext();
  const challenge = await ok("register", credentials(email), { registrationDigest });
  await refused;
  assert.equal(messages.some((item) => item.headers.includes(email)), false);
  await strapi.db.query(CHALLENGE).update({ where: challenge, data: { sentAt: Date.now() - 61000 } });
  const retry = await ok("resend", challenge, { registrationDigest });
  await ok("confirm", { ...retry, code: await code(email) }, { registrationDigest, newSessionDigest: digest() });
  const user = await strapi.db.query(USER).findOne({ where: { email } });
  assert.equal(await strapi.db.query(CUSTOMER).count({ where: { userId: user.id } }), 1);
});

test("case insensitive legacy records are not adopted, and email and IP limits are shared", async () => {
  const { strapi, post, ok, messages } = app;
  const email = "old@example.test";
  await strapi.plugin("users-permissions").service("user").add({
    username: "legacy", email: "OLD@example.test", confirmed: true, password, provider: "local",
  });
  await ok("register", credentials(email), { registrationDigest: digest() });
  assert.equal(await strapi.db.query(USER).count({ where: { email: { $eqi: email } } }), 1);
  assert.equal(messages.some((item) => item.headers.includes(email)), false);
  for (let i = 0; i < 10; ++i) {
    assert.equal((await post("login", credentials("unknown@example.test"), {
      ip: "192.0.2." + (10 + i), newSessionDigest: digest(),
    })).status, 401);
  }
  const limited = await post("login", credentials("UNKNOWN@example.test"), { ip: "192.0.2.77", newSessionDigest: digest() });
  assert.equal(limited.status, 429);
  for (let i = 0; i < 30; ++i) {
    const result = await post("forgot", { email: "unknown" + i + "@example.test" }, { ip: "192.0.2.88" });
    assert.equal(result.status, 200);
  }
  assert.equal((await post("forgot", { email: "other@example.test" }, { ip: "192.0.2.88" })).status, 429);
});

test("legacy matches cannot be adopted or make an ambiguous address usable", async () => {
  const { strapi, register, ok, post, signup } = app;
  const users = strapi.db.query(USER);
  const context = { registrationDigest: digest() };
  const legacy = "legacy-pending@example.test";
  await users.create({ data: {
    username: legacy, email: legacy, provider: "customer-pending", confirmed: false, blocked: false,
  } });
  const ignored = await ok("register", credentials(legacy), context);
  const challenges = strapi.db.query(CHALLENGE);
  assert.equal((await challenges.findOne({ where: ignored })).userId, null);
  assert.equal((await users.findOne({ where: { email: legacy } })).password, null);

  const alias = (email, id) => users.create({ data: { username: email.toUpperCase(), email: id + "@example.test" } });
  const pending = "ambiguous-pending@example.test";
  const { registrationDigest, ...input } = await register(pending);
  await alias(pending, "other-pending");
  assert.equal((await post("confirm", input, { registrationDigest, newSessionDigest: digest() })).status, 400);

  const existing = "ambiguous-existing@example.test";
  await signup(existing);
  await alias(" " + existing + " ", "other-existing");
  assert.equal((await post("login", credentials(existing), { newSessionDigest: digest() })).status, 401);
  const recovery = await ok("forgot", { email: existing }, context);
  assert.equal((await challenges.findOne({ where: recovery })).userId, null);
});

test("concurrent registrations share a single unique customer login, challenge and profile", async () => {
  const { strapi, post, code } = app;
  const email = "race@example.test";
  const registrationDigest = digest();
  const attempts = await Promise.all([email, email.toUpperCase()].map((address) =>
    post("register", credentials(address), { registrationDigest })));
  assert.deepEqual(attempts.map((result) => result.status).sort(), [200, 429]);
  const pending = await strapi.db.query(USER).findOne({ where: { email } });
  assert.equal(pending.customerLogin, email);
  const db = strapi.db.connection;
  const table = strapi.db.metadata.get(USER).tableName;
  await assert.rejects(db(table).insert({
    username: "different", email: "different@example.test", customer_login: email,
  }), /unique/i);
  const challenge = attempts.find((result) => result.status === 200).body;
  const first = await code(email);
  const confirmations = await Promise.all([1, 2].map(() =>
    post("confirm", { ...challenge, code: first }, { registrationDigest, newSessionDigest: digest() })));
  assert.deepEqual(confirmations.map((result) => result.status).sort(), [200, 400]);
  const user = await strapi.db.query(USER).findOne({ where: { email } });
  assert.equal(await strapi.db.query(CUSTOMER).count({ where: { userId: user.id } }), 1);
  assert.equal(user.customerLogin, email);
});

test("expired codes, provisional credentials, sessions and rate keys are purged without changing active accounts", async () => {
  const { strapi, register, signup, login } = app;
  const { purgeExpired } = await import("../src/customer-account/expiry.js");
  const pending = "abandoned@example.test";
  const active = "keeper@example.test";
  const { requestId } = await register(pending);
  const sessionDigest = await signup(active);
  const session = strapi.db.query("api::customer-session.customer-session");
  const limits = strapi.db.query("api::customer-auth-limit.customer-auth-limit");
  const expired = { expiresAt: Date.now() - 10 };
  await session.update({ where: { sessionDigest }, data: expired });
  await strapi.db.query(CHALLENGE).update({ where: { requestId }, data: expired });
  const bucket = digest();
  await limits.create({ data: { bucket, hits: 1, ...expired } });
  await purgeExpired(strapi);
  assert.equal(await session.count({ where: { sessionDigest } }), 0);
  assert.equal(await strapi.db.query(CHALLENGE).count({ where: { requestId } }), 0);
  assert.equal(await strapi.db.query(USER).count({ where: { email: pending } }), 0);
  assert.equal(await limits.count({ where: { bucket } }), 0);
  await login(active);
});

test("a diverse Unicode passphrase is accepted, common keyboard runs are weak", async () => {
  const { post, ok } = app;
  const email = "unicode@example.test";
  const registrationDigest = digest();
  const result = await post("register", { email, password: "abcdefghijklmnop" }, { registrationDigest });
  assert.equal(result.body.error, "WEAK_PASSWORD");
  const accepted = await ok("register", { email, password: "🍉🥔🍑🍊🍈🍍🍇🥦🫑🍏🥥🍓🫐🍒🥝" }, { registrationDigest });
  assert.ok(accepted.requestId);
});
