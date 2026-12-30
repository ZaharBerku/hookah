import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { CANCELLED } from "./order-fixtures.mjs";
import { CLAIM, claimsApp, decision } from "./support/claims.mjs";
import { consent, priceFixture, saleFixture } from "./support/customer-pricing.mjs";
import { digest } from "./support/customer.mjs";
import { ACCESS, EVENT, INDEX, SCOPES } from "./support/portal.mjs";

let app, saved;
before(async () => {
  app = await claimsApp("customer_rollout");
  saved = structuredClone(app.strapi.config.get("customer-account"));
});
afterEach(async () => {
  await app.strapi.db.settleTransactionHooks();
  app.strapi.config.set("customer-account", structuredClone(saved));
});
after(() => app?.stop());

const set = (key, value) => app.strapi.config.set("customer-account." + key, value);
const history = (enabled) => set("claimsEnabled", enabled);
const pilots = (ids) => set("pilotIds", ids);

test("flags off after acceptance keep the same receipt and owner while refusing new grants", async () => {
  const { buyer, read, draft, coal, quoteFor } = await saleFixture(app, true);
  const detail = async () => {
    const { status, body } = await read();
    assert.equal(status, 200);
    return { ref: body.ref, totalKop: body.money.totalKop };
  };
  history(true);
  const before = await detail();
  assert.equal(before.totalKop, 140200);
  const original = await draft.submit();
  for (const key of ["percentEnabled", "atCostEnabled", "claimsEnabled"]) set(key, false);
  const after = await detail();
  assert.equal(after.totalKop, before.totalKop);
  assert.equal(after.ref, before.ref);
  assert.deepEqual((await draft.submit()).receipt, original.receipt);
  assert.deepEqual(await app.f.stock(coal), [18, 18, 18, 18]);
  assert.equal((await buyer.read()).profile.benefit, null);
  assert.equal((await quoteFor()).goodsKop, 149300);
  const proof = { sessionDigest: buyer.sessionDigest };
  const body = { sessionVersion: buyer.sessionVersion };
  const records = await app.request("history/read", body, proof, app.historyToken);
  assert.deepEqual(records.body.orders.map(({ ref }) => ref), [before.ref]);
  const refused = await app.request("history/request", body, proof, app.historyToken);
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body, { error: "CLAIMS_PAUSED" });
});

test("guest works during account outage and a signed draft cannot silently become a guest sale", async () => {
  const { strapi } = app;
  const buyer = await app.account();
  const draft = await app.prepare({}, undefined, buyer);
  const guest = await app.prepare();
  const proof = { sessionDigest: buyer.sessionDigest };
  const before = await app.f.orderCount();
  set("from", "");
  await assert.rejects(draft.submit(), /SESSION_CHANGED/);
  assert.equal((await app.request("profile/read", {}, proof)).status, 404);
  const saved = await guest.submit();
  assert.equal(saved.receipt.value, 100);
  assert.deepEqual((await guest.submit()).receipt, saved.receipt);
  assert.equal(await app.f.orderCount(), before + 1);
  set("from", app.appEnv.CUSTOMER_EMAIL_FROM);
  const index = strapi.config.get("order-portal.indexSecret");
  try {
    strapi.config.set("order-portal.indexSecret", "");
    assert.equal((await app.request("profile/read", {}, proof)).status, 404);
    assert.equal((await app.request("auth/register", {})).status, 404);
  } finally {
    strapi.config.set("order-portal.indexSecret", index);
  }
  assert.equal((await app.request("profile/read", {}, proof)).status, 200);
  assert.equal((await draft.submit()).receipt.value, 100);
});

async function guestSale(actor, { asGuest = true, submitter = actor } = {}) {
  const { ACTION } = await import("../src/order-portal/types.js");
  const token = await app.makeToken(SCOPES);
  const checkout = await app.form();
  const draft = await app.post("session", { ...actor, create: true, asGuest, checkout }, token);
  assert.equal(draft.status, 200);
  checkout.idempotencyKey = draft.body.idempotencyKey;
  const submit = (session = submitter) => app.post("submit", { ...session, checkout }, token);
  const saved = await submit();
  assert.equal(saved.status, 200);
  const { ref, receipt } = saved.body;
  const index = await app.strapi.db.query(INDEX).findOne({ where: { ref } });
  assert.equal(index.source, "guest");
  assert.equal(index.customerId, null);
  const orderDocumentId = index.orderDocumentId;
  const grant = await app.strapi.db.query(ACCESS).findOne({ where: { orderDocumentId } });
  for (const value of [actor.sessionDigest, actor.customerSessionDigest, grant.purchaseBinding].filter(Boolean)) {
    assert.ok(!JSON.stringify(saved.body).includes(value));
  }
  const actions = () => app.strapi.db.query(ACTION).findMany({ where: { orderDocumentId } });
  const claim = (session = actor, patch) => app.post("action", {
    ...session, command: { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, actionId: "guest-claim", ...patch },
  }, token);
  return { ref, receipt, orderDocumentId, submit, claim, actions };
}

test("explicit guest checkout during a pause grants one purchase to the original browser pair", async () => {
  const { strapi, f } = app;
  const buyer = await app.account();
  const actor = { sessionDigest: digest(), customerSessionDigest: buyer.sessionDigest };
  const before = await f.orderCount();
  set("enabled", false);
  const { ref, receipt, orderDocumentId, submit, claim, actions } = await guestSale(actor);
  assert.equal(receipt.value, 100);
  assert.equal((await claim(actor, { ref: "r".repeat(43) })).status, 403);
  assert.equal((await claim(actor, { purchaseId: "p".repeat(43) })).status, 403);
  assert.equal((await claim(actor, { sessionVersion: buyer.sessionVersion })).status, 403);
  assert.deepEqual(await actions(), []);
  const replay = await submit();
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.ref, ref);
  assert.deepEqual(replay.body.receipt, receipt);
  const ids = ["guest-purchase-a", "guest-purchase-b"];
  const results = await Promise.all(ids.map((actionId) => claim(actor, { actionId })));
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.deepEqual(results.map((result) => result.body.purchase).sort(), [false, true]);
  const actionId = ids[results.findIndex((result) => result.body.purchase)];
  assert.deepEqual((await claim(actor, { actionId })).body, { purchase: true });
  assert.equal((await claim({ sessionDigest: actor.sessionDigest }, { actionId })).status, 403);
  const grants = await actions();
  assert.deepEqual(grants.map(({ outcome }) => outcome), [
    { event: "purchase", transaction_id: receipt.purchaseId, currency: "UAH", value: 100 },
  ]);
  assert.equal(await f.orderCount(), before + 1);
  assert.equal(await strapi.db.query(EVENT).count({ where: { orderDocumentId, kind: "created" } }), 1);
  assert.deepEqual(await f.stock(receipt.items[0].item_id), [1, 1, 1, 1]);
  await f.updateOrder({ documentId: orderDocumentId }, { orderStatus: CANCELLED });
  assert.deepEqual((await claim(actor, { actionId })).body, { purchase: true });
  assert.deepEqual((await claim()).body, { purchase: false });
  set("enabled", true);
  assert.equal((await buyer.read()).sessionVersion, buyer.sessionVersion);
});

test("a paused guest purchase rejects a changed or missing cookie and a resumed account", async () => {
  const buyer = await app.account();
  const other = await app.account();
  const actor = { sessionDigest: digest(), customerSessionDigest: buyer.sessionDigest };
  const switched = { ...actor, customerSessionDigest: other.sessionDigest };
  const guest = { sessionDigest: actor.sessionDigest };
  set("enabled", false);
  const { claim, actions, submit, receipt } = await guestSale(actor);
  for (const session of [switched, { ...actor, sessionDigest: digest() }, { customerSessionDigest: buyer.sessionDigest },
    guest, { ...guest, accountCookiePresent: true }]) {
    assert.equal((await claim(session)).status, 403);
  }
  set("enabled", true);
  for (const session of [actor, switched, guest]) assert.equal((await claim(session)).status, 403);
  assert.deepEqual((await submit(switched)).body.receipt, receipt);
  assert.deepEqual(await actions(), []);
  set("enabled", false);
  assert.deepEqual((await claim()).body, { purchase: true });
});

test("a change between guest review and acceptance cannot authorize a purchase event", async () => {
  const actor = { sessionDigest: digest(), customerSessionDigest: digest() };
  const guest = { sessionDigest: actor.sessionDigest };
  const switched = { ...guest, customerSessionDigest: digest() };
  set("enabled", false);
  for (const [review, submitter] of [[actor, switched], [actor, guest], [guest, actor]]) {
    const { claim, actions } = await guestSale(review, { submitter });
    for (const session of [actor, switched, guest]) assert.equal((await claim(session)).status, 403);
    assert.deepEqual(await actions(), []);
  }
});

test("ordinary guest claims still reject an added customer cookie during a pause", async () => {
  set("enabled", false);
  for (const asGuest of [false, true]) {
    const actor = { sessionDigest: digest(), accountCookiePresent: asGuest };
    const { claim } = await guestSale(actor, { asGuest });
    assert.equal((await claim({ sessionDigest: actor.sessionDigest, customerSessionDigest: digest(), asGuest: true })).status, 403);
    assert.deepEqual((await claim()).body, { purchase: true });
  }
});

test("a transferred or cancelled guest purchase cannot receive a new grant during a pause", async () => {
  const { issueTransferCode, restore, readOrder } = await import("../src/order-portal/access.js");
  const { f, strapi } = app;
  const actor = { sessionDigest: digest(), customerSessionDigest: digest() };
  set("enabled", false);
  const transferred = await guestSale(actor);
  const { code } = await issueTransferCode(strapi, transferred.ref, actor.sessionDigest);
  const next = { sessionDigest: (await app.prepare()).guest };
  await restore(strapi, code, next.sessionDigest);
  assert.equal((await readOrder(strapi, next, transferred.ref)).ref, transferred.ref);
  for (const session of [actor, next, { ...actor, ...next }]) assert.equal((await transferred.claim(session)).status, 403);
  const back = await issueTransferCode(strapi, transferred.ref, next.sessionDigest);
  await restore(strapi, back.code, actor.sessionDigest);
  assert.equal((await transferred.claim()).status, 403);
  assert.deepEqual(await transferred.actions(), []);
  const cancelled = await guestSale(actor);
  await f.updateOrder({ documentId: cancelled.orderDocumentId }, { orderStatus: CANCELLED });
  assert.equal((await cancelled.claim()).status, 403);
  assert.deepEqual(await cancelled.actions(), []);
});

test("a rolled-back guest purchase grant can be retried with the original pair", async () => {
  const { ACTION } = await import("../src/order-portal/types.js");
  const { executeOrderAction } = await import("../src/order-portal/commands.js");
  const actor = { sessionDigest: digest(), customerSessionDigest: digest() };
  set("enabled", false);
  const { ref, receipt, claim, actions } = await guestSale(actor);
  const command = { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, actionId: "guest-claim" };
  const stop = app.strapi.db.lifecycles.subscribe({ models: [ACTION], afterCreate() { throw new Error("rollback"); } });
  try {
    await assert.rejects(executeOrderAction(app.strapi, actor, command), /rollback/);
  } finally {
    stop();
  }
  assert.deepEqual(await actions(), []);
  assert.deepEqual((await claim()).body, { purchase: true });
  assert.equal((await actions()).length, 1);
});

test("extension switches default to off and a configured empty or malformed pilot filter never admits a buyer", async () => {
  const { strapi } = app;
  const { accountCapabilities } = await import("../src/customer-account/types.js");
  const { env } = await import("@strapi/utils");
  const { default: configuration } = await import("../config/customer-account.js");
  const actor = { strapi, customerId: randomUUID() };
  const off = { account: true, claims: false, percent: false, atCost: false };
  const all = { account: true, claims: true, percent: true, atCost: true };
  const effective = () => accountCapabilities(actor);
  assert.deepEqual(effective(), off);
  const keys = ["CUSTOMER_HISTORY_CLAIMS_ENABLED", "CUSTOMER_PERCENT_ENABLED", "CUSTOMER_AT_COST_ENABLED", "CUSTOMER_PILOT_IDS"];
  const previous = keys.map((key) => process.env[key]);
  try {
    for (const key of keys.slice(0, 3)) process.env[key] = "true";
    for (const [ids, expected] of [
      [undefined, all], ["", off], [" ", off], [",", off], ["broken", off],
      [actor.customerId + ",invalid", off], [" " + actor.customerId + ", " + randomUUID(), all],
    ]) {
      if (ids === undefined) delete process.env.CUSTOMER_PILOT_IDS;
      else process.env.CUSTOMER_PILOT_IDS = ids;
      strapi.config.set("customer-account", configuration({ env }));
      assert.deepEqual(effective(), expected);
      assert.deepEqual(accountCapabilities({ strapi }), off);
    }
    set("enabled", false);
    assert.deepEqual(effective(), { ...off, account: false });
  } finally {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
  }
});

test("a pilot change between quote and submission requires new consent for the same-phone buyer only", async () => {
  const { strapi } = app;
  const { buyer, customerId, quoteFor, items, coal } = await priceFixture(app);
  const phone = "+380671234321";
  const second = await app.buyer(phone);
  const { customerId: other } = await second.detail();
  assert.notEqual(other, customerId);
  assert.equal((await buyer.act("profile/update", { expectedRevision: 0, patch: { phone } })).status, 200);
  await app.staff("set-price-rule", {
    customerId: other, expectedVersion: 0, email: second.email, mode: "at_cost", scope: "all", categories: [],
  });
  history(true);
  const quote = await quoteFor();
  assert.equal(quote.goodsKop, 141800);
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(quote) }, undefined, buyer);
  const before = await app.f.orderCount();
  pilots([other]);
  await assert.rejects(draft.submit(), (error) => {
    assert.equal(error.message, "TOTAL_CHANGED");
    assert.equal(error.details.quote.goodsKop, 149300);
    return true;
  });
  assert.equal(await app.f.orderCount(), before);
  assert.deepEqual(await app.f.stock(coal), [20, 20, 20, 20]);
  const inspect = async (account) => {
    const result = await app.request("profile/read", {}, { sessionDigest: account.sessionDigest });
    const amount = await quoteFor({}, account);
    assert.doesNotMatch(JSON.stringify([result.body, amount]), /customerId|pilotIds|capabilities|candidates/i);
    return [result.body.profile.benefit?.mode ?? null, amount.goodsKop];
  };
  assert.deepEqual(await inspect(buyer), [null, 149300]);
  assert.deepEqual(await inspect(second), ["personal", 122200]);
  assert.equal((await second.review()).status, 200);
  pilots([customerId]);
  assert.deepEqual(await inspect(buyer), ["percent", 141800]);
  assert.deepEqual(await inspect(second), [null, 149300]);
  assert.equal((await second.review()).status, 409);
  set("percentEnabled", false);
  assert.deepEqual(await inspect(buyer), [null, 149300]);
  const native = await (await app.prepare({}, undefined, second)).submit();
  assert.deepEqual((await second.read()).orders.map(({ ref }) => ref), [native.ref]);
  const users = strapi.db.query("plugin::users-permissions.user");
  await users.update({ where: { email: buyer.email }, data: { blocked: true } });
  set("percentEnabled", true);
  assert.equal((await app.request("profile/read", {}, { sessionDigest: buyer.sessionDigest })).status, 401);
});

test("a paused guest attachment preserves the original proof and its transfer until explicitly attached", async () => {
  const { readOrder, issueTransferCode, restore } = await import("../src/order-portal/access.js");
  const { strapi } = app;
  const phone = "+380671234322";
  const customer = await app.buyer(phone);
  const attempt = await app.prepare({ phone });
  const { ref } = await attempt.submit();
  history(true);
  const { phoneRevision, eligible } = await customer.read(attempt.guest);
  assert.deepEqual(eligible.map((row) => row.ref), [ref]);
  const attach = (guest) => customer.history("attach", { phoneRevision, refs: [ref] }, guest);
  const { code } = await issueTransferCode(strapi, ref, attempt.guest);
  history(false);
  assert.equal((await attach(attempt.guest)).status, 409);
  assert.deepEqual((await customer.read(attempt.guest)).eligible, []);
  assert.equal((await readOrder(strapi, { sessionDigest: attempt.guest }, ref)).ref, ref);
  const next = digest();
  await app.prepare({}, next);
  await restore(strapi, code, next);
  history(true);
  pilots([randomUUID()]);
  assert.equal((await attach(next)).status, 409);
  assert.deepEqual((await customer.read(next)).eligible, []);
  pilots([(await customer.detail()).customerId]);
  assert.equal((await attach(next)).status, 200);
  history(false);
  assert.deepEqual((await customer.read()).orders.map((row) => row.ref), [ref]);
  await assert.rejects(readOrder(strapi, { sessionDigest: next }, ref), /ORDER_ACCESS/);
});

test("pausing the archive retains pending decisions and previous grants, with revocation still available", async () => {
  const phone = "+380671234323";
  history(true);
  const granted = await app.legacy(phone);
  const pending = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  assert.equal((await buyer.review()).status, 200);
  const first = await buyer.detail();
  await app.staff("decide", decision(first.claim, [granted]));
  const { orders, claim } = await buyer.detail();
  const input = decision(claim, [pending]);
  const lookup = { claimId: claim.claimId, expectedRevision: claim.revision, number: pending.id };
  history(false);
  assert.equal((await app.admin("decide", input)).body.error?.code, "CLAIMS_PAUSED");
  assert.equal((await app.admin("lookup", lookup)).body.error?.code, "CLAIMS_PAUSED");
  assert.equal((await buyer.detail()).claim.paused, true);
  assert.equal((await buyer.read()).orders.length, 1);
  await app.staff("revoke", { orderId: granted.documentId, expectedRevision: orders[0].revision, reason: "withdrawn" });
  assert.deepEqual((await buyer.read()).orders, []);
  history(true);
  pilots([randomUUID()]);
  assert.equal((await app.admin("decide", input)).status, 409);
  assert.equal((await app.right(pending)).customerId, null);
  pilots([first.customerId]);
  const resumed = await buyer.detail();
  assert.equal(resumed.claim.claimId, claim.claimId);
  await app.staff("decide", decision(resumed.claim, [pending]));
  assert.equal((await app.right(granted)).access, "revoked");
  assert.deepEqual((await buyer.read()).orders.map(({ number }) => number), [pending.id]);
});

test("deferred lookup waits for eligibility, runs once on return, and never revives a stale phone request", async () => {
  const { findHistoryCandidates } = await import("../src/customer-account/claims.js");
  const { strapi } = app;
  const phone = "+380671234324";
  const legacy = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  const { customerId } = await buyer.detail();
  const record = () => strapi.db.query(CLAIM).findOne({ where: { customerId } });
  const visit = async () => {
    const result = await buyer.read();
    await strapi.db.settleTransactionHooks();
    assert.deepEqual(result.orders, []);
    assert.deepEqual(result.eligible, []);
    return result.claimsEnabled;
  };
  await strapi.db.settleTransactionHooks();
  await findHistoryCandidates(strapi, customerId, 1);
  assert.ok(!(await record())?.candidates);
  history(true);
  pilots([randomUUID()]);
  assert.equal(await visit(), false);
  assert.ok(!(await record())?.candidates);
  pilots([customerId]);
  assert.equal(await visit(), true);
  assert.deepEqual((await record()).candidates.map(({ documentId }) => documentId), [legacy.documentId]);
  const queries = [];
  const track = ({ sql }) => queries.push(sql);
  strapi.db.connection.on("query", track);
  try {
    await visit();
  } finally {
    strapi.db.connection.off("query", track);
  }
  assert.ok(!queries.some((sql) => /phone_digest|(?:insert into|update) "customer_claims"/i.test(sql)));
  assert.equal((await buyer.review()).status, 200);
  const pending = (await buyer.detail()).claim;
  history(false);
  await buyer.patch({ phone: "+380671234325" });
  assert.ok(!(await record())?.requestedAt);
  history(true);
  assert.equal(await visit(), true);
  assert.deepEqual((await record()).candidates, []);
  assert.equal((await app.admin("decide", decision(pending, [legacy]))).status, 409);
  assert.equal((await app.right(legacy)).customerId, null);
});

test("overlapping archive recovery checks the verified buyer and stored result before searching the index", async () => {
  const { findHistoryCandidates } = await import("../src/customer-account/claims.js");
  const { strapi } = app;
  history(true);
  pilots([]);
  const buyer = await app.buyer("+380671234326");
  const { customerId } = await buyer.detail();
  assert.equal((await buyer.read()).claimsEnabled, false);
  assert.equal((await buyer.history("request", { claimsVersion: 1 })).status, 409);
  pilots([customerId]);
  const search = () => findHistoryCandidates(strapi, customerId, 1);
  let scans = 0;
  const observe = ({ sql }) => { if (sql.includes("phone_digest")) scans++; };
  strapi.db.connection.on("query", observe);
  try {
    await Promise.all([search(), search()]);
    assert.equal(scans, 1);
    await strapi.db.query("plugin::users-permissions.user").update({ where: { email: buyer.email }, data: { blocked: true } });
    await assert.rejects(search(), /HISTORY_CHANGED/);
    assert.equal(scans, 1);
  } finally {
    strapi.db.connection.off("query", observe);
  }
});

test("current and earlier storefronts share the same archive gates and unsupported versions cannot create a request", async () => {
  const buyer = await app.buyer();
  const request = (claimsVersion) => buyer.history("request", { claimsVersion });
  assert.equal((await request(1)).status, 409);
  history(true);
  assert.equal((await request(2)).status, 400);
  assert.equal((await buyer.detail()).claim, null);
  assert.equal((await request(1)).status, 200);
  const { claimId } = (await buyer.detail()).claim;
  history(false);
  assert.equal((await buyer.review()).status, 409);
  history(true);
  assert.equal((await buyer.review()).status, 200);
  assert.equal((await buyer.detail()).claim.claimId, claimId);
});

test("a delayed request resumes within its original order boundary without requesting more access", async () => {
  const { strapi } = app;
  const phone = "+380671234328";
  const before = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  const { customerId } = await buyer.detail();
  history(true);
  assert.equal((await buyer.review()).status, 200);
  await strapi.db.settleTransactionHooks();
  history(false);
  const claims = strapi.db.query(CLAIM);
  const where = { customerId };
  const pending = await claims.update({ where, data: { candidates: null } });
  await app.legacy(phone);
  await buyer.read();
  await strapi.db.settleTransactionHooks();
  assert.equal((await claims.findOne({ where })).candidates, null);
  history(true);
  assert.deepEqual((await buyer.read()).orders, []);
  await strapi.db.settleTransactionHooks();
  const resumed = await claims.findOne({ where });
  assert.equal(resumed.claimId, pending.claimId);
  assert.equal(resumed.revision, pending.revision);
  assert.deepEqual(resumed.candidates.map((row) => row.documentId), [before.documentId]);
});
