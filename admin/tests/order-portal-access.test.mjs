import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SCOPES, portalApp } from "./support/portal.mjs";
import { digest } from "./support/customer.mjs";

let app;
before(async () => { app = await portalApp("portal_access"); });
after(() => app?.stop());

test("foreign session cannot use an attempt, reference, phone or customer token to read orders", async () => {
  const token = await app.makeToken(SCOPES);
  const body = { create: true, sessionDigest: digest(), checkout: await app.form() };
  for (const bearer of [null, app.token]) {
    const denied = await app.post("session", body, bearer);
    assert.ok([401, 403].includes(denied.status));
  }
  const session = await app.post("session", body, token);
  assert.equal(session.status, 200, JSON.stringify(session.body));
  assert.equal(session.cache, "private, no-store");
  body.checkout.idempotencyKey = session.body.idempotencyKey;
  const saved = await app.post("submit", body, token);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const denied = await app.post("submit", { ...body, sessionDigest: digest() }, token);
  assert.deepEqual(denied.body, { error: "ORDER_ACCESS" });
  const { ref } = saved.body;
  const unknown = await app.post("query", { sessionDigest: digest(), ref: digest() }, token);
  const foreign = await app.post("query", { sessionDigest: digest(), ref }, token);
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.body, unknown.body);
  const own = await app.post("query", { sessionDigest: body.sessionDigest, ref }, token);
  assert.equal(own.body.ref, ref);
  assert.equal(own.body.idempotencyKey, undefined);
  assert.equal(own.body.customerId, undefined);
});

test("restore once transfers only one guest order, supersedes earlier codes and respects logout", async () => {
  const { strapi } = app;
  const { issueTransferCode, restore, revokeGuest, readOrder } = await import("../src/order-portal/access.js");
  const guest = digest();
  const first = await (await app.prepare({}, guest)).submit();
  const second = await (await app.prepare({}, guest)).submit();
  const next = digest();
  const other = digest();
  await app.prepare({}, next);
  await app.prepare({}, other);
  const prior = await issueTransferCode(strapi, first.ref, guest);
  const current = await issueTransferCode(strapi, first.ref, guest);
  assert.match(current.code, /^[a-zA-Z0-9_-]{43}$/);
  await assert.rejects(restore(strapi, prior.code, next), /ORDER_ACCESS/);
  const responses = await Promise.allSettled([restore(strapi, current.code, next), restore(strapi, current.code, other)]);
  assert.equal(responses.filter((r) => r.status === "fulfilled").length, 1);
  const winner = responses[0].status === "fulfilled" ? next : other;
  await assert.rejects(readOrder(strapi, { sessionDigest: guest }, first.ref), /ORDER_ACCESS/);
  assert.equal((await readOrder(strapi, { sessionDigest: winner }, first.ref)).ref, first.ref);
  assert.equal((await readOrder(strapi, { sessionDigest: guest }, second.ref)).ref, second.ref);
  await assert.rejects(readOrder(strapi, { sessionDigest: winner }, second.ref), /ORDER_ACCESS/);
  await revokeGuest(strapi, guest);
  await assert.rejects(readOrder(strapi, { sessionDigest: guest }, second.ref), /ORDER_ACCESS/);
  const owner = await app.account();
  const own = await (await app.prepare({}, next, owner)).submit();
  await assert.rejects(issueTransferCode(strapi, own.ref, next), /ORDER_ACCESS/);
});

test("a scoped portal cannot be replaced with order.find or a generic mutation", async () => {
  const { f, makeToken, url } = app;
  const { checkout, submit } = await app.prepare();
  const saved = await submit();
  const id = Number(saved.receipt.transaction_id);
  const order = await f.orderRow({ id });
  const token = await makeToken(["find", "findOne", "update", "delete"].map((x) => "api::order.order." + x));
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const path = url + "/api/orders/" + order.document_id;
  const read = await fetch(path, { headers });
  assert.ok([403, 404].includes(read.status));
  const body = JSON.stringify({ query: "query($key: String!) { orders_connection(filters:{idempotencyKey:{eq:$key}}) { data { id attributes { name phoneNumber } } } }",
    variables: { key: checkout.idempotencyKey } });
  const graph = await (await fetch(url + "/graphql", { method: "POST", headers, body })).json();
  assert.deepEqual(graph.data?.orders_connection?.data, []);
  const update = await fetch(path, { method: "PUT", headers, body: JSON.stringify({ data: { name: "Other" } }) });
  assert.ok([403, 404].includes(update.status));
  assert.equal((await f.orderRow({ id })).name, "Buyer");
  const remove = await fetch(path, { method: "DELETE", headers });
  assert.ok([403, 404].includes(remove.status));
  assert.equal((await f.orderRow({ id })).name, "Buyer");
});

test("versioned commands check rights and stale revisions, and replay only the same action", async () => {
  const { executeOrderAction } = await import("../src/order-portal/commands.js");
  const { issueTransferCode } = await import("../src/order-portal/access.js");
  const { guest, submit } = await app.prepare();
  const { ref, revision } = await submit();
  await issueTransferCode(app.strapi, ref, guest);
  const payload = { ref, actionId: digest(), kind: "cancelTransfer", expectedRevision: revision, payload: {} };
  const run = (sessionDigest, patch) => executeOrderAction(app.strapi, { sessionDigest }, { ...payload, ...patch });
  await assert.rejects(run(digest()), /ORDER_ACCESS/);
  const accepted = await run(guest);
  assert.equal(accepted.view.revision, revision + 1);
  assert.deepEqual(await run(guest), accepted);
  await assert.rejects(run(guest, { payload: { ref } }), /ACTION_CONFLICT/);
  await assert.rejects(run(guest, { actionId: digest() }), /STALE_ORDER/);
});

test("a staff sender can sweep a new order but cannot read it via the legacy key or generic REST", async () => {
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { join } = await import("node:path");
  const { createRequire } = await import("node:module");
  const { print } = createRequire(import.meta.url)("graphql");
  const queries = load(join(SRC, "query/order.ts"));
  const { checkout, submit } = await app.prepare();
  const saved = await submit();
  const order = await app.f.orderRow({ id: Number(saved.receipt.transaction_id) });
  const token = await app.makeToken(["find", "findOne", "claimNotification", "markNotified"].map((x) => "api::order.order." + x));
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const graph = async (query, variables) => {
    const response = await fetch(app.url + "/graphql", {
      method: "POST", headers, body: JSON.stringify({ query: print(query), variables }),
    });
    const { errors, data } = await response.json();
    assert.equal(errors, undefined);
    return data.orders.data;
  };
  const pending = await graph(queries.GET_UNNOTIFIED_ORDERS_QUERY, { limit: 30 });
  assert.ok(pending.some((item) => String(item.id) === String(order.id)));
  const byDocument = await graph(queries.GET_ORDER_BY_DOCUMENT_ID_QUERY, { documentId: order.document_id });
  assert.equal(byDocument.length, 1);
  const legacy = await graph(queries.GET_ORDER_BY_KEY_QUERY, { key: checkout.idempotencyKey });
  assert.equal(legacy.length, 0);
  const generic = await fetch(app.url + "/api/orders/" + order.document_id, { headers });
  assert.ok([403, 404].includes(generic.status));
  const rest = async (action, data = {}) => fetch(app.url + "/api/orders/" + order.id + "/" + action, {
    method: "POST", headers, body: JSON.stringify(data),
  });
  assert.equal((await rest("mark-notified", { posts: [] })).status, 400);
  assert.equal((await (await rest("claim-notification")).json()).data.claimed, true);
  assert.equal((await (await rest("claim-notification")).json()).data.claimed, false);
  assert.equal((await (await rest("mark-notified")).json()).data.marked, true);
  assert.equal((await (await rest("claim-notification")).json()).data.notified, true);
  assert.equal((await graph(queries.GET_UNNOTIFIED_ORDERS_QUERY, { limit: 30 })).some((item) => String(item.id) === String(order.id)), false);
  for (const relation of ["order-posts", "order-comments", "order-changes", "reviews"]) {
    const result = await fetch(app.url + "/api/" + relation + "?populate=order", { headers });
    assert.ok([403, 404].includes(result.status), relation);
  }
});

test("an archive reference stays private until an explicit view grant and stops working on revocation", async () => {
  const { CANCELLED } = await import("./order-fixtures.mjs");
  const { indexOrder } = await import("../src/customer-account/order-index.js");
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const buyer = await app.account();
  const { customerId } = await resolveCustomer(app.strapi, buyer.sessionDigest);
  const token = await app.makeToken(SCOPES);
  const order = await app.f.insertOrder({ status: CANCELLED, stock_reserved: false, phone_number: "+380 67 111 32 32" });
  const { orderDocumentId } = await indexOrder(order, app.strapi);
  const index = app.strapi.db.query("api::customer-order.customer-order");
  const where = { orderDocumentId };
  const { ref } = await index.findOne({ where });
  const query = () => app.post("query", { ref, sessionDigest: digest(), customerSessionDigest: buyer.sessionDigest }, token);
  assert.equal((await query()).status, 403);
  await index.update({ where, data: { customerId, source: "manager", access: "view", revision: 2 } });
  assert.deepEqual((await query()).body, { ref, status: CANCELLED, revision: null, contentRevision: null, allowedActions: [] });
  await index.update({ where, data: { access: "revoked", revision: 3 } });
  assert.equal((await query()).status, 403);
});

test("a lost acceptance response recovers one pending staff post through concurrent HTTP claims", async (t) => {
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { join } = await import("node:path");
  const { createOrderNotifier } = load(join(SRC, "lib/orderNotifier.ts"));
  const { deliveryDeps } = load(join(SRC, "lib/orderDelivery.ts"));
  const token = await app.makeToken(SCOPES);
  const { guest, checkout } = await app.prepare();
  const post = (sessionDigest = guest, patch) =>
    app.post("submit", { sessionDigest, checkout: { ...checkout, ...patch } }, token);
  const before = await app.f.orderCount();
  const first = await post();
  assert.ok(first.body.notification);
  const denied = await post(digest());
  assert.deepEqual(denied.body, { error: "ORDER_ACCESS" });
  const changed = await post(guest, { city: "Other" });
  assert.deepEqual(changed.body, { error: "ATTEMPT_CHANGED" });
  const replays = await Promise.all([post(), post()]);
  for (const { body } of replays) {
    assert.equal(body.replayed, true);
    assert.deepEqual(body.receipt, first.body.receipt);
    assert.deepEqual(body.notification, first.body.notification);
  }
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ["STRAPI_URL", "API_TOKEN"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.STRAPI_URL = app.url;
  process.env.API_TOKEN = await app.makeToken(["claimNotification", "markNotified"].map((x) => "api::order.order." + x));
  const sent = [];
  const delivery = {
    ...deliveryDeps(2000, Date.now() + 60000),
    sendPart: async (text) => { sent.push(text); return 86666; },
  };
  const id = first.body.receipt.transaction_id;
  await Promise.all(replays.map(({ body }) => createOrderNotifier({ delivery }).notifyOrder(body.notification, id)));
  assert.equal(sent.length, 1);
  assert.ok((await app.f.orderRow({ id })).notified_at);
  assert.equal((await post()).body.notification, undefined);
  assert.equal(await app.f.orderCount(), before + 1);
  assert.deepEqual(await app.f.stock(checkout.items[0].compositeId), [1, 1, 1, 1]);
});
