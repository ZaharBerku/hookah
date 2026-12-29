import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { adminClient } from "./support/strapi.mjs";
import { CUSTOMER, USER, SESSION, CHALLENGE, credentials, customerApp, digest, password } from "./support/customer.mjs";

let app;
before(async () => { app = await customerApp("customer_sessions"); });
after(async () => app?.stop());

const resolve = async (value) => {
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  return resolveCustomer(app.strapi, value);
};

test("session rotation, expiry, logout and logoutAll only affect the intended sessions", async () => {
  const { strapi, signup, login, ok } = app;
  const email = "rotation@example.test";
  const first = await signup(email);
  const original = await resolve(first);
  const next = await login(email, password, first);
  assert.equal(await resolve(first), null);
  const current = await resolve(next);
  assert.equal(current.customerId, original.customerId);
  assert.notEqual(current.sessionVersion, original.sessionVersion);
  const sibling = await login(email);
  await ok("logout", {}, { sessionDigest: next });
  assert.equal(await resolve(next), null);
  assert.ok(await resolve(sibling));
  const expired = await login(email);
  await strapi.db.query(SESSION).update({ where: { sessionDigest: expired }, data: { expiresAt: Date.now() - 1 } });
  assert.equal(await resolve(expired), null);
  const another = await login(email);
  await ok("logoutAll", {}, { sessionDigest: sibling });
  assert.equal(await resolve(sibling), null);
  assert.equal(await resolve(another), null);
});

test("blocking invalidates sessions even if the user is later unblocked", async () => {
  const { signup, strapi, post } = app;
  const email = "blocked@example.test";
  const first = await signup(email);
  const users = strapi.db.query(USER);
  await users.update({ where: { email }, data: { blocked: true } });
  assert.equal(await resolve(first), null);
  assert.equal((await post("login", credentials(email), { newSessionDigest: digest() })).status, 401);
  await users.update({ where: { email }, data: { blocked: false } });
  assert.equal(await resolve(first), null);
});

test("a validated write holds its session until commit so logout cannot race past it", async () => {
  const { strapi, signup, ok } = app;
  const { requireSession } = await import("../src/customer-account/sessions.js");
  const sessionDigest = await signup("serialized@example.test");
  const table = strapi.db.metadata.get(SESSION).tableName;
  await strapi.db.transaction(async ({ trx }) => {
    await requireSession(strapi, trx, sessionDigest);
    if (trx.client.dialect !== "postgresql") return;
    const competing = strapi.db.connection.transaction((other) =>
      other(table).where({ session_digest: sessionDigest }).forUpdate().noWait().first("id"));
    await assert.rejects(competing, { code: "55P03" });
  });
  await ok("logout", {}, { sessionDigest });
  assert.equal(await resolve(sessionDigest), null);
  await assert.rejects(strapi.db.transaction(({ trx }) => requireSession(strapi, trx, sessionDigest)), /SIGNED_OUT/);
});

test("change of email requires a fresh password and the initiating session, notifies the previous address", async () => {
  const { signup, login, post, ok, mail, messages, code } = app;
  const email = "change@example.test";
  const target = "changed@example.test";
  const sessionDigest = await signup(email);
  const other = await login(email);
  const context = { sessionDigest };
  assert.equal((await post("changeEmail", { email: target, password: "wrong" }, context)).status, 401);
  const change = await ok("changeEmail", credentials(target), context);
  const input = { ...change, code: await code(target) };
  assert.equal((await post("confirmEmailChange", input, { sessionDigest: other })).status, 400);
  const offset = messages.length;
  assert.deepEqual(await ok("confirmEmailChange", input, context), { authenticated: false });
  await mail(email, offset);
  assert.equal(await resolve(sessionDigest), null);
  assert.equal(await resolve(other), null);
  assert.equal((await post("login", credentials(email), { newSessionDigest: digest() })).status, 401);
  await login(target);
});

test("close requires consent and password, deletes private state and never reuses identity", async () => {
  const { strapi, signup, login, post, ok } = app;
  const email = "close@example.test";
  const sessionDigest = await signup(email);
  const other = await login(email);
  const { customerId } = await resolve(sessionDigest);
  const context = { sessionDigest };
  const pending = await ok("forgot", { email });
  assert.equal((await post("close", { password }, context)).status, 400);
  assert.equal((await post("close", { password: "wrong", consent: true }, context)).status, 401);
  await ok("close", { password, consent: true }, context);
  assert.equal(await resolve(other), null);
  assert.equal(await strapi.db.query(CHALLENGE).count({ where: pending }), 0);
  assert.equal(await strapi.db.query(CUSTOMER).count({ where: { customerId } }), 0);
  assert.notEqual((await resolve(await signup(email))).customerId, customerId);
});

test("only the scoped API token may submit auth actions and private data is unavailable in generic APIs", async () => {
  const { strapi, url, post, makeToken, token, signup } = app;
  const input = credentials("privacy@example.test");
  const context = { registrationDigest: digest() };
  assert.equal((await post("register", input, context, null)).status, 401);
  const otherToken = await makeToken(["api::order.order.claimNotification"]);
  assert.equal((await post("register", input, context, otherToken)).status, 403);
  assert.equal((await post("allUsers", {})).status, 404);
  assert.equal((await post("register", { ...input, role: "admin" }, context)).status, 400);
  assert.equal((await post("register", { ...input, customerId: "external" }, context)).status, 400);
  assert.equal((await post("register", input, { ...context, customerId: "external" })).status, 400);
  await signup(input.email);
  const admin = await adminClient(strapi, url);
  assert.equal((await admin("GET", "/admin/users/me")).status, 200);
  for (const uid of [CUSTOMER, USER, SESSION, CHALLENGE, "api::customer-auth-limit.customer-auth-limit"]) {
    const result = await admin("GET", "/content-manager/collection-types/" + uid);
    assert.ok([403, 404].includes(result.status), uid + " " + result.status);
  }
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const registration = await fetch(url + "/api/auth/local/register", {
    method: "POST", headers, body: JSON.stringify({ ...credentials("bypass@example.test"), username: "bypass" }),
  });
  assert.ok([403, 404].includes(registration.status));
  const graph = async (query) => (await fetch(url + "/graphql", {
    method: "POST", headers, body: JSON.stringify({ query }),
  })).json();
  assert.ok((await graph("query { customers { documentId } }")).errors);
  const general = await graph('mutation { register(input:{username:"other",email:"other@example.test",password:"test passphrase 222"}){jwt} }');
  assert.ok(general.errors);
  assert.equal(await strapi.db.query(USER).count({ where: { username: { $in: ["bypass", "other"] } } }), 0);
});

test("disabled accounts cannot register or resolve and full-access catalog tokens are not customer credentials", async () => {
  const { signup, post, strapi } = app;
  const first = await signup("disabled@example.test");
  const full = await strapi.service("admin::api-token-content-api").create({
    name: "full", description: "", type: "full-access", lifespan: null,
  });
  const input = credentials("inactive@example.test");
  const proof = { registrationDigest: digest() };
  assert.equal((await post("register", input, proof, full.accessKey)).status, 403);
  strapi.config.set("customer-account.enabled", false);
  try {
    assert.equal(await resolve(first), null);
    assert.equal((await post("register", input, proof)).status, 404);
    assert.equal(await strapi.db.query(USER).count({ where: { email: input.email } }), 0);
  } finally {
    strapi.config.set("customer-account.enabled", true);
  }
});

test("MCP cannot read customer records even with content manager permissions", async () => {
  const { strapi, signup, url } = app;
  await signup("private-tools@example.test");
  await adminClient(strapi, url);
  const user = await strapi.db.query("admin::user").findOne({ populate: ["roles"] });
  const token = await strapi.service("admin::api-token-admin").create({
    name: digest(), description: "", lifespan: null,
    adminPermissions: ["api::order.order", CUSTOMER, SESSION, CHALLENGE, USER].map((subject) => ({
      action: "plugin::content-manager.explorer.read", subject, properties: {}, conditions: [],
    })),
  }, user);
  const protocolVersion = "2025-06-18";
  const rpc = async (method, params) => {
    const response = await fetch(url + "/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        authorization: "Bearer " + token.accessKey, "mcp-protocol-version": protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    return JSON.parse(text.split("\n").find((line) => line.startsWith("data:"))?.slice(5) || text);
  };
  await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "privacy-tests", version: "1" } });
  const list = (name) => rpc("tools/call", { name, arguments: {} });
  assert.ok((await list("list_order")).result.structuredContent.results);
  for (const name of ["list_customer", "list_customer_session", "list_customer_email_challenge", "list_user"]) {
    const result = await list(name);
    assert.ok(result.error || result.result?.isError, name);
  }
});

test("a change request cannot take an occupied address or survive a password reset", async () => {
  const { signup, post, ok, code, messages, login, strapi } = app;
  const email = "owner@example.test";
  const target = "unavailable@example.test";
  const sessionDigest = await signup(email);
  const account = await signup(target);
  const offset = messages.length;
  const context = { sessionDigest };
  const unavailable = await ok("changeEmail", credentials(target), context);
  const denied = await post("confirmEmailChange", { ...unavailable, code: "00000000" }, context);
  assert.equal(denied.status, 400);
  const available = await ok("changeEmail", credentials("free@example.test"), context);
  const activation = { ...available, code: await code("free@example.test", offset) };
  const reset = await ok("forgot", { email });
  await ok("reset", { ...reset, code: await code(email, offset), password: "Another password phrase" });
  assert.equal((await post("confirmEmailChange", activation, context)).status, 400);
  assert.equal(await strapi.db.query(CHALLENGE).count({ where: available }), 0);
  assert.ok(await resolve(account));
  await login(email, "Another password phrase");
});
