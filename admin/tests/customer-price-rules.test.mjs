import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { claimsApp } from "./support/claims.mjs";

let app;
before(async () => { app = await claimsApp("customer_price_rules"); });
after(() => app?.stop());

const initial = { mode: "off", percent: 0, scope: "all", categories: [], version: 0 };
const subject = async (buyer) => {
  const { customers } = await app.staff("search", { query: buyer.email });
  return { customerId: customers[0].customerId, email: buyer.email };
};
const edit = (customer, fields) => ({
  ...customer, expectedVersion: 0, mode: "percent", percent: 10, scope: "all", categories: [], ...fields,
});

test("checkbox clears percent and unchecking cannot restore the old percentage", async () => {
  const customer = await subject(await app.account());
  const first = await app.staff("set-price-rule", edit(customer));
  const saved = await app.staff("set-price-rule", edit(customer, { expectedVersion: first.version, mode: "at_cost" }));
  assert.equal(saved.mode, "at_cost");
  assert.equal(saved.percent, 0);
  assert.equal(saved.version, 2);
  const removed = await app.staff("set-price-rule", edit(customer, { expectedVersion: 2, percent: 0 }));
  assert.deepEqual(removed, { ...initial, version: 3 });
});

test("percent for one category stays private and only active terms reach the buyer", async () => {
  const buyer = await app.account();
  const customer = await subject(buyer);
  const { coal } = await app.f.sharedRecords();
  const categories = [{ documentId: coal.documentId, name: "coal" }];
  const card = await app.staff("price-rule", { customerId: customer.customerId });
  assert.deepEqual(card.rule, initial);
  assert.deepEqual(card.categories, categories);
  const input = { scope: "categories", categories };
  const first = await app.staff("set-price-rule", edit(customer, input));
  assert.deepEqual(first, { mode: "percent", percent: 10, ...input, version: 1 });
  assert.equal((await buyer.read()).profile.benefit, null);
  const config = app.strapi.config;
  try {
    config.set("customer-account.percentEnabled", true);
    const benefit = { mode: "percent", percent: 10, scope: "categories", categories: ["coal"] };
    assert.deepEqual((await buyer.read()).profile.benefit, benefit);
    const next = await app.staff("set-price-rule", edit(customer, { ...input, expectedVersion: 1, mode: "at_cost" }));
    assert.deepEqual(next, { mode: "at_cost", percent: 0, ...input, version: 2 });
    assert.equal((await buyer.read()).profile.benefit, null);
    config.set("customer-account.atCostEnabled", true);
    const personal = { mode: "personal", scope: "categories", categories: ["coal"] };
    assert.deepEqual((await buyer.read()).profile.benefit, personal);
    config.set("order-portal.enabled", false);
    const stopped = await app.request("profile/read", {}, { sessionDigest: buyer.sessionDigest });
    assert.equal(stopped.status, 404);
    assert.equal(stopped.body.profile, undefined);
  } finally {
    config.set("customer-account.percentEnabled", false);
    config.set("customer-account.atCostEnabled", false);
    config.set("order-portal.enabled", true);
  }
});

test("all is not empty selection and malformed or stale categories never widen a rule", async () => {
  const customer = await subject(await app.account());
  await app.f.sharedRecords();
  const { categories: [coal] } = await app.staff("price-rule", customer);
  const update = (fields) => app.admin("set-price-rule", edit(customer, fields));
  for (const fields of [
    { scope: "categories" }, { categories: [coal] }, { scope: "categories", categories: [coal, coal] },
    { scope: "categories", categories: [null] }, { scope: "other" }, { mode: "other" },
    ...[10.1, 100, -1, "5", true, null].map((percent) => ({ percent })),
  ]) assert.equal((await update(fields)).status, 400, JSON.stringify(fields));
  const stale = await update({ scope: "categories", categories: [{ ...coal, name: "accessory" }] });
  assert.equal(stale.status, 409);
  assert.deepEqual((await app.staff("price-rule", customer)).rule, initial);
  assert.equal((await update({ percent: 99 })).status, 200);
});

test("same phone different rules require the selected login and an active account", async () => {
  const phone = "+380671004113";
  const a = await app.buyer(phone);
  const b = await app.buyer(phone);
  const left = await subject(a);
  const right = await subject(b);
  assert.equal((await app.staff("search", { query: phone })).customers.length, 2);
  assert.equal((await app.admin("set-price-rule", edit(left, { email: right.email }))).status, 409);
  assert.equal((await app.admin("set-price-rule", edit(left, { customerId: phone }))).status, 409);
  await app.staff("set-price-rule", edit(left));
  await app.staff("set-price-rule", edit(right, { percent: 12 }));
  assert.equal((await app.staff("price-rule", left)).rule.percent, 10);
  assert.equal((await app.staff("price-rule", right)).rule.percent, 12);
  try {
    app.strapi.config.set("customer-account.percentEnabled", true);
    for (const [buyer, percent] of [[a, 10], [b, 12]]) {
      const { status, body, cache } = await app.request("profile/read", {}, { sessionDigest: buyer.sessionDigest });
      assert.equal(status, 200);
      assert.equal(cache, "private, no-store");
      assert.equal(body.profile.email, buyer.email);
      assert.deepEqual(body.profile.benefit, { mode: "percent", scope: "all", categories: [], percent });
    }
  } finally {
    app.strapi.config.set("customer-account.percentEnabled", false);
  }
  const users = app.strapi.db.query("plugin::users-permissions.user");
  for (const data of [{ blocked: true }, { blocked: false, confirmed: false }]) {
    await users.update({ where: { email: a.email }, data });
    assert.equal((await app.admin("price-rule", left)).status, 409);
    assert.equal((await app.admin("set-price-rule", edit(left, { expectedVersion: 1 }))).status, 409);
  }
});

test("concurrent rule edit creates just one audit record per successful version", async () => {
  const customer = await subject(await app.account());
  const { customerId } = customer;
  for (const expectedVersion of [0, 1, 2]) {
    const results = await Promise.all([12, 14].map((percent) =>
      app.admin("set-price-rule", edit(customer, { percent, expectedVersion }))));
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
    const audits = await app.strapi.db.query("api::customer-audit.customer-audit").findMany({
      where: { action: "price_rule", customerId }, orderBy: { id: "asc" },
    });
    assert.equal(audits.length, expectedVersion + 1);
    const event = audits.at(-1);
    assert.ok(event.staffId && event.createdAt);
    assert.deepEqual(event.previous, audits.at(-2)?.next ?? initial);
    assert.deepEqual(event.next, results.find((x) => x.status === 200).body.data);
    assert.equal(event.next.version, expectedVersion + 1);
    assert.deepEqual(Object.keys(event.next).sort(), Object.keys(initial).sort());
    assert.deepEqual((await app.staff("price-rule", customer)).rule, event.next);
  }
});

test("account closure removes the rule without transferring it or erasing decisions", async () => {
  const { password } = await import("./support/customer.mjs");
  const buyer = await app.account();
  const customer = await subject(buyer);
  await app.staff("set-price-rule", edit(customer));
  await app.ok("close", { password, consent: true }, { sessionDigest: buyer.sessionDigest });
  const { getPriceRule } = await import("../src/customer-account/price-rules.js");
  assert.deepEqual(await getPriceRule(app.strapi, customer.customerId), initial);
  const again = await app.customer(buyer.email);
  const next = await subject({ ...again, email: buyer.email });
  assert.notEqual(next.customerId, customer.customerId);
  assert.deepEqual((await app.staff("price-rule", next)).rule, initial);
  const audits = await app.strapi.db.query("api::customer-audit.customer-audit").findMany({
    where: { customerId: customer.customerId, action: "price_rule" }, orderBy: { id: "asc" },
  });
  assert.equal(audits[0].next.percent, 10);
  assert.equal(audits[1].reason, "account_closed");
});

test("the shared price permission helper allows scope-only changes with the required rights", async () => {
  const { canChangePrice } = await import("../src/customer-account/price-permissions.mjs");
  const price = { canPercent: true, canAtCost: false };
  const maximum = { canPercent: false, canAtCost: true };
  for (const before of ["off", "percent", "at_cost"]) {
    for (const after of ["off", "percent", "at_cost"]) {
      const pair = [before, after];
      assert.equal(canChangePrice(price, before, after), !pair.includes("at_cost"));
      assert.equal(canChangePrice(maximum, before, after), pair.includes("at_cost") && !pair.includes("percent"));
      assert.equal(canChangePrice({ canAtCost: true, canPercent: true }, before, after), true);
      assert.equal(canChangePrice({}, before, after), false);
    }
  }
});
