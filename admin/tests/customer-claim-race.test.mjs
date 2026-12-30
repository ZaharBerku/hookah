import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { claimsApp, decision } from "./support/claims.mjs";
import { digest, USER } from "./support/customer.mjs";
import { adminClient, SKIP_REASON } from "./support/strapi.mjs";

let app;
before(async () => { app = await claimsApp("claim_races", { claims: true }); });
after(() => app?.stop());

test("parallel approval on shared phone has one winner across accounts and managers", async () => {
  const phone = "+380671004301";
  const old = await app.legacy(phone);
  const other = await app.legacy(phone);
  const a = await app.buyer(phone);
  const b = await app.buyer(phone);
  await Promise.all([a.review(), b.review()]);
  const [{ claim }, second] = await Promise.all([a.detail(), b.detail()]);
  assert.ok(claim.orders.every((order) => order.individual));
  assert.equal((await app.admin("decide", decision(claim, [old, other]))).status, 409);
  const manager = await adminClient(app.strapi, app.url);
  const results = await Promise.all([app.admin("decide", decision(claim, [old])), app.admin("decide", decision(second.claim, [old]), manager)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const counts = await Promise.all([a, b].map(async (buyer) => (await buyer.read()).orders.length));
  assert.deepEqual(counts.sort(), [0, 1]);
  assert.equal((await app.right(other)).customerId, null);
});

test("changed phone while pending closes the group even if changed back, unlike a name edit", async () => {
  const phone = "+380671004302";
  const old = await app.legacy(phone);
  const a = await app.buyer(phone);
  await a.review();
  const initial = await a.detail();
  await a.patch({ name: "Changed" });
  assert.equal((await a.detail()).claim.claimId, initial.claim.claimId);
  await a.patch({ phone: "+380671004303" });
  await a.patch({ phone });
  const { findHistoryCandidates } = await import("../src/customer-account/claims.js");
  await findHistoryCandidates(app.strapi, initial.customerId, 1);
  assert.equal((await a.detail()).claim, null);
  await a.review();
  assert.notEqual((await a.detail()).claim.claimId, initial.claim.claimId);
  assert.equal((await app.admin("decide", decision(initial.claim, [old]))).status, 409);
  assert.equal((await app.right(old)).customerId, null);
});

test("buyer contact changes invalidate the entire pending selection", async () => {
  const phone = "+380671004304";
  const first = await app.legacy(phone);
  const second = await app.legacy(phone);
  const a = await app.buyer(phone);
  await a.review();
  const { claim } = await a.detail();
  await app.f.orders().where({ id: second.id }).update({ phone_number: "+380671004305" });
  assert.equal((await app.admin("decide", decision(claim, [first, second]))).status, 409);
  assert.equal((await app.right(first)).customerId, null);
  assert.equal((await app.right(second)).customerId, null);
});

test("transferred guest rights and simultaneous attachments invalidate stale selections", async () => {
  const { restore, issueTransferCode } = await import("../src/order-portal/access.js");
  const phone = "+380 67 100 43 06";
  const a = await app.buyer(phone);
  const b = await app.buyer(phone);
  const attempt = await app.prepare({ phone });
  const { ref } = await attempt.submit();
  const attach = (buyer, guest) => buyer.history("attach", { refs: [ref], phoneRevision: 1 }, guest);
  const code = await issueTransferCode(app.strapi, ref, attempt.guest);
  await a.review();
  const { claim } = await a.detail();
  const next = digest();
  await app.prepare({}, next);
  await restore(app.strapi, code.code, next);
  assert.equal((await attach(a, attempt.guest)).status, 409);
  assert.equal((await app.admin("decide", decision(claim, claim.orders))).status, 409);
  const grants = await Promise.all([attach(a, next), attach(b, next)]);
  assert.deepEqual(grants.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await app.admin("decide", decision(claim, claim.orders))).status, 409);
});

test("staff see the current applicant when the profile changes between search and review", async () => {
  const phone = "+380671004307";
  await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const initial = await buyer.detail();
  await buyer.patch({ lastName: "Fresh" });
  const next = await app.staff("detail", { customerId: initial.customerId });
  assert.deepEqual(next.customer, { name: "Buyer", lastName: "Fresh", email: buyer.email, phone });
  assert.equal(initial.claim.claimId, next.claim.claimId);
  assert.equal((await app.admin("decide", decision(initial.claim, initial.claim.orders))).status, 409);
  await app.staff("decide", decision(next.claim, next.claim.orders));
});

test("profile response does not wait for the private order index", async () => {
  const buyer = await app.buyer();
  const lock = await app.strapi.db.connection.transaction();
  let timer;
  try {
    await lock.raw("LOCK TABLE customer_orders IN ACCESS EXCLUSIVE MODE");
    const response = await Promise.race([
      buyer.patch({ phone: "+380671004308" }).then(() => true),
      new Promise((done) => { timer = setTimeout(() => done(false), 2000); }),
    ]);
    assert.equal(response, true);
  } finally {
    clearTimeout(timer);
    await lock.rollback();
    await app.strapi.db.settleTransactionHooks();
  }
});

test("a rejected purchase stays out of the same request if its last remaining match changes", async () => {
  const phone = "+380671004309";
  const rejected = await app.legacy(phone);
  const stale = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  await app.staff("decide", decision(claim, [rejected], "reject", "insufficient"));
  await app.f.orders().where({ id: stale.id }).update({ phone_number: "+380671004310" });
  const empty = (await buyer.detail()).claim;
  assert.deepEqual(empty.orders, []);
  assert.deepEqual((await buyer.detail()).claim, empty);
  await app.staff("decide", decision(empty, [], "reject", "insufficient"));
});

test("a phone shared while approval waits for the order lock requires fresh review", { skip: SKIP_REASON }, async () => {
  const phone = "+380671004311";
  const order = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  const other = await app.buyer();
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.deepEqual(claim.orders[0].conflicts, []);
  const db = app.strapi.db.connection;
  let approval;
  await db.transaction(async (trx) => {
    await trx("orders").where({ id: order.id }).forUpdate().first("id");
    const { pid } = (await trx.raw("select pg_backend_pid() as pid")).rows[0];
    approval = app.admin("decide", decision(claim, [order]));
    const deadline = Date.now() + 5000;
    while (!await db("pg_stat_activity").whereRaw("? = any(pg_blocking_pids(pid))", [pid]).first("pid")) {
      if (Date.now() > deadline) assert.fail("Approval did not wait for the order lock");
      await delay(10);
    }
    await other.patch({ phone });
  });
  assert.equal((await approval).status, 409);
  assert.equal((await app.right(order)).customerId, null);
  const refreshed = (await buyer.detail()).claim;
  assert.ok(refreshed.revision > claim.revision);
  assert.deepEqual(refreshed.orders[0].conflicts, ["shared"]);
  await app.staff("decide", decision(refreshed, [order]));
  assert.deepEqual((await other.read()).orders, []);
});

test("a newly owned exact match changes the review without extending the candidate list", async () => {
  const phone = "+380 67 100 43 12";
  const order = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  const other = await app.account();
  await (await app.prepare({ phone }, digest(), other)).submit();
  const refreshed = (await buyer.detail()).claim;
  assert.deepEqual(refreshed.orders.map((row) => row.number), [order.id]);
  assert.deepEqual(refreshed.orders[0].conflicts, ["shared"]);
  assert.ok(refreshed.revision > claim.revision);
  assert.equal((await app.admin("decide", decision(claim, [order]))).status, 409);
  assert.deepEqual((await buyer.read()).orders, []);
});

test("an owner added to a legacy row invalidates a stale individual approval even on an already shared phone", async () => {
  const phone = "+380671004315";
  const old = await app.legacy("3800671004315");
  const exact = await app.legacy(phone);
  const first = await app.buyer(phone);
  const other = await app.buyer(phone);
  const review = async (customer) => {
    await customer.review();
    const { claim } = await customer.detail();
    await app.staff("lookup", { claimId: claim.claimId, expectedRevision: claim.revision, number: old.id });
    return (await customer.detail()).claim;
  };
  const pending = await review(first);
  assert.ok(pending.orders.every((row) => row.conflicts.includes("shared")));
  await app.staff("decide", decision(await review(other), [old]));
  assert.equal((await app.admin("decide", decision(pending, [exact]))).status, 409);
  assert.deepEqual((await first.read()).orders, []);
  const refreshed = (await first.detail()).claim;
  assert.ok(refreshed.revision > pending.revision);
  await app.staff("decide", decision(refreshed, [exact]));
  assert.deepEqual((await first.read()).orders.map((row) => row.number), [exact.id]);
  assert.deepEqual((await other.read()).orders.map((row) => row.number), [old.id]);
});

test("a conflict on another candidate invalidates a stale single approval", async () => {
  const phone = "+380671004313";
  const order = await app.legacy(phone);
  const other = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  await app.f.orders().where({ id: other.id }).update({ name: "Different" });
  assert.equal((await app.admin("decide", decision(claim, [order]))).status, 409);
  assert.equal((await app.right(order)).customerId, null);
  const refreshed = (await buyer.detail()).claim;
  assert.deepEqual(refreshed.orders[0].conflicts, ["name"]);
  await app.staff("decide", decision(refreshed, [order]));
});

test("blocking an owner after review still allows revoking the selected grant", async () => {
  const phone = "+380671004314";
  const order = await app.legacy(phone);
  const owner = await app.buyer(phone);
  await owner.review();
  await app.staff("decide", decision((await owner.detail()).claim, [order]));
  const { orders } = await owner.detail();
  await app.strapi.db.query(USER).update({ where: { email: owner.email }, data: { blocked: true } });
  await app.staff("revoke", { orderId: order.documentId, expectedRevision: orders[0].revision, reason: "dispute" });
  assert.equal((await app.right(order)).access, "revoked");
});
