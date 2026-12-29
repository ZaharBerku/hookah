import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CLAIM, AUDIT, claimsApp, decision } from "./support/claims.mjs";
import { adminClient } from "./support/strapi.mjs";
import { ORDER_UID } from "./order-fixtures.mjs";

const read = "admin::customer-account.read";
const archive = "admin::customer-account.archive";
let app;
before(async () => { app = await claimsApp("customer_admin"); });
after(() => app?.stop());

async function role(name, ...actions) {
  const roles = app.strapi.service("admin::role");
  const { id } = await roles.create({ name, description: "" });
  await roles.assignPermissions(id, actions.map((action) => ({
    ...(typeof action === "string" ? { action, subject: null } : action),
    properties: {}, conditions: [],
  })));
  return adminClient(app.strapi, app.url, { role: id });
}

test("customer records stay outside generic editing and export", async () => {
  for (const uid of [CLAIM, AUDIT]) {
    const schema = app.strapi.getModel(uid);
    assert.equal(schema.pluginOptions["content-manager"].visible, false);
    const generic = await app.manager("GET", "/content-manager/collection-types/" + uid);
    assert.ok([403, 404].includes(generic.status));
    const name = schema.info.pluralName;
    assert.equal((await fetch(app.url + "/api/" + name)).status, 401);
  }
});

test("staff need explicit customer read and archive permissions at every operation", async () => {
  const phone = "+380671005111";
  const order = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const reader = await role("Profile reader", read);
  const reviewer = await role("Reviewer", read, archive);
  const writer = await role("Archive only", archive);
  const clerk = await role("Order editor", { action: "plugin::content-manager.explorer.read", subject: ORDER_UID });
  const search = { query: buyer.email };
  const result = await app.staff("search", search, reader);
  assert.equal(result.customers.length, 1);
  assert.equal(result.customers[0].email, buyer.email);
  const { customerId } = result.customers[0];
  assert.deepEqual(Object.keys(result.customers[0]).sort(), ["customerId", "email", "lastName", "name", "phone"]);
  for (const client of [writer, clerk]) assert.equal((await app.admin("search", search, client)).status, 403);
  assert.equal((await app.admin("search", {}, reader)).status, 400);
  const { claim } = await app.staff("detail", { customerId }, reviewer);
  const payload = decision(claim, [order]);
  const deny = async (operation, body) => {
    for (const client of [reader, writer, clerk]) assert.equal((await app.admin(operation, body, client)).status, 403, operation);
  };
  await deny("claims", {});
  await deny("detail", { customerId });
  await deny("lookup", { claimId: claim.claimId, expectedRevision: claim.revision, number: order.id });
  await deny("decide", payload);
  assert.equal((await app.admin("decide", { ...payload, reason: phone }, reviewer)).status, 400);
  await app.staff("decide", payload, reviewer);
  const revoke = { orderId: order.documentId, expectedRevision: (await app.right(order)).revision, reason: "wrong_owner" };
  await deny("revoke", revoke);
  await app.staff("revoke", revoke, reviewer);
  assert.equal((await app.right(order)).access, "revoked");
});

test("a concrete old order needs individual review, without including arbitrary phone matches", async () => {
  const phone = "+380671005112";
  const buyer = await app.buyer(phone);
  const old = await app.legacy("3800671005112");
  const other = await app.legacy("+380671005113");
  const exact = await app.legacy(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.deepEqual(claim.orders.map((o) => o.number), [exact.id]);
  const lookup = (number) => app.admin("lookup", { claimId: claim.claimId, expectedRevision: claim.revision, number });
  assert.equal((await lookup(other.id)).status, 409);
  assert.equal((await lookup(old.id)).status, 200);
  const latest = (await buyer.detail()).claim;
  assert.ok(latest.orders.find((o) => o.number === old.id).individual);
  assert.equal((await app.admin("decide", decision(latest, [old, exact]))).status, 409);
  await app.staff("decide", decision(latest, [old], "approve", "cod_buyer"));
  assert.equal((await app.right(old)).access, "view");
  assert.equal((await app.right(exact)).customerId, null);
});

test("conflicting names and a different recipient require separate decisions", async () => {
  const phone = "+380 67 100 51 14";
  await app.legacy(phone, { name: "Another" });
  await (await app.prepare({ phone, otherRecipient: { name: "Other", lastName: "Person", phone: "+380 67 123 45 67" } })).submit();
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.equal(claim.orders.length, 2);
  assert.ok(claim.orders.every((row) => row.individual));
  assert.equal((await app.admin("decide", decision(claim, claim.orders))).status, 409);
  await app.staff("decide", decision(claim, [claim.orders[0]], "approve", "correspondence"));
});

test("the account and order portal switches and each customer token scope are required", async () => {
  const buyer = await app.buyer();
  const data = { sessionVersion: buyer.sessionVersion };
  const context = { sessionDigest: buyer.sessionDigest };
  const token = await app.makeToken(["api::customer.customer.readHistory"]);
  for (const op of ["request", "attach"]) {
    assert.equal((await app.request("history/" + op, data, context, token)).status, 403);
  }
  assert.equal((await app.request("history/read", data, context)).status, 403);
  assert.equal((await app.request("history/read", data, {}, token)).status, 401);
  assert.equal((await buyer.history("request", { sessionVersion: "old" })).status, 409);
  for (const key of ["order-portal.enabled", "customer-account.enabled"]) {
    app.strapi.config.set(key, false);
    try {
      for (const op of ["read", "attach", "request"]) assert.equal((await buyer.history(op)).status, 404);
      assert.equal((await app.admin("claims")).status, 404);
      assert.equal((await app.admin("search", { query: buyer.email })).status, 404);
    } finally {
      app.strapi.config.set(key, true);
    }
  }
});

test("staff see specific Strapi fetch errors for stale decisions, disabled features and denied access", async () => {
  const { problem, translations } = await import("../src/admin/customers/translations.mjs");
  for (const [status, key] of [[409, "changed"], [403, "denied"], [404, "disabled"], [500, "error"]]) {
    assert.equal(problem(Object.assign(new Error(), { status })), key);
    assert.equal(problem({ response: { status } }), key);
    for (const messages of Object.values(translations)) assert.ok(messages["customers." + key]);
  }
  assert.equal(problem(new Error()), "error");
});
