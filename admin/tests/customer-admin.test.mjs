import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CLAIM, AUDIT, claimsApp, decision } from "./support/claims.mjs";
import { USER } from "./support/customer.mjs";
import { adminClient } from "./support/strapi.mjs";
import { ORDER_UID } from "./order-fixtures.mjs";

const read = "admin::customer-account.read";
const archive = "admin::customer-account.archive";
let app;
before(async () => { app = await claimsApp("customer_admin", { claims: true }); });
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
  for (const uid of [CLAIM, AUDIT, "api::customer-price-rule.customer-price-rule", "api::customer-price-eligibility.customer-price-eligibility"]) {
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
  assert.equal((await lookup(other.id)).status, 404);
  assert.equal((await lookup(old.id)).status, 200);
  const latest = (await buyer.detail()).claim;
  assert.ok(latest.orders.find((o) => o.number === old.id).individual);
  assert.equal((await app.admin("decide", decision(latest, [old, exact]))).status, 409);
  await app.staff("decide", decision(latest, [old], "approve", "cod_buyer"));
  assert.equal((await app.right(old)).access, "view");
  assert.equal((await app.right(exact)).customerId, null);
});

test("a legacy lookup miss preserves the current selection and differs from a stale review", async () => {
  const { problem } = await import("../src/admin/customers/translations.mjs");
  const reviewer = await role("Archive lookup", read, archive);
  const buyer = await app.buyer("+380671005120");
  const order = await app.legacy("+380671005120");
  await buyer.review();
  const { claim } = await buyer.detail();
  const lookup = (expectedRevision) => app.admin("lookup", {
    claimId: claim.claimId, expectedRevision, number: order.id + 1000,
  }, reviewer);
  const issue = ({ status, body }) => problem({ status, response: { data: body } });
  const missing = await lookup(claim.revision);
  assert.equal(missing.status, 404);
  assert.equal(issue(missing), "legacyMissing");
  assert.equal(issue(await lookup(claim.revision - 1)), "changed");
  assert.deepEqual((await buyer.detail()).claim, claim);
  assert.deepEqual((await buyer.read()).orders, []);
  await app.staff("decide", decision(claim, [order]), reviewer);
});

test("a manually found owner disputes the whole same-name group until revocation, even after rejection", async () => {
  const reviewer = await role("Mixed archive", read, archive);
  const reader = await role("Mixed directory", read);
  const owner = await app.buyer("+380671005121");
  const old = await app.legacy("3800671005121");
  const lookup = (claim) => app.staff("lookup", {
    claimId: claim.claimId, expectedRevision: claim.revision, number: old.id,
  }, reviewer);
  await owner.review();
  await lookup((await owner.detail()).claim);
  await app.staff("decide", decision((await owner.detail()).claim, [old]), reviewer);
  await owner.patch({ phone: "+380671005122" });
  const phone = "+380671005123";
  const exact = [await app.legacy(phone), await app.legacy(phone), await app.legacy(phone)];
  const buyer = await app.buyer(phone);
  assert.deepEqual((await buyer.review()).body, { accepted: true });
  const baseline = await buyer.read();
  const { customerId, claim: initial } = await buyer.detail();
  const inspect = async () => (await app.staff("detail", { customerId }, reviewer)).claim;
  const deny = async (claim, orders) => {
    assert.equal((await app.admin("decide", decision(claim, orders), reviewer)).status, 409);
  };
  assert.ok(initial.orders.every((row) => !row.individual));
  await lookup(initial);
  const mixed = await inspect();
  const disputed = mixed.orders.find((row) => row.number === old.id);
  assert.equal(disputed.ownerId, (await owner.detail()).customerId);
  assert.equal((await app.admin("detail", { customerId: disputed.ownerId }, reader)).status, 403);
  await deny(initial, [exact[0]]);
  await deny(mixed, [old]);
  await deny(mixed, exact.slice(0, 2));
  assert.deepEqual(await buyer.read(), baseline);
  assert.ok(mixed.orders.every((row) => row.individual && row.conflicts.includes("shared")));
  assert.deepEqual(mixed.orders.filter((row) => row.conflicts.includes("legacy")).map((row) => row.number), [old.id]);
  await app.staff("decide", decision(mixed, [exact[0]]), reviewer);
  await app.staff("decide", decision(await inspect(), [old], "reject", "conflict"), reviewer);
  const remaining = await inspect();
  assert.deepEqual(remaining.orders.map((row) => row.number), exact.slice(1).map((row) => row.id));
  assert.ok(remaining.orders.every((row) => row.individual && row.conflicts.includes("shared")));
  await deny(remaining, exact.slice(1));
  await deny(remaining, [old]);
  assert.deepEqual((await owner.read()).orders.map((row) => row.number), [old.id]);
  assert.deepEqual((await buyer.read()).orders.map((row) => row.number), [exact[0].id]);
  await app.staff("revoke", {
    orderId: old.documentId, expectedRevision: (await app.right(old)).revision, reason: "wrong_owner",
  }, reviewer);
  await deny(remaining, [exact[1]]);
  const clear = await inspect();
  assert.ok(clear.orders.every((row) => !row.individual));
  await app.staff("decide", decision(clear, exact.slice(1)), reviewer);
  assert.deepEqual((await owner.read()).orders, []);
  assert.equal((await app.right(old)).access, "revoked");
  assert.equal((await buyer.read()).orders.length, 3);
});

test("a live guest grant is flagged individually and its expiry invalidates a pending decision", async () => {
  const phone = "+380 67 100 51 24";
  const attempt = await app.prepare({ phone });
  const { ref } = await attempt.submit();
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.deepEqual(claim.orders[0].conflicts, ["guest"]);
  assert.ok(claim.orders[0].individual);
  assert.deepEqual((await buyer.read()).orders, []);
  assert.equal((await buyer.read(attempt.guest)).eligible[0].ref, ref);
  await app.f.db("order_sessions").where({ session_digest: attempt.guest }).update({ expires_at: Date.now() - 1 });
  assert.equal((await app.admin("decide", decision(claim, claim.orders))).status, 409);
  const latest = (await buyer.detail()).claim;
  assert.deepEqual(latest.orders[0].conflicts, []);
  assert.ok(latest.revision > claim.revision);
  assert.deepEqual((await buyer.read(attempt.guest)).eligible, []);
});

test("missing surnames do not create a conflict but a different known surname survives partial review", async () => {
  const phone = "+380671005125";
  const buyer = await app.buyer(phone);
  const first = await app.legacy(phone, { last_name: null });
  const second = await app.legacy(phone);
  await buyer.review();
  const clean = (await buyer.detail()).claim;
  assert.ok(clean.orders.every((row) => !row.individual));
  await app.staff("decide", decision(clean, [first, second]));
  const different = await app.legacy(phone, { last_name: "Other" });
  await app.legacy(phone, { last_name: null });
  await app.legacy(phone);
  await buyer.review();
  const mixed = (await buyer.detail()).claim;
  assert.ok(mixed.orders.every((row) => row.conflicts.includes("name")));
  await app.staff("decide", decision(mixed, [different], "reject", "insufficient"));
  const remaining = (await buyer.detail()).claim;
  assert.ok(remaining.orders.every((row) => row.conflicts.includes("name")));
  assert.equal((await app.admin("decide", decision(remaining, remaining.orders))).status, 409);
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
  const paused = { status: 409, response: { data: { error: { code: "CLAIMS_PAUSED" } } } };
  assert.equal(problem(paused), "claimsPaused");
  for (const messages of Object.values(translations)) assert.ok(messages["customers.claimsPaused"]);
});

test("only archive reviewers can follow a disputed purchase to its owner after a phone change", async () => {
  const phone = "+380671005115";
  const order = await app.legacy(phone);
  const owner = await app.buyer(phone);
  await owner.review();
  const initial = await owner.detail();
  await app.staff("decide", decision(initial.claim, [order]));
  await owner.patch({ phone: "+380671005116" });

  const buyer = await app.buyer(phone);
  assert.deepEqual((await buyer.review()).body, { accepted: true });
  assert.deepEqual(await buyer.read(), { phoneRevision: 1, claimsEnabled: true, orders: [], eligible: [] });
  const reader = await role("Directory", read);
  const reviewer = await role("Disputes", read, archive);
  const { customers } = await app.staff("search", { query: phone }, reader);
  assert.deepEqual(customers.map((row) => row.email), [buyer.email]);
  assert.equal(JSON.stringify(customers).includes(initial.customerId), false);
  const input = { customerId: customers[0].customerId };
  assert.equal((await app.admin("detail", input, reader)).status, 403);
  const { claim } = await app.staff("detail", input, reviewer);
  const [disputed] = claim.orders;
  assert.ok(disputed.conflicts.includes("owned"));
  assert.equal(disputed.ownerId, initial.customerId);
  assert.equal((await app.admin("decide", decision(claim, [order]), reviewer)).status, 409);
  const card = await app.staff("detail", { customerId: disputed.ownerId }, reviewer);
  assert.equal(card.customer.email, owner.email);
  assert.equal(card.orders[0].documentId, order.documentId);
});

test("blocked owners remain reviewable for revocation only", async () => {
  const phone = "+380671005117";
  const order = await app.legacy(phone);
  const other = await app.legacy(phone);
  const owner = await app.buyer(phone);
  await owner.review();
  await app.staff("decide", decision((await owner.detail()).claim, [order]));
  const { customerId, claim, orders } = await owner.detail();
  const reviewer = await role("Blocked owner disputes", read, archive);
  const reader = await role("Active customers", read);
  const users = app.strapi.db.query(USER);
  await users.update({ where: { email: owner.email }, data: { blocked: true } });
  assert.equal((await app.admin("decide", decision(claim, [other]), reviewer)).status, 409);
  assert.equal((await app.right(other)).customerId, null);
  assert.equal((await owner.history("read")).status, 401);
  assert.deepEqual((await app.staff("search", { query: phone }, reader)).customers, []);
  assert.equal((await app.admin("detail", { customerId }, reader)).status, 403);
  assert.ok(!(await app.staff("claims", {}, reviewer)).customers.some((entry) => entry.customerId === customerId));
  const card = await app.staff("detail", { customerId }, reviewer);
  assert.equal(card.customer.blocked, true);
  assert.equal(card.claim, null);
  assert.deepEqual(card.orders, orders);
  const found = await app.staff("search", { query: owner.email }, reviewer);
  assert.deepEqual(found.customers.map((row) => [row.customerId, row.blocked]), [[customerId, true]]);
  const revoke = { orderId: order.documentId, expectedRevision: orders[0].revision, reason: "dispute" };
  assert.equal((await app.admin("revoke", revoke, reader)).status, 403);
  await app.staff("revoke", revoke, reviewer);
  assert.equal((await app.right(order)).access, "revoked");
  assert.equal((await users.findOne({ where: { email: owner.email } })).blocked, true);
  assert.equal((await app.admin("revoke", revoke, reviewer)).status, 409);
});

test("an unconfirmed owner can still lose a disputed grant without reopening the directory or approvals", async () => {
  const phone = "+380671005126";
  const order = await app.legacy(phone);
  const pending = await app.legacy(phone);
  const owner = await app.buyer(phone);
  await owner.review();
  await app.staff("decide", decision((await owner.detail()).claim, [order]));
  const { customerId, claim } = await owner.detail();
  const reviewer = await role("Unconfirmed disputes", read, archive);
  await app.strapi.db.query(USER).update({ where: { email: owner.email }, data: { confirmed: false } });
  assert.deepEqual((await app.staff("search", { query: phone }, reviewer)).customers, []);
  assert.equal((await app.admin("decide", decision(claim, [pending]), reviewer)).status, 409);
  const card = await app.staff("detail", { customerId }, reviewer);
  assert.ok(card.customer.unconfirmed);
  assert.equal(card.claim, null);
  assert.equal((await owner.history("read")).status, 401);
  await app.staff("revoke", { orderId: order.documentId, expectedRevision: card.orders[0].revision, reason: "dispute" }, reviewer);
  assert.equal((await app.right(order)).access, "revoked");
  assert.equal((await app.admin("detail", { customerId }, reviewer)).status, 409);
});

test("price permissions are independent, checked on both sides of a change and refreshed on every request", async () => {
  const percent = "admin::customer-account.percent";
  const cost = "admin::customer-account.at-cost";
  const eligibility = "admin::customer-account.eligibility";
  const buyer = await app.account();
  const { customers: [customer] } = await app.staff("search", { query: buyer.email });
  const { customerId, email } = customer;
  const reader = await role("Terms reader", read, archive);
  const card = await app.staff("price-rule", { customerId }, reader);
  assert.equal(card.canPercent, false);
  assert.equal(card.canAtCost, false);
  const editor = await role("Percent terms", read, percent);
  const approver = await role("Review products", read, eligibility);
  const noRead = await role("Missing read", percent, cost, eligibility);
  const roles = app.strapi.service("admin::role");
  const { id } = await roles.create({ name: "Maximum terms", description: "" });
  const assign = (...actions) => roles.assignPermissions(id,
    actions.map((action) => ({ action, subject: null, properties: {}, conditions: [] })));
  await assign(read, cost);
  const maximum = await adminClient(app.strapi, app.url, { role: id });
  const change = (client, fields) => app.admin("set-price-rule", {
    customerId, email, mode: "at_cost", percent: 0, scope: "all", categories: [], expectedVersion: 0,
    canAtCost: true, canPercent: true, ...fields,
  }, client);
  const rate = { mode: "percent", percent: 10 };
  for (const client of [reader, editor, maximum, approver, noRead]) {
    assert.equal((await app.admin("eligibility", { query: "coal" }, client)).status, client === approver ? 200 : 403);
    if (client !== approver) assert.equal((await app.admin("set-eligibility", {}, client)).status, 403);
    if (client !== maximum) assert.equal((await change(client)).status, 403);
    if (client !== editor) assert.equal((await change(client, rate)).status, 403);
    if (client !== reader) assert.equal((await app.admin("detail", { customerId }, client)).status, 403);
  }
  assert.equal((await app.admin("price-rule", { customerId }, noRead)).status, 403);
  const { coal } = await app.f.sharedRecords();
  const category = { scope: "categories", categories: [{ name: "coal", documentId: coal.documentId }] };
  assert.equal((await change(maximum, { ...category, mode: "off" })).status, 403);
  assert.equal((await change(maximum)).status, 200);
  for (const fields of [{ mode: "off" }, rate, category, { ...category, ...rate }]) {
    assert.equal((await change(editor, { ...fields, expectedVersion: 1 })).status, 403);
  }
  assert.equal((await change(maximum, { ...category, expectedVersion: 1 })).status, 200);
  await assign(read, percent);
  assert.equal((await change(maximum, { expectedVersion: 2, mode: "off" })).status, 403);
  assert.equal((await app.staff("price-rule", { customerId }, maximum)).canAtCost, false);
  await assign(read, cost);
  assert.equal((await change(maximum, { expectedVersion: 2, mode: "off" })).status, 200);
  assert.equal((await change(editor, { ...rate, expectedVersion: 3 })).status, 200);
});
