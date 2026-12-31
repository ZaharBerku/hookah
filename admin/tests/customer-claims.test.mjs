import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AUDIT, CLAIM, claimsApp, decision } from "./support/claims.mjs";
import { digest, password } from "./support/customer.mjs";
import { DONE } from "./order-fixtures.mjs";
import { ACCESS } from "./support/portal.mjs";

let app;
before(async () => { app = await claimsApp("customer_claims", { claims: true }); });
after(() => app?.stop());

test("indistinguishable search with no matches and another owner, including repeats", async () => {
  const phone = "+380 67 222 32 11";
  const owner = await app.account();
  for (let i = 0; i < 2; i++) await (await app.prepare({ phone }, digest(), owner)).submit();
  const empty = await app.buyer("+380672223212");
  const other = await app.buyer(phone);
  const noMatches = await empty.review();
  const otherOwner = await other.review();
  assert.deepEqual(noMatches.body, { accepted: true });
  assert.deepEqual(otherOwner.body, noMatches.body);
  assert.deepEqual([noMatches.status, noMatches.cache], [200, "private, no-store"]);
  assert.deepEqual(await empty.review(), noMatches);
  assert.deepEqual(await other.review(), noMatches);
  assert.deepEqual(await empty.read(), { phoneRevision: 1, claimsEnabled: true, eligible: [], orders: [] });
  assert.deepEqual(await other.read(), await empty.read());
  assert.equal((await other.history("request", { phone })).status, 400);
  const claims = await app.strapi.db.query(CLAIM).findMany({ where: { requestedAt: { $notNull: true } } });
  assert.equal(claims.length, 2);
  for (let i = 0; i < 8; i++) assert.deepEqual(await empty.review(), noMatches);
  assert.equal((await empty.review()).status, 429);
});

test("only proved orders appear for explicit attachment and retain the original guest receipt", async () => {
  const { issueTransferCode, restore, readOrder } = await import("../src/order-portal/access.js");
  const { strapi } = app;
  const phone = "+380 67 100 24 31";
  const guest = digest();
  const first = await app.prepare({ phone }, guest);
  const one = await first.submit();
  const two = await (await app.prepare({ phone }, guest)).submit();
  const foreign = await (await app.prepare({ otherRecipient: { name: "Another", lastName: "Person", phone } }, guest)).submit();
  const lost = await (await app.prepare({ phone })).submit();
  const code = await issueTransferCode(strapi, one.ref, guest);
  const customer = await app.buyer(phone);
  const before = await customer.read(guest);
  assert.deepEqual(before.orders, []);
  assert.deepEqual(before.eligible.map((item) => item.ref).sort(), [one.ref, two.ref].sort());
  assert.deepEqual((await customer.read(digest())).eligible, []);
  const attach = (refs, proof = guest) => customer.history("attach", { refs, phoneRevision: before.phoneRevision }, proof);
  for (const denied of [await attach([one.ref, foreign.ref]), await attach([one.ref, lost.ref]), await attach([one.ref], digest())]) {
    assert.deepEqual([denied.status, denied.body], [409, { error: "HISTORY_CHANGED" }]);
  }
  assert.deepEqual(await customer.read(guest), before);
  const db = strapi.db.connection;
  const contents = async () => Promise.all(["orders", "products", "order_events", "order_posts", "reviews"]
    .map((table) => db(table).orderBy("id")));
  await strapi.db.settleTransactionHooks();
  const snapshot = await contents();
  const joined = await attach([one.ref, two.ref]);
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assert.deepEqual((await customer.read(guest)).eligible, []);
  const device = await app.login(customer.email);
  const second = await app.request("history/read", { sessionVersion: (await app.request("profile/read", {}, { sessionDigest: device })).body.sessionVersion },
    { sessionDigest: device }, app.historyToken);
  assert.deepEqual(second.body.orders.map(({ ref }) => ref).sort(), [one.ref, two.ref].sort());
  assert.equal((await strapi.db.query(ACCESS).count({ where: { sessionDigest: guest } })), 1);
  assert.equal((await readOrder(strapi, { sessionDigest: guest }, foreign.ref)).ref, foreign.ref);
  await assert.rejects(readOrder(strapi, { sessionDigest: guest }, one.ref), /ORDER_ACCESS/);
  await assert.rejects(restore(strapi, code.code, guest), /ORDER_ACCESS/);
  await assert.rejects(issueTransferCode(strapi, one.ref, guest), /ORDER_ACCESS/);
  const view = await readOrder(strapi, { customerSessionDigest: device }, one.ref);
  assert.deepEqual(view.allowedActions, []);
  assert.equal((await db("customer_orders").where({ ref: one.ref }).first()).access, "manage");
  const replay = await first.submit(digest(), device, { expectedTotal: 0, locale: "ru" });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, one.receipt);
  await assert.rejects(first.submit(guest), /ORDER_ACCESS/);
  await assert.rejects(first.submit(guest, device, { name: "Another buyer" }), /ATTEMPT_CHANGED/);
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(await contents(), snapshot);
});

test("a saved phone finds private candidates before a request and a delayed index can be searched", async () => {
  const phone = "+380671002432";
  const old = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const { customerId } = await resolveCustomer(app.strapi, buyer.sessionDigest);
  await app.strapi.db.settleTransactionHooks();
  const draft = await app.strapi.db.query(CLAIM).findOne({ where: { customerId } });
  assert.equal(draft.requestedAt, null);
  assert.deepEqual(draft.candidates.map((c) => c.documentId), [old.documentId]);
  assert.deepEqual((await buyer.read()).orders, []);
  const second = await app.legacy(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.deepEqual(claim.orders.map((row) => row.documentId).sort(), [old.documentId, second.documentId].sort());
  assert.deepEqual((await buyer.read()).orders, []);
});

test("the selected subset is atomic, read-only and independent of subsequent purchases", async () => {
  const { findEligibleOrder } = await import("../src/reviews/eligibility.js");
  const { readOrder } = await import("../src/order-portal/access.js");
  const phone = "+380671002433";
  const product = await app.f.catalog.coal();
  const first = await app.legacy(phone, { order: [{ odId: product.odId, quantity: 1 }] });
  const next = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  const future = await app.legacy(phone);
  const snapshot = await app.f.orderRow(first);
  const review = () => findEligibleOrder(app.strapi, { phone, odId: product.odId });
  assert.equal((await review()).id, first.id);
  assert.equal((await app.admin("decide", decision(claim, [first, future]))).status, 409);
  assert.equal((await app.right(first)).customerId, null);
  const approved = await app.staff("decide", decision(claim, [first]));
  assert.equal(approved.revision, claim.revision + 1);
  assert.equal((await app.admin("decide", decision(claim, [next]))).status, 409);
  const latest = (await buyer.detail()).claim;
  assert.deepEqual(latest.orders.map((row) => row.documentId), [next.documentId]);
  await app.staff("decide", decision(latest, [next], "reject", "insufficient"));
  assert.equal((await buyer.detail()).claim, null);
  const right = await app.right(first);
  assert.equal(right.access, "view");
  const view = await readOrder(app.strapi, { customerSessionDigest: buyer.sessionDigest }, right.ref);
  assert.deepEqual(view.allowedActions, []);
  assert.deepEqual((await buyer.read()).orders.map((row) => row.ref), [right.ref]);
  assert.equal((await app.right(next)).customerId, null);
  assert.equal((await app.right(future)).customerId, null);
  assert.deepEqual(await app.f.orderRow(first), snapshot);
  assert.equal((await review()).id, first.id);
  const audit = await app.strapi.db.query(AUDIT).findMany({ where: { customerId: right.customerId }, orderBy: { id: "asc" } });
  assert.deepEqual(audit.map(({ action, reason, orderIds }) => [action, reason, orderIds]),
    [["approve", "payment", [first.documentId]], ["reject", "insufficient", [next.documentId]]]);
  assert.ok(audit.every((row) => row.staffId && row.createdAt));
  assert.equal(JSON.stringify(audit).includes(phone), false);
});

test("revoke then search and closure remove access from all sessions without restoring guest rights", async () => {
  const { readOrder } = await import("../src/order-portal/access.js");
  const phone = "+380671002434";
  const old = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  const device = await app.login(buyer.email);
  await buyer.review();
  await app.staff("decide", decision((await buyer.detail()).claim, [old]));
  const right = await app.right(old);
  await buyer.patch({ phone: "+380671002435" });
  const read = (customerSessionDigest) => readOrder(app.strapi, { customerSessionDigest }, right.ref);
  assert.equal((await read(device)).ref, right.ref);
  const revoke = { orderId: old.documentId, expectedRevision: right.revision, reason: "wrong_owner" };
  assert.equal((await app.staff("revoke", revoke)).revision, right.revision + 1);
  assert.equal((await app.admin("revoke", revoke)).status, 409);
  for (const session of [device, buyer.sessionDigest]) await assert.rejects(read(session), /ORDER_ACCESS/);
  await buyer.patch({ phone });
  assert.deepEqual((await buyer.review()).body, { accepted: true });
  assert.deepEqual((await buyer.read()).orders, []);
  assert.equal((await app.right(old)).access, "revoked");
  const attempt = await app.prepare({}, digest(), buyer);
  const direct = await attempt.submit();
  const unrelated = await (await app.prepare({}, attempt.guest)).submit();
  await app.ok("close", { password, consent: true }, { sessionDigest: buyer.sessionDigest });
  await assert.rejects(readOrder(app.strapi, { customerSessionDigest: device }, direct.ref), /ORDER_ACCESS/);
  assert.equal((await readOrder(app.strapi, { sessionDigest: attempt.guest }, unrelated.ref)).ref, unrelated.ref);
  const closed = await app.strapi.db.connection("customer_orders").where({ ref: direct.ref }).first();
  assert.deepEqual([closed.customer_id, closed.access], [null, "revoked"]);
  assert.equal(await app.strapi.db.query(CLAIM).count({ where: { customerId: right.customerId } }), 0);
});

test("an empty request includes delayed backfills without adding later purchases", async () => {
  const { indexOrder } = await import("../src/customer-account/order-index.js");
  const phone = "+380671002436";
  const pending = await app.f.insertOrder({ name: "Buyer", last_name: "Example", phone_number: phone, status: DONE, order: [] });
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.deepEqual(claim.orders, []);
  await app.legacy(phone);
  await indexOrder(pending, app.strapi);
  assert.deepEqual((await buyer.review()).body, { accepted: true });
  const next = (await buyer.detail()).claim;
  assert.equal(next.claimId, claim.claimId);
  assert.deepEqual(next.orders.map((row) => row.documentId), [pending.documentId]);
  assert.ok(next.revision > claim.revision);
  assert.equal((await app.admin("decide", decision(claim, [], "reject", "insufficient"))).status, 409);
});

test("a manager grant cannot replay an original guest checkout or revive a transfer code", async () => {
  const { issueTransferCode, restore } = await import("../src/order-portal/access.js");
  const phone = "+380 67 100 24 37";
  const buyer = await app.buyer(phone);
  const attempt = await app.prepare({ phone });
  const { ref } = await attempt.submit();
  const { code } = await issueTransferCode(app.strapi, ref, attempt.guest);
  await buyer.review();
  const { claim } = await buyer.detail();
  await app.staff("decide", decision(claim, claim.orders));
  await assert.rejects(attempt.submit(attempt.guest, buyer.sessionDigest), /ORDER_ACCESS/);
  await assert.rejects(restore(app.strapi, code, attempt.guest), /ORDER_ACCESS/);
  assert.deepEqual((await buyer.read(attempt.guest)).eligible, []);
});

test("a grouped decision can approve two consistent purchases and preserve a third for review", async () => {
  const phone = "+380671002438";
  const orders = await Promise.all([1, 2, 3].map(() => app.legacy(phone)));
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.ok(claim.orders.every((row) => !row.individual));
  await app.staff("decide", decision(claim, orders.slice(0, 2)));
  assert.equal((await buyer.read()).orders.length, 2);
  assert.deepEqual((await buyer.detail()).claim.orders.map((row) => row.documentId), [orders[2].documentId]);
});

test("a rejected match with another owner still makes the remaining purchases individual", async () => {
  const phone = "+380671002439";
  const disputed = await app.legacy(phone);
  const owner = await app.buyer(phone);
  await owner.review();
  await app.staff("decide", decision((await owner.detail()).claim, [disputed]));
  await owner.patch({ phone: "+380671002440" });

  const first = await app.legacy(phone);
  const second = await app.legacy(phone);
  const buyer = await app.buyer(phone);
  await buyer.review();
  const { claim } = await buyer.detail();
  assert.ok(claim.orders.every((row) => row.conflicts.includes("shared")));
  await app.staff("decide", decision(claim, [disputed], "reject", "conflict"));
  const remaining = (await buyer.detail()).claim;
  assert.deepEqual(remaining.orders.map((row) => row.documentId), [first.documentId, second.documentId]);
  assert.ok(remaining.orders.every((row) => row.individual && row.conflicts.includes("shared") && !row.ownerId));
  assert.equal((await app.admin("decide", decision(remaining, [first, second]))).status, 409);
  assert.equal((await app.right(first)).customerId, null);
  assert.equal((await app.right(second)).customerId, null);
  await app.staff("decide", decision(remaining, [first]));
  assert.deepEqual((await buyer.read()).orders.map((row) => row.number), [first.id]);
  assert.deepEqual((await owner.read()).orders.map((row) => row.number), [disputed.id]);
});
